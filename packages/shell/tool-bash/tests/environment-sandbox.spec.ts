/**
 * A `bash` call that targets a non-local environment carries the sandbox policy resolved on this host with its run: the
 * target machine enforces it and reports what it observed, and this tool publishes exactly those facts. An escalation is
 * approved on this host before anything reaches the target, and the prompt names the environment and the directory the
 * call runs in. The fake environment answers `exec` instead of spawning anything and reports the facts its own sandbox
 * wrapper would, so these tests pin the policy that travels and the facts that come back without any sandbox backend on
 * the test host.
 */
import * as fsPromises from 'node:fs/promises'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import EnvironmentRegistry, {
  EnvironmentError, type EnvironmentCapabilities, type EnvironmentContext, type EnvironmentDefineOptions,
  type EnvironmentExecResult, type EnvironmentExecSandbox, type EnvironmentFunction, type EnvironmentHandlers,
  type EnvironmentHandle, type EnvironmentRunner, type EnvironmentSandbox, type EnvironmentValue,
} from '@deepseek-ai/dsh-environment'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { HarnessError, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellProcess } from '@deepseek-ai/dsh-shell'
import { escalationHintMarker, type SandboxExecutionPolicy, type SandboxMode } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolEnvironmentId } from '@deepseek-ai/dsh-tools'
import { executeDefinitionFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { createLiveSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import { withEscalationHint } from '../src/environment.ts'

const buildHost = brandString<ToolEnvironmentId>('build-host')
const registryConfig = {
  maxFrameBytes: 16 * 1024, maxMessageBytes: 64 * 1024, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 200, connectTimeoutMs: 10_000,
}

/** One command's answer in the fake environment. */
type Answer = EnvironmentExecResult

/**
 * The sandbox facts a daemon gives one run's code, derived from the policy that run carried: a confined policy is
 * enforced completely, and a run under no policy, or under `danger-full-access`, is fenced by nothing.
 * @param policy - the policy the run carried, or undefined for a run without one.
 * @param cwd - the daemon's working directory, the root of a run that names none.
 * @returns the facts the run's code sees as `env.sandbox`.
 */
function runSandbox(policy: SandboxExecutionPolicy | undefined, cwd: string): EnvironmentSandbox {
  if (policy === undefined || policy.mode === 'danger-full-access') {
    return { mode: 'danger-full-access', enforcement: 'none', workspaceRoot: cwd, additionalWritableRoots: [], canWrite: () => Promise.resolve(true) }
  }
  return {
    mode: policy.mode,
    enforcement: 'full',
    workspaceRoot: policy.workspaceRoot,
    additionalWritableRoots: policy.additionalWritableRoots ?? [],
    canWrite: () => Promise.resolve(true),
  }
}

/** The hint a refusal to confine carries: only `danger-full-access` runs a command where no runner confines it. */
const UNCONFINABLE_HINT = '[sandbox: no confined mode can run commands in this environment — retry this exact command once with '
  + 'sandbox_permissions: danger-full-access + justification; the approval prompt asks the user]'

/** A command answer the fake environment returns instead of spawning anything. */
function exited(stdout: string, exitCode = 0, stderr = ''): Answer {
  return { exitCode, signal: null, stdout, stderr, stdoutTruncated: false, stderrTruncated: false }
}

/**
 * The facts a daemon wrapped by its own sandbox reports for one command: the mode the run carried, the mechanism's
 * enforcement, and whether the sandbox denied the command's file effects. A run under no policy, or under
 * `danger-full-access`, ran unwrapped, so it reports that mode and no enforcement.
 */
function observed(sandbox: SandboxExecutionPolicy | undefined, denied: boolean): EnvironmentExecSandbox {
  if (sandbox === undefined || sandbox.mode === 'danger-full-access') return { mode: 'danger-full-access', denied: false }
  return { mode: sandbox.mode, enforcement: 'full', denied }
}

/**
 * Runs each environment function in this process — so coverage observes it — and records every policy and `exec` argv
 * instead of spawning it. `platform` and `cwd` stand in for the daemon's own.
 */
class FakeEnvironments extends EnvironmentRegistry {
  /** The daemon machine's `process.platform`. */
  platform = 'linux'
  /** The daemon process's working directory. */
  cwd = '/srv/daemon'
  /** The policy every run carried, in run order; undefined for a run that carried none. */
  policies: (SandboxExecutionPolicy | undefined)[] = []
  /** Every argv the daemon was asked to run, in order. */
  execs: { argv: readonly string[]; cwd: string | undefined }[] = []
  /** Answers one `exec` itself; undefined keeps the default answer. */
  answer: ((argv: readonly string[]) => Answer | Error | undefined) | undefined
  /** Blocks the matching `exec` until the run is aborted. */
  hang: (argv: readonly string[]) => boolean = () => false
  /** Whether this daemon's sandbox denies the file effects of the commands it answers. */
  denied = false
  /** Whether this daemon refuses the commands of every confined run, as one with no usable runner does. */
  refusable = false
  /** Whether the capability report waits until the caller cancels it, rejecting with the cancellation reason. */
  slowCapabilities = false

  override define<A extends EnvironmentValue, T, H extends EnvironmentHandlers = Record<never, never>>(
    fn: EnvironmentFunction<A, NoInfer<H>>, options: EnvironmentDefineOptions<T, H>,
  ): EnvironmentRunner<A, T> {
    return async (_handle, args, call) => {
      const { signal, sandbox } = call
      if (this.refusable && sandbox !== undefined && sandbox.mode !== 'danger-full-access') {
        throw new EnvironmentError(
          `this daemon cannot enforce sandbox mode "${sandbox.mode}"`,
          'SANDBOX_UNAVAILABLE',
        )
      }
      this.policies.push(sandbox)
      signal.throwIfAborted()
      const env: EnvironmentContext<H> = {
        fs: fsPromises, path, cwd: this.cwd, platform: this.platform, signal, limits: this.limits,
        sandbox: runSandbox(sandbox, this.cwd),
        exec: (argv, execOptions) => this.run(argv, execOptions?.cwd, signal, sandbox),
        origin: {} as EnvironmentContext<H>['origin'],
      }
      return options.result.parse(structuredClone(await fn(structuredClone(args), env)))
    }
  }

  /** The daemon's capability report: its platform, its default directory and its sandbox capability. */
  override async capabilities(_handle: EnvironmentHandle, { signal }: { readonly signal: AbortSignal }): Promise<EnvironmentCapabilities> {
    if (this.slowCapabilities) {
      await new Promise((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason as Error)
        else signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
      })
    }
    return {
      platform: this.platform,
      cwd: this.cwd,
      sandbox: { runners: ['bwrap'], enforcement: 'full' },
    }
  }

  /** Answer one `exec` from the canned table, or hang until the run is aborted. */
  private run(
    argv: readonly string[], cwd: string | undefined, signal: AbortSignal, sandbox: SandboxExecutionPolicy | undefined,
  ): Promise<Answer> {
    this.execs.push({ argv: [...argv], cwd })
    if (this.hang(argv)) {
      return new Promise((_resolve, reject) => {
        // A loaded runner can reach the call's deadline before this exec starts; an `abort` that already fired never
        // reaches a listener added now.
        if (signal.aborted) {
          reject(signal.reason as Error)
          return
        }
        signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
      })
    }
    const answer = this.answer?.(argv) ?? exited('')
    if (answer instanceof Error) return Promise.reject(answer)
    return Promise.resolve({ ...answer, sandbox: answer.sandbox ?? observed(sandbox, this.denied) })
  }
}

/** A local executor that advertises confinement and runs no local command: only environment calls may execute. */
class ConfiningExecutor extends LocalBashExecutor {
  override get sandboxMode() { return 'read-only' as const }
  override execute(): never { throw new Error('a sandboxed composition must not run a local command') }
}

/** An output reader over streams that hold nothing. */
const silentReader = { readFrom: (fromByte: number) => ({ text: '', nextOffset: fromByte, lossy: false }) }

/** A local executor that advertises confinement and settles every command with a policy denial. */
class DenyingExecutor extends ShellExecutor {
  override get sandboxMode() { return 'read-only' as const }

  resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? process.cwd(),
      stdoutMaxBytes: request.stdoutMaxBytes ?? 64_000,
      timeoutMs: request.timeoutMs ?? 1000,
      onExpiry: request.onExpiry ?? 'kill',
      ...request.signal === undefined ? {} : { signal: request.signal },
      sandboxPolicy: request.sandboxPolicy ?? { mode: 'read-only', workspaceRoot: process.cwd() },
    }
  }

  execute(spec: ShellExecSpec): Promise<ShellExecution> {
    const status: ShellProcess = {
      status: 'completed',
      exitCode: 1,
      signal: null,
      done: Promise.resolve(),
      sandbox: { mode: 'read-only', denied: true, enforcement: 'full' },
      readOutput: () => ({ delta: '', lossy: false }),
      observed: { stdout: silentReader, stderr: silentReader },
      kill: () => false,
    }
    return Promise.resolve({
      ...status,
      result: () => Promise.resolve({
        exitCode: 1,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: spec.timeoutMs,
        stdout: { text: '', truncated: false },
        stderr: { text: 'bash: /etc/passwd: Read-only file system\n', truncated: false },
        sandbox: { mode: 'read-only', denied: true, enforcement: 'full' },
      }),
    })
  }
}

