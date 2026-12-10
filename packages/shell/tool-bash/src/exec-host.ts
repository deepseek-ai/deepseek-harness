/**
 * The `bash` tool's calls that target a non-local execution host. Each
 * command is one run of an exec-host function that executes it with `bash -c`
 * through the exec host's `exec` and returns the tail of each output stream
 * after the command exits. A foreground call waits for that run; a background job owns
 * it, and its kill waits until the exec host confirms the command stopped.
 * The sandbox policy resolved for the call travels with the run: the target
 * machine enforces it and reports the command's sandbox facts, or refuses the
 * command before it spawns when it has no runner to confine it.
 * @module @deepseek-ai/dsh-tool-bash/exec-host
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  ExecHostContext, ExecHostHandle, ExecHostRegistry, ExecHostRunner, ExecHostSandboxEnforcement,
} from '@deepseek-ai/dsh-exec-host'
import type { JobHandle, JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { posix } from 'node:path'
import { HostUnavailableError, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolHostTarget } from '@deepseek-ai/dsh-tools'
import { remoteSandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { EscalationHost, SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type { ShellSandboxInfo } from '@deepseek-ai/dsh-shell'
import { z } from 'zod'
import { processOutcome } from './background.ts'

/** The exec host's rejection of a run whose cancellation it confirmed: every process the run started has ended. */
const EXEC_HOST_RUN_STOPPED = 'EXEC_HOST_RUN_STOPPED'
/** The exec host's rejection of a run whose connection ended before the daemon answered. */
const EXEC_HOST_OUTCOME_UNKNOWN = 'EXEC_HOST_OUTCOME_UNKNOWN'

