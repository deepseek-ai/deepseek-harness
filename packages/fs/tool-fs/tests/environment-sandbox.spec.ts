/**
 * File-tool calls bound to an execution environment pass the call's sandbox policy to each mutation, whose every run
 * carries it, while the runs that only read carry none. A denial that environment enforces reaches the model exactly as
 * a local one does: the shared `[sandbox: …]` marker and escalation hint with the structured `FS_SANDBOX_DENIED` code.
 * An escalation is approved on this host before any run, and the prompt names the environment and the directory the
 * call runs in. The fake environment runs the real file operations in this process and rejects like a daemon-side
 * denial, so no daemon and no sandbox backend are involved.
 */
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import EnvironmentRegistry, {
  EnvironmentError, type EnvironmentCapabilities, type EnvironmentContext, type EnvironmentDefineOptions,
  type EnvironmentFunction, type EnvironmentHandlers, type EnvironmentRunner, type EnvironmentSandbox, type EnvironmentValue,
} from '@deepseek-ai/dsh-environment'
import { FileSystem } from '@deepseek-ai/dsh-fs'
import * as FsPolicy from '@deepseek-ai/dsh-fs-observation-policy'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { escalationHintMarker, type SandboxExecutionPolicy, type SandboxMode } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolEnvironmentId, type ToolEnvironmentTarget, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import { sessionAgent } from './session-fixture.ts'

const buildHost = brandString<ToolEnvironmentId>('build-host')
const registryConfig = {
  maxFrameBytes: 64 * 1024, maxMessageBytes: 64 * 1024, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
}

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

/** The file operations that write, which a daemon-side guard can refuse. */
const WRITES: ReadonlySet<string> = new Set(['write', 'edit', 'store', 'delete', 'move'])

/** The file operations a mutation runs: its writes, and the load of the source a patch or move applies its hunks to. */
const MUTATION_RUNS: ReadonlySet<string> = new Set([...WRITES, 'load'])

/** One run that reached the environment: its file operation and the policy it carried. */
interface Run {
  readonly op: string
  readonly sandbox: SandboxExecutionPolicy | undefined
}

/** A mounted `ctx.fs` whose every operation fails, so any local access is visible. */
class RefusingFs extends FileSystem {
  private refuse(): never { throw new Error('ctx.fs must not be used by a non-local call') }
  override resolve(): never { return this.refuse() }
  override processPath(): never { return this.refuse() }
  override fileUrl(): never { return this.refuse() }
  override contains(): never { return this.refuse() }
  override stat(): never { return this.refuse() }
  override lstat(): never { return this.refuse() }
  override readText(): never { return this.refuse() }
  override streamText(): never { return this.refuse() }
  override readBytes(): never { return this.refuse() }
  override readByteRange(): never { return this.refuse() }
  override listDir(): never { return this.refuse() }
  override writeText(): never { return this.refuse() }
  override editText(): never { return this.refuse() }
  override patchText(): never { return this.refuse() }
  override deleteFile(): never { return this.refuse() }
  override moveFile(): never { return this.refuse() }
  override watch(): never { return this.refuse() }
}

/** The mounted `ctx.fs` that also advertises confinement, so the tools resolve and advertise a policy. */
class ConfiningRefusingFs extends RefusingFs {
  override get sandboxMode(): SandboxMode { return 'workspace-write' }
}

/**
 * Runs each environment function in this process — so coverage observes the real file operations — while recording
 * every run's operation and policy. A confined policy denies writes here, which it reports the way a daemon-side guard
 * does: a failed run whose reported failure carries `SANDBOX_DENIED`.
 */
class FakeEnvironments extends EnvironmentRegistry {
  /** The daemon machine's `process.platform`. */
  platform = 'linux'
  /** The daemon process's working directory. */
  cwd = '/srv/daemon'
  /** Every run, in run order. */
  recorded: Run[] = []
  /** Whether write runs are refused by this environment's sandbox. */
  deniesMutations = false
  /** Whether this environment refuses every run carrying a confined policy before anything runs there. */
  refusable = false

