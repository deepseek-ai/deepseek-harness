/**
 * The `bash` tool's calls that target a non-local execution environment. Each
 * command is one run of an environment function that executes it with `bash -c`
 * through the environment's `exec` and returns the tail of each output stream
 * after the command exits. A foreground call waits for that run; a background job owns
 * it, and its kill waits until the environment confirms the command stopped.
 * The sandbox policy resolved for the call travels with the run: the target
 * machine enforces it and reports the command's sandbox facts, or refuses the
 * command before it spawns when it has no runner to confine it.
 * @module @deepseek-ai/dsh-tool-bash/environment
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  EnvironmentContext, EnvironmentHandle, EnvironmentRegistry, EnvironmentRunner, EnvironmentSandboxEnforcement,
} from '@deepseek-ai/dsh-environment'
import type { JobHandle, JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { posix } from 'node:path'
import { EnvironmentUnavailableError, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolEnvironmentTarget } from '@deepseek-ai/dsh-tools'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { EscalationEnvironment, SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { ShellSandboxInfo } from '@deepseek-ai/dsh-shell'
import { z } from 'zod'
import { processOutcome } from './background.ts'

/** The environment's rejection of a run whose cancellation it confirmed: every process the run started has ended. */
const ENVIRONMENT_RUN_STOPPED = 'ENVIRONMENT_RUN_STOPPED'
/** The environment's rejection of a run whose connection ended before the daemon answered. */
const ENVIRONMENT_OUTCOME_UNKNOWN = 'ENVIRONMENT_OUTCOME_UNKNOWN'

/** What the host sends for one environment command. */
interface EnvironmentBashRequest {
  /** The command line to run with `bash -c`. */
  readonly command: string
  /** The target's directory; undefined selects the daemon's working directory. */
  readonly cwd: string | undefined
  /** The model's `workdir`, resolved against `cwd` when relative. */
  readonly workdir: string | undefined
  /** Largest UTF-8 byte length kept of each stream; the tail is kept. */
  readonly maxBytes: number
}

/** One captured stream, as the local executor reports it but without a spill file. */
const streamSchema = z.object({ text: z.string(), truncated: z.boolean() })

/**
 * The sandbox facts the target machine reports for one command: the mode it enforced, how completely, and whether it
 * denied a file effect. Absent when the run carried no policy, because then nothing enforced anything.
 */
const sandboxSchema = z.object({
  mode: z.enum(['read-only', 'workspace-write', 'danger-full-access']),
  enforcement: z.enum(['full', 'none']).optional(),
  denied: z.boolean(),
})

const outcomeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('exited'),
    cwd: z.string(),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    stdout: streamSchema,
    stderr: streamSchema,
    sandbox: sandboxSchema.optional(),
  }),
  z.object({ kind: z.literal('workdir'), cwd: z.string() }),
  z.object({ kind: z.literal('platform'), platform: z.string() }),
])

/** What {@link environmentBash} returns; failures the model can act on are results, others throw. */
type EnvironmentBashOutcome = z.infer<typeof outcomeSchema>

/**
 * Environment side of one command; sent as source text, so it references only its
 * parameters and the context's globals. Runs `bash -c request.command` with
 * the null device as stdin and the daemon's environment variables, until it
 * exits however much it prints. Each stream keeps its last `maxBytes` bytes,
 * further bounded so both streams fit one result message, and is marked
 * truncated when `exec` or this bound discarded earlier bytes.
 */