let dir: string
let ctx: Context | undefined
let daemon: FakeEnvironments | undefined

/**
 * Compose the tool over a fake environment, registered as "Build host", that answers every `exec`.
 * @param options - the resolved policy, or none; extra granted roots; the daemon's default directory; whether the job
 *   tools and `ctx.approval` are composed.
 */
async function setup(options: {
  mode?: SandboxMode
  additionalWritableRoots?: readonly string[]
  defaultDirectory?: string
  denyLocal?: boolean
  jobs?: boolean
  approval?: boolean
} = {}): Promise<void> {
  const context = new Context()
  provideWorkingDirectoryFixture(context)
  await context.plugin(PersistedSessionDataService)
  await context.plugin(SessionProjectionRegistry)
  await context.plugin(SystemPrompt)
  await context.plugin(ToolRuntime)
  await context.plugin(NativeToolRegistry)
  if (options.jobs === true) {
    await context.plugin(AgentRegistry)
    await context.plugin(LocalJobRegistry, { pumpPollMs: 25 })
    await context.plugin(ToolJobs)
  }
  if (options.approval === true) await context.plugin(ApprovalService)
  await context.plugin(LocalSubprocessRuntime)
  await context.plugin(BashEnvPlugin)
  if (options.mode === undefined) {
    await context.plugin(LocalBashExecutor, { timeoutMs: 10_000 })
  } else {
    const mode = options.mode
    const additionalWritableRoots = options.additionalWritableRoots
    await context.plugin(SandboxPolicyService, additionalWritableRoots === undefined
      ? { mode }
      : { mode, additionalWritableRoots: [...additionalWritableRoots] })
    if (options.denyLocal === true) await context.plugin(DenyingExecutor)
    else await context.plugin(ConfiningExecutor, { timeoutMs: 10_000 })
  }
  await context.plugin(FakeEnvironments, registryConfig)
  await context.plugin(ToolBash)
  const fake = context.get('environments') as FakeEnvironments
  // The fake answers runs and capabilities itself, so the registration only names the environment.
  context.effect(() => fake.register({ handle: fake.handle(buildHost), displayName: 'Build host' }, {
    open: () => Promise.reject(new Error('the fake environment opens no connection')),
  }))
  if (options.defaultDirectory !== undefined) fake.cwd = options.defaultDirectory
  daemon = fake
  ctx = context
}