  override define<A extends EnvironmentValue, T, H extends EnvironmentHandlers = Record<never, never>>(
    fn: EnvironmentFunction<A, NoInfer<H>>, options: EnvironmentDefineOptions<T, H>,
  ): EnvironmentRunner<A, T> {
    return async (_handle, args, call) => {
      const { signal, sandbox } = call
      const { op } = args as { readonly op: string }
      this.recorded.push({ op, sandbox })
      if (this.refusable && sandbox !== undefined && sandbox.mode !== 'danger-full-access') {
        throw new EnvironmentError(
          'this daemon cannot enforce a confined sandbox policy',
          'SANDBOX_UNAVAILABLE',
        )
      }
      if (this.deniesMutations && WRITES.has(op)) {
        const message = `cannot ${op} a file: sandbox mode "${sandbox?.mode ?? 'read-only'}" does not allow it`
        throw new EnvironmentError(message, 'ENVIRONMENT_RUN_FAILED', {
          // The daemon artifact cannot load the harness error class, so a sandbox failure crosses under its own name.
          remote: { name: 'SandboxError', message, code: 'SANDBOX_DENIED' },
        })
      }
      signal.throwIfAborted()
      const env: EnvironmentContext<H> = {
        fs: fsPromises, path, cwd: this.cwd, platform: this.platform, signal, limits: this.limits,
        sandbox: runSandbox(sandbox, this.cwd),
        exec: () => Promise.reject(new Error('no command runs here')),
        origin: {} as EnvironmentContext<H>['origin'],
      }
      return options.result.parse(structuredClone(await fn(structuredClone(args), env)))
    }
  }

  /** The daemon's capability report: its platform, its default directory and its sandbox capability. */
  override async capabilities(): Promise<EnvironmentCapabilities> {
    return { platform: this.platform, cwd: this.cwd, sandbox: { runners: ['bwrap'], enforcement: 'full' } }
  }
}

let dir: string
let ctx: Context | undefined
let daemon: FakeEnvironments | undefined

/**
 * Compose the file tools over a fake environment, registered as "Build host", that runs the real file operations.
 * @param options - the resolved policy, or none; the daemon's default directory; whether `ctx.approval` is composed.
 */
async function setup(options: {
  mode?: SandboxMode
  defaultDirectory?: string
  unconfined?: boolean
  approval?: boolean
} = {}): Promise<void> {
  const context = new Context()
  provideWorkingDirectoryFixture(context, '/local/project')
  await context.plugin(PersistedSessionDataService)
  await context.plugin(SessionProjectionRegistry)
  await context.plugin(SystemPrompt)
  await context.plugin(ToolRuntime)
  await context.plugin(NativeToolRegistry)
  if (options.mode !== undefined) await context.plugin(SandboxPolicyService, { mode: options.mode })
  await context.plugin(options.mode === undefined || options.unconfined === true ? RefusingFs : ConfiningRefusingFs)
  await context.plugin(FsPolicy)
  if (options.approval === true) await context.plugin(ApprovalService)
  await context.plugin(ToolFs)
  await context.plugin(FakeEnvironments, registryConfig)
  const fake = context.get('environments') as FakeEnvironments
  // The fake answers runs and capabilities itself, so the registration only names the environment.
  context.effect(() => fake.register({ handle: fake.handle(buildHost), displayName: 'Build host' }, {
    open: () => Promise.reject(new Error('the fake environment opens no connection')),
  }))
  if (options.defaultDirectory !== undefined) fake.cwd = options.defaultDirectory
  daemon = fake
  ctx = context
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
    asked.push({ toolName, reason, prompt: displayReason?.en, runsBefore: runs().length })
    return Promise.resolve(outcome)
  })
  return asked
}

const agent = sessionAgent('/local/project')
let callCounter = 0

/**
 * Run one file-tool call bound to `build-host`.
 * @param context - the composed context.
 * @param name - the tool.
 * @param args - the call's arguments.
 * @param cwd - the call's directory in the environment; omitted uses the environment's default directory.
 * @param agent - the calling Agent; omitted is a call made outside a Session.
 * @returns the settled result.
 */
function callInEnvironment(
  context: Context, name: string, args: Record<string, unknown>, cwd?: string, callAgent?: object,
): Promise<ToolExecutionResult> {
  const tool = context.tools.get(name)
  if (tool === undefined) throw new Error(`${name} is not registered`)
  const target: ToolEnvironmentTarget = { id: buildHost, ...cwd !== undefined ? { cwd } : {} }
  return executeDefinitionFixture(context, { ...tool, resolveEnvironment: () => target }, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`environment-fs-sandbox-${++callCounter}`),
    name,
    arguments: args,
    ...callAgent === undefined ? {} : { agent: callAgent as never },
  })
}