async function environmentBash(request: EnvironmentBashRequest, env: EnvironmentContext): Promise<EnvironmentBashOutcome> {
  if (env.platform === 'win32') return { kind: 'platform', platform: env.platform }
  const base = request.cwd ?? env.cwd
  const cwd = request.workdir === undefined ? base : env.path.resolve(base, request.workdir)
  let directory = false
  try {
    directory = (await env.fs.stat(cwd)).isDirectory()
  } catch (_missing) {
    // A missing or unreadable directory is reported as an unusable workdir below.
  }
  if (!directory) return { kind: 'workdir', cwd }
  // A string result counts at most two bytes per UTF-16 code unit, and a code unit never exceeds its UTF-8 bytes; the
  // result also carries `cwd`, whose length is the caller's.
  const budget = Math.max(0, Math.min(request.maxBytes, Math.floor((env.limits.maxMessageBytes - 4096 - 2 * cwd.length) / 4)))
  const tail = (text: string, discarded: boolean): { text: string; truncated: boolean } => {
    const bytes = Buffer.from(text, 'utf8')
    if (bytes.length <= budget) return { text, truncated: discarded }
    let start = bytes.length - budget
    // Start at a character boundary: skip UTF-8 continuation bytes.
    while (start < bytes.length && ((bytes[start] as number) & 0xc0) === 0x80) start++
    return { text: bytes.subarray(start).toString('utf8'), truncated: true }
  }
  const result = await env.exec(['/usr/bin/env', 'bash', '-c', request.command], { cwd })
  const { sandbox } = result
  return {
    kind: 'exited',
    cwd,
    exitCode: result.exitCode,
    signal: result.signal,
    stdout: tail(result.stdout, result.stdoutTruncated),
    stderr: tail(result.stderr, result.stderrTruncated),
    ...sandbox === undefined ? {} : { sandbox },
  }
}

/**
 * The sandbox facts of a call that ran in an execution environment: the same facts a local run reports, marked with
 * where the target machine enforced them.
 */
export interface EnvironmentSandboxInfo extends ShellSandboxInfo {
  /**
   * Always true: a target machine enforced the policy, not this host.
   *
   * The key stays `remote` because it is this tool's published result-schema field: it is persisted with the tool
   * result, so renaming it would change recorded Sessions.
   */
  readonly remote: true
}

/** The `foreground` output value of an environment command, without the spill paths a local run may add. */
export interface EnvironmentBashResult {
  readonly kind: 'foreground'
  readonly cwd: string
  readonly exitCode: number | null
  readonly signal: string | null
  readonly timedOut: boolean
  readonly aborted: false
  readonly timeoutMs: number
  readonly stdout: { readonly text: string; readonly truncated: boolean }
  readonly stderr: { readonly text: string; readonly truncated: boolean }
  /**
   * The sandbox facts a local run reports for the same policy, taken from what the target machine observed rather than
   * recomputed here. Absent when the composition mounts no sandbox policy, exactly as on the local path; a timed-out
   * call reports the mode it sent with no denial, because the target returns no result before the command exits.
   */
  readonly sandbox?: EnvironmentSandboxInfo
}

/** One command to run in an execution environment, with the executor-resolved per-stream byte cap. */
export interface EnvironmentBashCommand {
  readonly command: string
  readonly workdir: string | undefined
  readonly maxBytes: number
  /**
   * The sandbox policy this host resolved for the call, or undefined when the composition mounts no policy. Its mode
   * is enforced on the target machine — `danger-full-access` runs there unconfined, exactly as it does locally — and
   * its workspace root is replaced by the target machine's own directory.
   */
  readonly sandboxPolicy: SandboxExecutionPolicy | undefined
}

/** The command and the executor-resolved timeout of one foreground environment call. */
export interface EnvironmentBashCall extends EnvironmentBashCommand {
  readonly timeoutMs: number
}

/** An environment command prepared as a background job, bound to the target it was started for. */
export interface EnvironmentBashJob {
  /**
   * The directory the command runs in, as this host names it before the run: `workdir` joined to the target's
   * directory, or `.` and a relative `workdir` as given when the target names none.
   */
  readonly cwd: string
  /**
   * The job's producer, for `JobSpec.run`. It starts the run with job-owned cancellation and no timeout. The command's
   * output is appended once it exits, stdout before stderr, with a gap marked before a truncated stream. A kill settles
   * `killed` only after the environment confirms every process the run started has ended; a run that finished before
   * the kill reached it settles with its exit status. A connection that ends before the environment answered settles
   * `failed` with a detail saying whether the command still runs there is unknown.
   */
  readonly run: (job: JobHandle) => JobHooks
}