/** Owns the Sessions of the calling Agents, so an approval request appends its audit events to a live log. */
const sessionHost = new Context()
await sessionHost.plugin(SessionStore)
await sessionHost.plugin(MemorySessionDataService)
afterAll(() => sessionHost.fiber.dispose())
let sessions = 0

/**
 * An Agent of `context` in the middle of a turn, as an approval request requires.
 * @param context - the composed context; the Agent registers there when it composes an agent registry, which a
 *   background job's owner requires.
 * @returns the Agent.
 */
async function callingAgent(context: Context): Promise<Agent> {
  const id = brandString<SessionId>(`environment-sandbox-session-${++sessions}`)
  const session = await createLiveSession(sessionHost, { id })
  session.append('turn/start', { turn: 1 })
  const agent = { id, ctx: context.plugin(() => {}).ctx, session } as Agent
  if (context.get('agents') !== undefined) await context.agents.register(agent)
  return agent
}

/** What one approval request asked, and how many runs had reached the environment when it was asked. */
interface Asked {
  readonly toolName: string
  readonly reason: string | undefined
  /** The English text of the localized prompt. */
  readonly prompt: string | undefined
  readonly runsBefore: number
}

/**
 * Answer every approval request of the composed context with `outcome`.
 * @param outcome - the user's decision.
 * @returns the requests asked, in order.
 */