function text(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

/** Every run that reached the environment, in run order. */
function runs(): Run[] {
  return (daemon as FakeEnvironments).recorded
}

/**
 * The runs of one `write` call: the resolution of its path, which carries no policy, then the write.
 * @param sandbox - the policy the write passes, or undefined for none.
 * @returns the runs in order.
 */
function writeRuns(sandbox: SandboxExecutionPolicy | undefined): Run[] {
  return [{ op: 'resolve', sandbox: undefined }, { op: 'write', sandbox }]
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-environment-fs-sandbox-')))
})

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  daemon = undefined
  await rm(dir, { recursive: true, force: true })
})

describe('file tools in a confined environment', () => {
  it.each(['read-only', 'workspace-write'] as const)('passes the resolved %s policy to the environment write, and none to its resolution', async (mode) => {
    await setup({ mode })
    const result = await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'hello\n' }, dir, agent)
    expect(result.isError).toBe(false)
    expect(runs()).toEqual(writeRuns({ mode, workspaceRoot: dir }))
  })

  it('passes the policy to the write of a call made outside a Session', async () => {
    await setup({ mode: 'workspace-write' })
    expect((await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, dir, undefined)).isError).toBe(false)
    expect(runs()).toEqual(writeRuns({ mode: 'workspace-write', workspaceRoot: dir }))
  })

  it('sends no policy with a read', async () => {
    await setup({ mode: 'read-only' })
    await writeFile(path.join(dir, 'a.txt'), 'hello\n')
    const read = await callInEnvironment(ctx as Context, 'read', { file_path: 'a.txt' }, dir, agent)
    expect(read.isError, text(read)).toBe(false)
    expect(runs().length).toBeGreaterThan(0)
    expect(runs().filter(run => run.sandbox !== undefined)).toEqual([])
  })

  it('passes the policy to every run of an edit and a patch, and none to the runs that only read', async () => {
    await setup({ mode: 'workspace-write' })
    for (const name of ['a.txt', 'old.txt', 'gone.txt']) {
      await writeFile(path.join(dir, name), 'one\n')
      expect((await callInEnvironment(ctx as Context, 'read', { file_path: name }, dir, agent)).isError).toBe(false)
    }
    const edited = await callInEnvironment(ctx as Context, 'edit', { file_path: 'a.txt', old_string: 'one', new_string: 'uno' }, dir, agent)
    expect(edited.isError, text(edited)).toBe(false)
    const patch = [
      '*** Begin Patch',
      '*** Add File: new.txt', '+created',
      '*** Update File: a.txt', '@@', '-uno', '+eins',
      '*** Update File: old.txt', '*** Move to: renamed.txt', '@@', '-one', '+renamed',
      '*** Delete File: gone.txt',
      '*** End Patch',
    ].join('\n')
    const patched = await callInEnvironment(ctx as Context, 'apply_patch', { input: patch }, dir, agent)
    expect(patched.isError, text(patched)).toBe(false)
    expect((await readdir(dir)).sort()).toEqual(['a.txt', 'new.txt', 'renamed.txt'])
    // The edit, then the patch's add, update (load, store), move (load, move) and delete.
    const policy = { mode: 'workspace-write', workspaceRoot: dir }
    expect(runs().filter(run => MUTATION_RUNS.has(run.op)))
      .toEqual(['edit', 'write', 'load', 'store', 'load', 'move', 'delete'].map(op => ({ op, sandbox: policy })))
    expect(runs().filter(run => !MUTATION_RUNS.has(run.op) && run.sandbox !== undefined)).toEqual([])
  })

  it('takes the workspace root from the environment when the call names no directory', async () => {
    await setup({ mode: 'workspace-write', defaultDirectory: dir })
    expect((await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, undefined, agent)).isError).toBe(false)
    expect(runs()).toEqual(writeRuns({ mode: 'workspace-write', workspaceRoot: dir }))
  })

  it('passes no policy for danger-full-access when the call names no directory', async () => {
    await setup({ mode: 'danger-full-access', defaultDirectory: dir })
    // An absent policy already means the access danger-full-access grants, so no root has to be looked up there.
    expect((await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, undefined, agent)).isError).toBe(false)
    expect(runs()).toEqual(writeRuns(undefined))
  })

  it('passes no policy when the mounted filesystem advertises no confinement', async () => {
    // The local path resolves no mode when ctx.fs does not confine, whatever policy service the composition mounts.
    await setup({ mode: 'workspace-write', unconfined: true })
    await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, dir, agent)
    expect(runs()).toEqual(writeRuns(undefined))
  })

  it('passes no policy when the composition mounts none', async () => {
    await setup()
    await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, dir, agent)
    expect(runs()).toEqual(writeRuns(undefined))
  })

  it('surfaces a denial of the environment as the local one, with the escalation hint', async () => {
    await setup({ mode: 'read-only' })
    ;(daemon as FakeEnvironments).deniesMutations = true
    const result = await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, dir, agent)
    expect(result.error).toMatchObject({ info: { name: 'FsError', code: 'FS_SANDBOX_DENIED' } })
    expect(text(result)).toBe(`Error: [sandbox: file access denied under read-only mode]\n${escalationHintMarker('operation')}`)
  })

  it('asks approval on this host naming the environment and its directory, then passes the granted mode to the write', async () => {
    await setup({ mode: 'read-only', approval: true })
    const asked = answerApprovals('allowed-once')
    const result = await callInEnvironment(ctx as Context, 'write', {
      file_path: 'a.txt', content: 'x', sandbox_permissions: 'workspace-write', justification: 'the build writes its cache',
    }, dir, sessionAgent('/local/project'))
    expect(result.isError, text(result)).toBe(false)
    expect(asked).toEqual([{
      toolName: 'write',
      reason: `escalate sandbox to workspace-write on Build host in ${dir}: the build writes its cache`,
      prompt: `Allow this operation on Build host in ${dir} with workspace-write permissions: the build writes its cache`,
      runsBefore: 0,
    }])
    expect(runs()).toEqual(writeRuns({ mode: 'workspace-write', workspaceRoot: dir }))
    expect(await readdir(dir)).toEqual(['a.txt'])
  })

  it('names the environment default directory in the prompt when the call names none', async () => {
    await setup({ mode: 'read-only', approval: true, defaultDirectory: dir })
    const asked = answerApprovals('allowed-once')
    const result = await callInEnvironment(ctx as Context, 'write', {
      file_path: 'a.txt', content: 'x', sandbox_permissions: 'workspace-write', justification: 'the build writes its cache',
    }, undefined, sessionAgent('/local/project'))
    expect(result.isError, text(result)).toBe(false)
    expect(asked.map(request => request.reason)).toEqual([`escalate sandbox to workspace-write on Build host in ${dir}: the build writes its cache`])
    expect(runs()).toEqual(writeRuns({ mode: 'workspace-write', workspaceRoot: dir }))
    expect(await readdir(dir)).toEqual(['a.txt'])
  })

  it('fails a rejected escalation before anything reaches the environment', async () => {
    await setup({ mode: 'read-only', approval: true })
    const asked = answerApprovals('rejected')
    const result = await callInEnvironment(ctx as Context, 'write', {
      file_path: 'a.txt', content: 'x', sandbox_permissions: 'workspace-write', justification: 'the build writes its cache',
    }, dir, sessionAgent('/local/project'))
    expect(result.error).toMatchObject({ info: { name: 'SandboxEscalationError', code: 'SANDBOX_ESCALATION_REJECTED' } })
    expect(asked).toHaveLength(1)
    expect(runs()).toEqual([])
    expect(await readdir(dir)).toEqual([])
  })

  it('passes a repeated standing mode to the write without asking approval', async () => {
    await setup({ mode: 'workspace-write', approval: true })
    const asked = answerApprovals('rejected')
    const result = await callInEnvironment(ctx as Context, 'write', {
      file_path: 'a.txt', content: 'x', sandbox_permissions: 'workspace-write', justification: 'the build writes its cache',
    }, dir, sessionAgent('/local/project'))
    expect(result.isError, text(result)).toBe(false)
    expect(asked).toEqual([])
    expect(runs()).toEqual(writeRuns({ mode: 'workspace-write', workspaceRoot: dir }))
  })

  it('reports the refusal of a mode the environment cannot enforce', async () => {
    await setup({ mode: 'read-only' })
    ;(daemon as FakeEnvironments).refusable = true
    const result = await callInEnvironment(ctx as Context, 'write', { file_path: 'a.txt', content: 'x' }, dir, agent)
    expect(result.error).toMatchObject({ info: { code: 'SANDBOX_UNAVAILABLE' } })
    expect(text(result)).toBe('Error: this daemon cannot enforce a confined sandbox policy')
  })
})