/** The foreground runner and the background starter of one plugin context's environment commands. */
export interface EnvironmentBashRunners {
  /**
   * Run one command in the foreground. The timeout kills the command: the environment returns no output before the
   * command exits, so a timed-out result carries no output and reports stdout as truncated.
   * @param target - the environment and directory the call targets.
   * @param signal - the call's cancellation.
   * @param call - the command, its timeout and byte cap, and the resolved sandbox policy.
   * @returns the `foreground` result. Throws `ToolArgsError` when the working directory is not a directory in the
   *   environment; `EnvironmentUnavailableError` without a registry; `HarnessError` `REMOTE_SHELL_UNSUPPORTED` on a
   *   Windows environment; the environment's own failures unchanged, including its `SANDBOX_UNAVAILABLE` refusal of a
   *   command it cannot confine; and the caller's abort reason when the call is cancelled.
   */
  run(target: ToolEnvironmentTarget, signal: AbortSignal, call: EnvironmentBashCall): Promise<EnvironmentBashResult>
  /**
   * The environment an escalation prompt names: its display name and the directory a call runs in there, which is the
   * call's own directory, else the environment's default directory.
   * @param target - the environment the call targets.
   * @param signal - the call's cancellation while the connection opens.
   * @returns the name and directory to show. Throws `EnvironmentUnavailableError` without a registry.
   */
  escalationEnvironment(target: ToolEnvironmentTarget, signal: AbortSignal): Promise<EscalationEnvironment>
  /**
   * Prepare one command as a background job. The job runs in `target`, whatever later calls target, and in the
   * registry present when the job registers; the failures the foreground runner throws settle the job `failed` with
   * the same message.
   * @param target - the environment and directory the starting call targets.
   * @param command - the command, its byte cap, and the resolved sandbox policy.
   * @returns the job's directory and producer. The producer throws `EnvironmentUnavailableError` without a registry,
   *   which registers no job.
   */
  start(target: ToolEnvironmentTarget, command: EnvironmentBashCommand): EnvironmentBashJob
}

/**
 * The sandbox facts of one validated result: the wire form of the environment's report, whose absent `enforcement`
 * arrives as an explicit `undefined` after result validation.
 */
interface ReportedSandbox {
  readonly mode: SandboxMode
  readonly denied: boolean
  readonly enforcement?: EnvironmentSandboxEnforcement | undefined
}

/**
 * The sandbox facts one result reports. The mode and enforcement come from the target machine; a call that carried a
 * policy but got no report back — because it timed out, or because the target ran the command under no policy at all —
 * reports the mode it sent and no denial.
 * @param policy - the policy the call carried, or undefined when the composition mounts none.
 * @param report - the facts the target machine reported, when it reported any.
 * @returns the facts to publish, or undefined without a policy.
 */
function sandboxFacts(
  policy: SandboxExecutionPolicy | undefined,
  report: ReportedSandbox | undefined,
): EnvironmentSandboxInfo | undefined {
  if (policy === undefined) return undefined
  if (report === undefined) return { mode: policy.mode, denied: false, remote: true }
  return {
    mode: report.mode,
    denied: report.denied,
    remote: true,
    // The environment either enforces the run's policy completely or runs the command unwrapped, which reports no
    // enforcement at all: only `full` is a fact the shell seam's completeness vocabulary can carry.
    ...report.enforcement === 'full' ? { enforcement: 'full' as const } : {},
  }
}

/** The registry that defined the environment function, and the function's runner there. */
interface Defined {
  readonly environments: EnvironmentRegistry
  readonly run: EnvironmentRunner<EnvironmentBashRequest, EnvironmentBashOutcome>
}

/**
 * Start one run of the environment function for a command.
 * @param defined - the registry and runner to use.
 * @param target - the environment and directory the command runs in.
 * @param signal - cancels the run.
 * @param command - the command, its byte cap, and the resolved sandbox policy.
 * @param awaitStop - whether a cancelled run settles only once the environment confirms it stopped.
 * @returns the environment function's outcome; rejects with the environment's failures.
 */
async function execute(
  { environments, run }: Defined, target: ToolEnvironmentTarget, signal: AbortSignal, command: EnvironmentBashCommand,
  awaitStop: boolean,
): Promise<EnvironmentBashOutcome> {
  const handle: EnvironmentHandle = environments.handle(target.id)
  const sandbox = await remoteSandboxPolicy(
    command.sandboxPolicy, target.cwd, async () => (await environments.capabilities(handle, { signal })).cwd,
  )
  return run(handle, {
    command: command.command,
    cwd: target.cwd,
    workdir: command.workdir,
    maxBytes: command.maxBytes,
  }, { signal, awaitStop, ...sandbox === undefined ? {} : { sandbox } })
}