function answerApprovals(outcome: ApprovalOutcome): Asked[] {
  const asked: Asked[] = []
  ;(ctx as Context).on('approval/request', ({ toolName, reason, displayReason }) => {
    asked.push({ toolName, reason, prompt: displayReason?.en, runsBefore: (daemon as FakeEnvironments).policies.length })
    return Promise.resolve(outcome)
  })
  return asked
}

let callCounter = 0

/** Run one call the way a registry offering tools in `build-host` does: its entry binds the target. */
function callInEnvironment(
  context: Context, args: Record<string, unknown>, cwd?: string, signal = new AbortController().signal, agent?: Agent,
) {
  const tool = context.tools.get('bash')
  if (tool === undefined) throw new Error('bash is not registered')
  const resolveEnvironment = () => ({ id: buildHost, ...cwd !== undefined ? { cwd } : {} })
  return executeDefinitionFixture(context, { ...tool, resolveEnvironment }, {
    signal,
    callId: brandString<ToolCallId>(`environment-sandbox-${++callCounter}`),
    name: 'bash',
    arguments: { description: 'Run an environment command', ...args },
    ...agent === undefined ? {} : { agent },
  })
}

/** Run one call that targets the local environment. */
function callLocal(context: Context) {
  const tool = context.tools.get('bash')
  if (tool === undefined) throw new Error('bash is not registered')
  return executeDefinitionFixture(context, tool, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`local-sandbox-${++callCounter}`),
    name: 'bash',
    arguments: { description: 'Run a local command', command: 'true' },
  })
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

/** Wait for a background job to settle and read it the way the model does. */
async function settledOutput(context: Context, jobId: JobId): Promise<string> {
  return text(await executeToolFixture(context, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`environment-sandbox-job-${++callCounter}`),
    name: 'job_output',
    arguments: { job_id: jobId, wait: true, timeout_ms: 10_000 },
  }))
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-environment-sandbox-')))
})

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  daemon = undefined
  await rm(dir, { recursive: true, force: true })
})

