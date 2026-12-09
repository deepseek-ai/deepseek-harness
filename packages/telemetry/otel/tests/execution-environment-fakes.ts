import type { Context } from '@deepseek-ai/cordis'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxPolicyRequest } from '@deepseek-ai/dsh-sandbox-policy'
import { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import { SandboxProvider } from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxBackendDescription, SandboxExecutionPolicy, SandboxMode, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellProgram } from '@deepseek-ai/dsh-shell'
import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessHandle, SubprocessOutcome, SubprocessOutputReader, SubprocessSpawnSpec, SubprocessTerminalEnvironment, SubprocessTerminalHandle, SubprocessTerminalSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { MemorySessionDataService, createUnpublishedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SESSION_FORMAT_VERSION, type Session, type SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'

export function outputReader(text: string): SubprocessOutputReader {
  return { readFrom: () => ({ text, nextOffset: 0, lossy: false }) }
}

export function probeHandle(options: {
  readonly stdout?: string | undefined
  readonly stderr?: string | undefined
  readonly outcome?: Promise<SubprocessOutcome> | undefined
}): SubprocessHandle {
  return {
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    collected: {
      ...options.stdout === undefined ? {} : { stdout: outputReader(options.stdout) },
      ...options.stderr === undefined ? {} : { stderr: outputReader(options.stderr) },
    },
    done: options.outcome ?? Promise.resolve({ exitCode: 0, signal: null }),
    terminate: () => {},
    waitForExit: () => Promise.resolve(true),
  }
}

export class FakeSubprocess extends SubprocessRuntime {
  readonly spawns: SubprocessSpawnSpec[] = []
  constructor(ctx: Context, private readonly behavior: {
    readonly resolveExecutable?: (command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal) => Promise<string>
    readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  }) { super(ctx) }
  override resolveExecutable(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string> {
    return this.behavior.resolveExecutable?.(command, env, signal) ?? Promise.resolve(command)
  }
  override terminalEnvironment(): Promise<SubprocessTerminalEnvironment> {
    return Promise.resolve({ platform: 'posix' })
  }
  override spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.spawns.push(spec)
    return this.behavior.spawn(spec)
  }
  override spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return Promise.reject(new Error('spawnTerminal is unused in OTel environment tests'))
  }
}

export class FakeShell extends ShellExecutor {
  constructor(
    ctx: Context, private readonly identity: ShellProgram | undefined, private readonly mode: SandboxMode | undefined,
  ) { super(ctx) }
  override get program(): ShellProgram | undefined { return this.identity }
  override get sandboxMode(): SandboxMode | undefined { return this.mode }
  resolve(_request: ShellExecRequest): ShellExecSpec { throw new Error('resolve is unused in OTel environment tests') }
  execute(_spec: ShellExecSpec): Promise<ShellExecution> { return Promise.reject(new Error('execute is unused in OTel environment tests')) }
}

export class FakeSandbox extends SandboxProvider {
  calls = 0
  signals: (AbortSignal | undefined)[] = []
  constructor(
    ctx: Context,
    private readonly result:
      | SandboxBackendDescription
      | Error
      | undefined
      | ((signal?: AbortSignal) => Promise<SandboxBackendDescription | undefined>),
  ) { super(ctx) }
  override confine(_argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return Promise.reject(new Error('confine is unused in OTel environment tests'))
  }
  override describe(signal?: AbortSignal): Promise<SandboxBackendDescription | undefined> {
    this.calls += 1
    this.signals.push(signal)
    if (typeof this.result === 'function') return this.result(signal)
    return this.result instanceof Error ? Promise.reject(this.result) : Promise.resolve(this.result)
  }
}

export class FakePolicy extends SandboxPolicyService {
  constructor(ctx: Context, private readonly result: SandboxExecutionPolicy | Error) {
    super(ctx, { mode: 'read-only', workspaceRoot: '/workspace' })
  }
  override resolve(_request?: SandboxPolicyRequest): SandboxExecutionPolicy {
    if (this.result instanceof Error) throw this.result
    return this.result
  }
}

export class FakeWorkingDirectory extends WorkingDirectoryService {
  constructor(ctx: Context, private readonly currentDirectory: string) {
    super(ctx, { defaultDirectory: currentDirectory })
  }
  override get(_session: Session): string {
    return this.currentDirectory
  }
}

export async function makeSession(ctx: Context, cwd?: string): Promise<Session> {
  await ctx.plugin(MemorySessionDataService)
  const id = brandString<SessionId>('execution-env-snapshot')
  return createUnpublishedSession(ctx, {
    id,
    header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, ...cwd === undefined ? {} : { cwd } },
  })
}