/**
 * The directory a command runs in, as this host names it without the environment function's answer: a directory relative
 * to the daemon's unknown directory stays relative.
 * @param target - the environment and directory the command runs in.
 * @param workdir - the call's `workdir`.
 * @returns the directory.
 */
function requestedDirectory(target: ToolEnvironmentTarget, workdir: string | undefined): string {
  if (workdir === undefined) return target.cwd ?? '.'
  return posix.isAbsolute(workdir) || target.cwd === undefined ? workdir : posix.join(target.cwd, workdir)
}

/**
 * The failure of a command the environment function did not run to its exit.
 * @param outcome - the environment function's refusal.
 * @param environment - the environment the command targeted.
 * @returns the error a foreground call throws, whose message a background job reports.
 */
function refusal(outcome: Exclude<EnvironmentBashOutcome, { kind: 'exited' }>, environment: string): HarnessError {
  switch (outcome.kind) {
    case 'workdir':
      return new ToolArgsError([`workdir "${outcome.cwd}" is not a directory in environment "${environment}"`])
    case 'platform':
      return new HarnessError(`bash runs only in POSIX environments; environment "${environment}" runs on ${outcome.platform}`, 'REMOTE_SHELL_UNSUPPORTED')
  }
}

/**
 * The outcome of a background job whose run rejected.
 * @param error - the rejection: an environment failure, or the job's own cancellation reason when the job was
 *   cancelled before its run was sent.
 * @param signal - the job's cancellation.
 * @param environment - the environment the command targeted.
 * @returns `killed` once the environment confirmed the stop or nothing was sent; otherwise `failed`, with a detail
 *   that says the command's state is unknown when the connection ended before the environment answered.
 */
function rejectedOutcome(error: unknown, signal: AbortSignal, environment: string): JobOutcome {
  const code = error instanceof HarnessError ? error.code : undefined
  if (code === ENVIRONMENT_RUN_STOPPED || (signal.aborted && error === signal.reason)) {
    return { status: 'killed', detail: `stopped in environment "${environment}"` }
  }
  const { message } = error as Error
  if (code !== ENVIRONMENT_OUTCOME_UNKNOWN) return { status: 'failed', detail: message }
  const ended = signal.aborted ? 'before it confirmed that the command stopped' : 'before the command finished'
  return {
    status: 'failed',
    detail: `the connection to environment "${environment}" ended ${ended}, so whether the command still runs there is unknown: ${message}`,
  }
}

/**
 * Append one captured stream to a job's output.
 * @param job - the job's producer face.
 * @param stream - the stream's kept tail.
 * @param channel - the stream's label.
 */
function appendStream(job: JobHandle, stream: { readonly text: string; readonly truncated: boolean }, channel: 'stdout' | 'stderr'): void {
  job.append(stream.text, { channel, ...stream.truncated ? { gapBefore: true } : {} })
}

/**
 * The same-turn escalation hint for a command an environment could not confine. Every confined mode needs the runner
 * that is missing or failing there, so only `danger-full-access` can run the command, and the hint names it rather
 * than the narrowest wider mode a denial's hint asks for.
 */
const UNCONFINABLE_HINT = '[sandbox: no confined mode can run commands in this environment — retry this exact command once with '
  + 'sandbox_permissions: danger-full-access + justification; the approval prompt asks the user]'

/**
 * Add the same-turn escalation hint to an environment's refusal to confine a command, which an approved
 * `danger-full-access` can retry; any other failure passes through unchanged. The refusal keeps its class name and
 * code, so result observers see the same failure with the hint appended.
 * @param error - the failure of an environment call.
 * @param escalationModes - the escalation targets this composition advertises; without `danger-full-access` it offers
 *   no hint.
 * @returns the refusal carrying the hint, else the unchanged failure.
 */
export function withEscalationHint(error: unknown, escalationModes: readonly SandboxMode[]): unknown {
  if (!escalationModes.includes('danger-full-access') || !(error instanceof HarnessError) || error.code !== 'SANDBOX_UNAVAILABLE') {
    return error
  }
  const hinted = new HarnessError(`${error.message}\n${UNCONFINABLE_HINT}`, error.code, { cause: error })
  hinted.name = error.name
  return hinted
}