describe('environment bash confinement', () => {
  it.each(['read-only', 'workspace-write'] as const)('carries the resolved %s policy and reports what the target observed', async (mode) => {
    await setup({ mode })
    const result = await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    expect(result.isError).toBe(false)
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode, workspaceRoot: dir }])
    // The command reaches the target unwrapped: that machine confines it, this host no longer does.
    expect((daemon as FakeEnvironments).execs).toEqual([{ argv: ['/usr/bin/env', 'bash', '-c', 'ls'], cwd: dir }])
    expect(result.value).toMatchObject({ exitCode: 0, cwd: dir, sandbox: { mode, denied: false, enforcement: 'full', remote: true } })
  })

  it('takes the workspace root from the environment when the call names no directory', async () => {
    await setup({ mode: 'workspace-write', defaultDirectory: dir })
    await callInEnvironment(ctx as Context, { command: 'ls' })
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'workspace-write', workspaceRoot: dir }])
  })

  it('drops the granted roots and the session identity from the policy it sends', async () => {
    await setup({ mode: 'read-only', additionalWritableRoots: [dir] })
    await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    // Exactly the mode and the target's own root: a granted root is a directory on THIS host.
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'read-only', workspaceRoot: dir }])
  })

  it('carries danger-full-access as the policy that names it, and reports no enforcement', async () => {
    await setup({ mode: 'danger-full-access' })
    const result = await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'danger-full-access', workspaceRoot: dir }])
    expect(result.value).toMatchObject({ sandbox: { mode: 'danger-full-access', denied: false, remote: true } })
    expect(result.value).not.toHaveProperty('sandbox.enforcement')
  })

  it('carries no policy for danger-full-access when the target names no directory', async () => {
    await setup({ mode: 'danger-full-access', defaultDirectory: dir })
    const result = await callInEnvironment(ctx as Context, { command: 'ls' })
    // An absent policy already means the access danger-full-access grants, so no root has to be looked up.
    expect((daemon as FakeEnvironments).policies).toEqual([undefined])
    expect(result.value).toMatchObject({ sandbox: { mode: 'danger-full-access', denied: false } })
  })

  it('carries no policy and reports no facts when the composition mounts none', async () => {
    await setup()
    const result = await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    expect((daemon as FakeEnvironments).policies).toEqual([undefined])
    expect(result.value).not.toHaveProperty('sandbox')
  })

  it('reports the denial the target observed with the escalation hint a local denial carries', async () => {
    await setup({ mode: 'read-only' })
    const fake = daemon as FakeEnvironments
    fake.denied = true
    fake.answer = () => exited('', 1, 'bash: line 1: /etc/passwd: Read-only file system\n')
    const result = await callInEnvironment(ctx as Context, { command: 'echo x >> /etc/passwd' }, dir)
    expect(result.value).toMatchObject({ exitCode: 1, sandbox: { mode: 'read-only', denied: true, enforcement: 'full', remote: true } })
    expect(text(result)).toBe('[stderr]\nbash: line 1: /etc/passwd: Read-only file system\n'
      + '[sandbox: file access denied under read-only mode]\n'
      + `${escalationHintMarker('command')}\n`
      + '[exit code: 1]')
  })

  it('publishes no enforcement for a report that names none', async () => {
    await setup({ mode: 'read-only' })
    // The environment's vocabulary is full|none, and only a wrapped command's completeness is a shell fact: a report
    // that names no runner publishes the mode and denial alone.
    ;(daemon as FakeEnvironments).answer = () => ({ ...exited(''), sandbox: { mode: 'read-only', denied: false, enforcement: 'none' } })
    const result = await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    expect(result.value).toMatchObject({ sandbox: { mode: 'read-only', denied: false, remote: true } })
    expect(result.value).not.toHaveProperty('sandbox.enforcement')
  })

  it('reports the mode and no denial when the call timed out before the target answered', async () => {
    await setup({ mode: 'read-only' })
    ;(daemon as FakeEnvironments).hang = () => true
    const result = await callInEnvironment(ctx as Context, { command: 'sleep 5', timeoutMs: 100 }, dir)
    expect(result.value).toMatchObject({ timedOut: true, sandbox: { mode: 'read-only', denied: false, remote: true } })
    expect(result.value).not.toHaveProperty('sandbox.enforcement')
  })

  it('asks approval on this host naming the environment and its directory, then runs under the granted mode', async () => {
    await setup({ mode: 'read-only', approval: true })
    const asked = answerApprovals('allowed-once')
    const result = await callInEnvironment(ctx as Context, {
      command: 'make install', sandbox_permissions: 'danger-full-access', justification: 'the install writes to /usr/local',
    }, dir, undefined, await callingAgent(ctx as Context))
    expect(asked).toEqual([{
      toolName: 'bash',
      reason: `escalate sandbox to danger-full-access on Build host in ${dir}: the install writes to /usr/local`,
      prompt: `Allow this operation on Build host in ${dir} with danger-full-access permissions: the install writes to /usr/local`,
      runsBefore: 0,
    }])
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'danger-full-access', workspaceRoot: dir }])
    expect(result.value).toMatchObject({ exitCode: 0, sandbox: { mode: 'danger-full-access', denied: false, remote: true } })
  })

  it('names the environment default directory in the prompt when the call names none', async () => {
    await setup({ mode: 'read-only', approval: true, defaultDirectory: dir })
    const asked = answerApprovals('allowed-once')
    const result = await callInEnvironment(ctx as Context, {
      command: 'touch built', sandbox_permissions: 'workspace-write', justification: 'the build writes its output',
    }, undefined, undefined, await callingAgent(ctx as Context))
    expect(result.isError, text(result)).toBe(false)
    expect(asked.map(request => request.reason)).toEqual([`escalate sandbox to workspace-write on Build host in ${dir}: the build writes its output`])
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'workspace-write', workspaceRoot: dir }])
  })

  it('runs nothing when the user rejects the escalation', async () => {
    await setup({ mode: 'read-only', approval: true })
    const asked = answerApprovals('rejected')
    const result = await callInEnvironment(ctx as Context, {
      command: 'make install', sandbox_permissions: 'danger-full-access', justification: 'the install writes to /usr/local',
    }, dir, undefined, await callingAgent(ctx as Context))
    expect(result.error).toMatchObject({ info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_REJECTED' } })
    expect(asked).toHaveLength(1)
    expect((daemon as FakeEnvironments).policies).toEqual([])
    expect((daemon as FakeEnvironments).execs).toEqual([])
  })

  it('runs a repeated standing mode without asking approval', async () => {
    await setup({ mode: 'workspace-write', approval: true })
    const asked = answerApprovals('rejected')
    const result = await callInEnvironment(ctx as Context, {
      command: 'ls', sandbox_permissions: 'workspace-write', justification: 'the build writes its output',
    }, dir, undefined, await callingAgent(ctx as Context))
    expect(result.isError, text(result)).toBe(false)
    expect(asked).toEqual([])
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'workspace-write', workspaceRoot: dir }])
  })

  it('passes the refusal of a target that cannot confine the run under its own name, with the danger-full-access hint', async () => {
    await setup({ mode: 'read-only' })
    ;(daemon as FakeEnvironments).refusable = true
    const result = await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    expect(result.error).toMatchObject({ info: { name: 'EnvironmentError', code: 'SANDBOX_UNAVAILABLE' } })
    expect(text(result)).toBe(`Error: this daemon cannot enforce sandbox mode "read-only"\n${UNCONFINABLE_HINT}`)
    expect((daemon as FakeEnvironments).execs).toHaveLength(0)
  })

  it('passes any other failure of the target unchanged', async () => {
    await setup({ mode: 'read-only' })
    ;(daemon as FakeEnvironments).answer = () => new EnvironmentError('the daemon lost its disk', 'ENVIRONMENT_RUN_FAILED')
    const result = await callInEnvironment(ctx as Context, { command: 'ls' }, dir)
    expect(result.error).toMatchObject({ info: { name: 'EnvironmentError', code: 'ENVIRONMENT_RUN_FAILED' } })
    expect(text(result)).toBe('Error: the daemon lost its disk')
  })

  it('still offers escalation for a denial on this host', async () => {
    await setup({ mode: 'read-only', denyLocal: true })
    const result = await callLocal(ctx as Context)
    expect(text(result)).toBe('[stderr]\nbash: /etc/passwd: Read-only file system\n'
      + '[sandbox: file access denied under read-only mode]\n'
      + '[sandbox: escalation available — retry this exact command once with sandbox_permissions '
      + '(the narrowest wider mode that suffices) + justification; the approval prompt asks the user]\n'
      + '[exit code: 1]')
    expect((daemon as FakeEnvironments).execs).toHaveLength(0)
  })

  it('keeps local calls on the mounted executor', async () => {
    await setup({ mode: 'read-only' })
    const result = await callLocal(ctx as Context)
    expect(text(result)).toContain('a sandboxed composition must not run a local command')
    expect((daemon as FakeEnvironments).execs).toHaveLength(0)
  })
})