/** What the host sends for one exec-host command. */
interface ExecHostBashRequest {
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

/** What {@link execHostBash} returns; failures the model can act on are results, others throw. */
type ExecHostBashOutcome = z.infer<typeof outcomeSchema>

/**
 * Exec-host side of one command; sent as source text, so it references only its
 * parameters and the context's globals. Runs `bash -c request.command` with
 * the null device as stdin and the daemon's environment variables, until it
 * exits however much it prints. Each stream keeps its last `maxBytes` bytes,
 * further bounded so both streams fit one result message, and is marked
 * truncated when `exec` or this bound discarded earlier bytes.
 */
async function execHostBash(request: ExecHostBashRequest, host: ExecHostContext): Promise<ExecHostBashOutcome> {
  if (host.platform === 'win32') return { kind: 'platform', platform: host.platform }
  const base = request.cwd ?? host.cwd
  const cwd = request.workdir === undefined ? base : host.path.resolve(base, request.workdir)
  let directory = false
  try {
    directory = (await host.fs.stat(cwd)).isDirectory()
  } catch (_missing) {
    // A missing or unreadable directory is reported as an unusable workdir below.
  }
  if (!directory) return { kind: 'workdir', cwd }
  // A string result counts at most two bytes per UTF-16 code unit, and a code unit never exceeds its UTF-8 bytes; the
  // result also carries `cwd`, whose length is the caller's.
  const budget = Math.max(0, Math.min(request.maxBytes, Math.floor((host.limits.maxMessageBytes - 4096 - 2 * cwd.length) / 4)))
  const tail = (text: string, discarded: boolean): { text: string; truncated: boolean } => {
    const bytes = Buffer.from(text, 'utf8')
    if (bytes.length <= budget) return { text, truncated: discarded }
    let start = bytes.length - budget
    // Start at a character boundary: skip UTF-8 continuation bytes.
    while (start < bytes.length && ((bytes[start] as number) & 0xc0) === 0x80) start++
    return { text: bytes.subarray(start).toString('utf8'), truncated: true }
  }
  const result = await host.exec(['/usr/bin/env', 'bash', '-c', request.command], { cwd })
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
 * The sandbox facts of a call that ran on an execution host: the same facts a local run reports, marked with
 * where the target machine enforced them.
 */
export interface ExecHostSandboxInfo extends ShellSandboxInfo {
  /**
   * Always true: a target machine enforced the policy, not this host.
   *
   * The key stays `remote` because it is this tool's published result-schema field: it is persisted with the tool
   * result, so renaming it would change recorded Sessions.
   */
  readonly remote: true
}

/** The `foreground` output value of an exec-host command, without the spill paths a local run may add. */
export interface ExecHostBashResult {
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
  readonly sandbox?: ExecHostSandboxInfo
}

/** One command to run on an execution host, with the executor-resolved per-stream byte cap. */
export interface ExecHostBashCommand {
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

/** The command and the executor-resolved timeout of one foreground exec-host call. */
export interface ExecHostBashCall extends ExecHostBashCommand {
  readonly timeoutMs: number
}

/** An exec-host command prepared as a background job, bound to the target it was started for. */
export interface ExecHostBashJob {
  /**
   * The directory the command runs in, as this host names it before the run: `workdir` joined to the target's
   * directory, or `.` and a relative `workdir` as given when the target names none.
   */
  readonly cwd: string
  /**
   * The job's producer, for `JobSpec.run`. It starts the run with job-owned cancellation and no timeout. The command's
   * output is appended once it exits, stdout before stderr, with a gap marked before a truncated stream. A kill settles
   * `killed` only after the exec host confirms every process the run started has ended; a run that finished before
   * the kill reached it settles with its exit status. A connection that ends before the exec host answered settles
   * `failed` with a detail saying whether the command still runs there is unknown.
   */
  readonly run: (job: JobHandle) => JobHooks
}

/** The foreground runner and the background starter of one plugin context's exec-host commands. */
export interface ExecHostBashRunners {
  /**
   * Run one command in the foreground. The timeout kills the command: the exec host returns no output before the
   * command exits, so a timed-out result carries no output and reports stdout as truncated.
   * @param target - the exec host and directory the call targets.
   * @param signal - the call's cancellation.
   * @param call - the command, its timeout and byte cap, and the resolved sandbox policy.
   * @returns the `foreground` result. Throws `ToolArgsError` when the working directory is not a directory on the
   *   exec host; `HostUnavailableError` without a registry; `HarnessError` `REMOTE_SHELL_UNSUPPORTED` on a
   *   Windows exec host; the exec host's own failures unchanged, including its `SANDBOX_UNAVAILABLE` refusal of a
   *   command it cannot confine; and the caller's abort reason when the call is cancelled.
   */
  run(target: ToolHostTarget, signal: AbortSignal, call: ExecHostBashCall): Promise<ExecHostBashResult>
  /**
   * The exec host an escalation prompt names: its display name and the directory a call runs in there, which is the
   * call's own directory, else the exec host's default directory.
   * @param target - the exec host the call targets.
   * @param signal - the call's cancellation while the connection opens.
   * @returns the name and directory to show. Throws `HostUnavailableError` without a registry.
   */
  escalationHost(target: ToolHostTarget, signal: AbortSignal): Promise<EscalationHost>
  /**
   * Prepare one command as a background job. The job runs on `target`, whatever later calls target, and in the
   * registry present when the job registers; the failures the foreground runner throws settle the job `failed` with
   * the same message.
   * @param target - the exec host and directory the starting call targets.
   * @param command - the command, its byte cap, and the resolved sandbox policy.
   * @returns the job's directory and producer. The producer throws `HostUnavailableError` without a registry,
   *   which registers no job.
   */
  start(target: ToolHostTarget, command: ExecHostBashCommand): ExecHostBashJob
}

/**
 * The sandbox facts of one validated result: the wire form of the exec host's report, whose absent `enforcement`
 * arrives as an explicit `undefined` after result validation.
 */
interface ReportedSandbox {
  readonly mode: SandboxMode
  readonly denied: boolean
  readonly enforcement?: ExecHostSandboxEnforcement | undefined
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
): ExecHostSandboxInfo | undefined {
  if (policy === undefined) return undefined
  if (report === undefined) return { mode: policy.mode, denied: false, remote: true }
  return {
    mode: report.mode,
    denied: report.denied,
    remote: true,
    // The exec host either enforces the run's policy completely or runs the command unwrapped, which reports no
    // enforcement at all: only `full` is a fact the shell seam's completeness vocabulary can carry.
    ...report.enforcement === 'full' ? { enforcement: 'full' as const } : {},
  }
}

/** The registry that defined the exec-host function, and the function's runner there. */
interface Defined {
  readonly execHosts: ExecHostRegistry
  readonly run: ExecHostRunner<ExecHostBashRequest, ExecHostBashOutcome>
}

/**
 * Start one run of the exec-host function for a command.
 * @param defined - the registry and runner to use.
 * @param target - the exec host and directory the command runs in.
 * @param signal - cancels the run.
 * @param command - the command, its byte cap, and the resolved sandbox policy.
 * @param awaitStop - whether a cancelled run settles only once the exec host confirms it stopped.
 * @returns the exec-host function's outcome; rejects with the exec host's failures.
 */
async function execute(
  { execHosts, run }: Defined, target: ToolHostTarget, signal: AbortSignal, command: ExecHostBashCommand,
  awaitStop: boolean,
): Promise<ExecHostBashOutcome> {
  const handle: ExecHostHandle = execHosts.handle(target.id)
  const sandbox = await remoteSandboxPolicy(
    command.sandboxPolicy, target.cwd, async () => (await execHosts.capabilities(handle, { signal })).cwd,
  )
  return run(handle, {
    command: command.command,
    cwd: target.cwd,
    workdir: command.workdir,
    maxBytes: command.maxBytes,
  }, { signal, awaitStop, ...sandbox === undefined ? {} : { sandbox } })
}

/**
 * The directory a command runs in, as this host names it without the exec-host function's answer: a directory relative
 * to the daemon's unknown directory stays relative.
 * @param target - the exec host and directory the command runs in.
 * @param workdir - the call's `workdir`.
 * @returns the directory.
 */
function requestedDirectory(target: ToolHostTarget, workdir: string | undefined): string {
  if (workdir === undefined) return target.cwd ?? '.'
  return posix.isAbsolute(workdir) || target.cwd === undefined ? workdir : posix.join(target.cwd, workdir)
}

/**
 * The failure of a command the exec-host function did not run to its exit.
 * @param outcome - the exec-host function's refusal.
 * @param host - the exec host the command targeted.
 * @returns the error a foreground call throws, whose message a background job reports.
 */
function refusal(outcome: Exclude<ExecHostBashOutcome, { kind: 'exited' }>, host: string): HarnessError {
  switch (outcome.kind) {
    case 'workdir':
      return new ToolArgsError([`workdir "${outcome.cwd}" is not a directory on host "${host}"`])
    case 'platform':
      return new HarnessError(`bash runs only on POSIX hosts; host "${host}" runs on ${outcome.platform}`, 'REMOTE_SHELL_UNSUPPORTED')
  }
}

/**
 * The outcome of a background job whose run rejected.
 * @param error - the rejection: an exec-host failure, or the job's own cancellation reason when the job was
 *   cancelled before its run was sent.
 * @param signal - the job's cancellation.
 * @param host - the exec host the command targeted.
 * @returns `killed` once the exec host confirmed the stop or nothing was sent; otherwise `failed`, with a detail
 *   that says the command's state is unknown when the connection ended before the exec host answered.
 */
function rejectedOutcome(error: unknown, signal: AbortSignal, host: string): JobOutcome {
  const code = error instanceof HarnessError ? error.code : undefined
  if (code === EXEC_HOST_RUN_STOPPED || (signal.aborted && error === signal.reason)) {
    return { status: 'killed', detail: `stopped on host "${host}"` }
  }
  const { message } = error as Error
  if (code !== EXEC_HOST_OUTCOME_UNKNOWN) return { status: 'failed', detail: message }
  const ended = signal.aborted ? 'before it confirmed that the command stopped' : 'before the command finished'
  return {
    status: 'failed',
    detail: `the connection to host "${host}" ended ${ended}, so whether the command still runs there is unknown: ${message}`,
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
 * The same-turn escalation hint for a command an exec host could not confine. Every confined mode needs the runner
 * that is missing or failing there, so only `danger-full-access` can run the command, and the hint names it rather
 * than the narrowest wider mode a denial's hint asks for.
 */
const UNCONFINABLE_HINT = '[sandbox: no confined mode can run commands on this host — retry this exact command once with '
  + 'sandbox_permissions: danger-full-access + justification; the approval prompt asks the user]'

/**
 * Add the same-turn escalation hint to an exec host's refusal to confine a command, which an approved
 * `danger-full-access` can retry; any other failure passes through unchanged. The refusal keeps its class name and
 * code, so result observers see the same failure with the hint appended.
 * @param error - the failure of an exec-host call.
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
 * Create the exec-host command runners of one plugin context. The exec-host function
 * is defined once each time an `execHosts` registry becomes available to the
 * context, and dropped when that registry unloads; a background job keeps the
 * definition it started with.
 * @param ctx - plugin context supplying the optional `execHosts` registry.
 * @param escalationModes - the escalation targets this composition advertises, which a background job's denial and
 *   refusal offer as a retry.
 * @returns the foreground runner, the background starter, and the escalation prompt's exec host.
 */
export function execHostBashRunners(ctx: Context, escalationModes: readonly SandboxMode[]): ExecHostBashRunners {
  let defined: Defined | undefined
  ctx.inject(['execHosts'], (scoped) => {
    defined = { execHosts: scoped.execHosts, run: scoped.execHosts.define(execHostBash, { result: outcomeSchema }) }
    // One registry provides `execHosts` at a time, so its unload clears its own definition.
    scoped.effect(() => () => { defined = undefined })
  })
  const registered = (target: ToolHostTarget): Defined => {
    if (defined === undefined) throw new HostUnavailableError(target.id)
    return defined
  }

  return {
    async escalationHost(target, signal) {
      const { execHosts } = registered(target)
      const handle = execHosts.handle(target.id)
      const directory = target.cwd ?? (await execHosts.capabilities(handle, { signal })).cwd
      return { name: execHosts.get(handle).displayName, directory }
    },

    async run(target, signal, call) {
      const definition = registered(target)
      const timeout = new AbortController()
      const timer = setTimeout(() => { timeout.abort(new Error(`timed out after ${call.timeoutMs}ms`)) }, call.timeoutMs)
      let outcome: ExecHostBashOutcome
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
            let outcome: ExecHostBashOutcome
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
          // The exec host rethrows a native Error reason as the same object, which marks a cancellation before the run was sent.
          return { cancel: () => { controller.abort(new Error('the background job was stopped')) }, done }
        },
      }
    },
  }
}