/**
 * Create the environment command runners of one plugin context. The environment function
 * is defined once each time an `environments` registry becomes available to the
 * context, and dropped when that registry unloads; a background job keeps the
 * definition it started with.
 * @param ctx - plugin context supplying the optional `environments` registry.
 * @param escalationModes - the escalation targets this composition advertises, which a background job's denial and
 *   refusal offer as a retry.
 * @returns the foreground runner, the background starter, and the escalation prompt's environment.
 */
export function environmentBashRunners(ctx: Context, escalationModes: readonly SandboxMode[]): EnvironmentBashRunners {
  let defined: Defined | undefined
  ctx.inject(['environments'], (scoped) => {
    defined = { environments: scoped.environments, run: scoped.environments.define(environmentBash, { result: outcomeSchema }) }
    // One registry provides `environments` at a time, so its unload clears its own definition.
    scoped.effect(() => () => { defined = undefined })
  })
  const registered = (target: ToolEnvironmentTarget): Defined => {
    if (defined === undefined) throw new EnvironmentUnavailableError(target.id)
    return defined
  }

  return {
    async escalationEnvironment(target, signal) {
      const { environments } = registered(target)
      const handle = environments.handle(target.id)
      const directory = target.cwd ?? (await environments.capabilities(handle, { signal })).cwd
      return { name: environments.get(handle).displayName, directory }
    },

    async run(target, signal, call) {
      const definition = registered(target)
      const timeout = new AbortController()
      const timer = setTimeout(() => { timeout.abort(new Error(`timed out after ${call.timeoutMs}ms`)) }, call.timeoutMs)
      let outcome: EnvironmentBashOutcome
      try {
        outcome = await execute(definition, target, AbortSignal.any([signal, timeout.signal]), call, false)
      } catch (error) {
        if (signal.aborted || !timeout.signal.aborted) throw error
        const sandbox = sandboxFacts(call.sandboxPolicy, undefined)
        return {
          kind: 'foreground', cwd: requestedDirectory(target, call.workdir), exitCode: null, signal: null,
          timedOut: true, aborted: false, timeoutMs: call.timeoutMs,
          stdout: { text: '', truncated: true }, stderr: { text: '', truncated: false },
          ...sandbox !== undefined ? { sandbox } : {},
        }
      } finally {
        clearTimeout(timer)
      }
      if (outcome.kind !== 'exited') throw refusal(outcome, target.id)
      const { sandbox: report, ...exited } = outcome
      const sandbox = sandboxFacts(call.sandboxPolicy, report)
      return {
        ...exited, kind: 'foreground', timedOut: false, aborted: false, timeoutMs: call.timeoutMs,
        ...sandbox !== undefined ? { sandbox } : {},
      }
    },

    start(target, command) {
      return {
        cwd: requestedDirectory(target, command.workdir),
        run: (job) => {
          // Thrown here, inside the registration, a missing registry leaves no job behind.
          const definition = registered(target)
          // The job outlives the call that started it, so only a kill of the job cancels its run.
          const controller = new AbortController()
          const done = (async (): Promise<JobOutcome> => {
            let outcome: EnvironmentBashOutcome
            try {
              outcome = await execute(definition, target, controller.signal, command, true)
            } catch (error) {
              return rejectedOutcome(withEscalationHint(error, escalationModes), controller.signal, target.id)
            }
            if (outcome.kind !== 'exited') return { status: 'failed', detail: refusal(outcome, target.id).message }
            appendStream(job, outcome.stdout, 'stdout')
            appendStream(job, outcome.stderr, 'stderr')
            const sandbox = sandboxFacts(command.sandboxPolicy, outcome.sandbox)
            return processOutcome({
              status: outcome.exitCode === null ? 'killed' : 'completed',
              exitCode: outcome.exitCode,
              signal: outcome.signal,
              ...sandbox !== undefined ? { sandbox } : {},
            }, escalationModes)
          })()
          // The environment rethrows a native Error reason as the same object, which marks a cancellation before the run was sent.
          return { cancel: () => { controller.abort(new Error('the background job was stopped')) }, done }
        },
      }
    },
  }
}