describe('environment background bash confinement', () => {
  it('reports the denial the target observed in the job, with the escalation hint', async () => {
    await setup({ mode: 'read-only', jobs: true })
    const fake = daemon as FakeEnvironments
    fake.denied = true
    fake.answer = () => exited('', 1, 'bash: line 1: /etc/passwd: Read-only file system\n')
    const started = await callInEnvironment(ctx as Context, { command: 'echo x >> /etc/passwd', run_in_background: true }, dir)
    expect(await settledOutput(ctx as Context, (started.value as { jobId: JobId }).jobId)).toBe('[stderr]\nbash: line 1: /etc/passwd: Read-only file system\n'
      + `[status: completed, exit code: 1; [sandbox: file access denied under read-only mode] ${escalationHintMarker('command')}]`)
    expect(fake.policies).toEqual([{ mode: 'read-only', workspaceRoot: dir }])
  })

  it('fails the job with the refusal of a target that cannot confine it, with the danger-full-access hint', async () => {
    await setup({ mode: 'read-only', jobs: true })
    ;(daemon as FakeEnvironments).refusable = true
    const started = await callInEnvironment(ctx as Context, { command: 'ls', run_in_background: true }, dir)
    expect(await settledOutput(ctx as Context, (started.value as { jobId: JobId }).jobId)).toBe('(no new output)\n'
      + `[status: failed, this daemon cannot enforce sandbox mode "read-only"\n${UNCONFINABLE_HINT}]`)
    expect((daemon as FakeEnvironments).execs).toHaveLength(0)
  })

  it('settles killed when the job is stopped before its run was sent', async () => {
    await setup({ mode: 'read-only', jobs: true })
    const fake = daemon as FakeEnvironments
    fake.slowCapabilities = true
    // Without a target directory, the policy's root is the environment's default directory, which the job asks for first.
    const started = await callInEnvironment(ctx as Context, { command: 'ls', run_in_background: true })
    const { jobId } = started.value as { jobId: JobId }
    expect(started.value).toEqual({ kind: 'background', jobId, cwd: '.' })
    expect((ctx as Context).jobs.kill(jobId, undefined, 'no longer needed')).toBe('requested')
    expect(await settledOutput(ctx as Context, jobId)).toBe('(no new output)\n[status: killed, stopped in environment "build-host"; no longer needed]')
    expect(fake.execs).toHaveLength(0)
  })

  it('asks approval before it starts a background job, which runs under the granted mode', async () => {
    await setup({ mode: 'read-only', jobs: true, approval: true })
    const agent = await callingAgent(ctx as Context)
    const jobsWhenAsked: number[] = []
    ;(ctx as Context).on('approval/request', () => {
      jobsWhenAsked.push((ctx as Context).jobs.list().length)
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })
    const started = await callInEnvironment(ctx as Context, {
      command: 'make install', run_in_background: true, sandbox_permissions: 'danger-full-access', justification: 'the install writes to /usr/local',
    }, dir, undefined, agent)
    expect(started.isError, text(started)).toBe(false)
    expect(jobsWhenAsked).toEqual([0])
    const settled = await (ctx as Context).jobs.wait((started.value as { jobId: JobId }).jobId, 10_000, agent.id)
    expect(settled.status).toBe('completed')
    expect((daemon as FakeEnvironments).policies).toEqual([{ mode: 'danger-full-access', workspaceRoot: dir }])
  })

  it('starts no job when the user rejects the escalation of a background call', async () => {
    await setup({ mode: 'read-only', jobs: true, approval: true })
    const asked = answerApprovals('rejected')
    const result = await callInEnvironment(ctx as Context, {
      command: 'make install', run_in_background: true, sandbox_permissions: 'danger-full-access', justification: 'the install writes to /usr/local',
    }, dir, undefined, await callingAgent(ctx as Context))
    expect(result.error).toMatchObject({ info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_REJECTED' } })
    expect(asked.map(request => request.reason)).toEqual([`escalate sandbox to danger-full-access on Build host in ${dir}: the install writes to /usr/local`])
    expect((ctx as Context).jobs.list()).toEqual([])
    expect((daemon as FakeEnvironments).policies).toEqual([])
  })

  it('starts no job when the call is cancelled before its job is registered', async () => {
    await setup({ mode: 'read-only', jobs: true })
    const controller = new AbortController()
    const policies = (ctx as Context).get('sandboxPolicy')!
    const resolve = policies.resolve.bind(policies)
    vi.spyOn(policies, 'resolve').mockImplementationOnce((request) => {
      controller.abort()
      return resolve(request)
    })
    const result = await callInEnvironment(ctx as Context, { command: 'ls', run_in_background: true }, dir, controller.signal)
    expect(result.error).toMatchObject({ info: { name: 'AbortError', code: 'ABORTED' } })
    expect((ctx as Context).jobs.list()).toEqual([])
    expect((daemon as FakeEnvironments).execs).toHaveLength(0)
  })
})

describe('withEscalationHint', () => {
  const refusal = new EnvironmentError('this daemon cannot enforce sandbox mode "read-only"', 'SANDBOX_UNAVAILABLE')

  it('adds the danger-full-access hint to a refusal to confine, keeping its name, its code and the refusal as its cause', () => {
    const hinted = withEscalationHint(refusal, ['workspace-write', 'danger-full-access'])
    expect(hinted).toBeInstanceOf(HarnessError)
    expect(hinted).toMatchObject({
      name: 'EnvironmentError',
      message: `this daemon cannot enforce sandbox mode "read-only"\n${UNCONFINABLE_HINT}`,
      code: 'SANDBOX_UNAVAILABLE',
      cause: refusal,
    })
  })

  it('passes other failures, and every failure of a composition that cannot escalate to danger-full-access, unchanged', () => {
    const modes: readonly SandboxMode[] = ['workspace-write', 'danger-full-access']
    const unreachable = new EnvironmentError('the daemon is unreachable', 'ENVIRONMENT_UNREACHABLE')
    const plain = new Error('SANDBOX_UNAVAILABLE')
    expect(withEscalationHint(unreachable, modes)).toBe(unreachable)
    expect(withEscalationHint(plain, modes)).toBe(plain)
    expect(withEscalationHint(refusal, [])).toBe(refusal)
    // A narrower escalation still needs the runner that refused, so it is no remedy to hint at.
    expect(withEscalationHint(refusal, ['workspace-write'])).toBe(refusal)
  })
})
