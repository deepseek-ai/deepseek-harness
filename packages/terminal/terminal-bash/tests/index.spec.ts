/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */

import { describe, expect, it, vi } from 'vitest'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService, unsupportedModel, provideWorkingDirectoryFixture, unsupportedInbox, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { PassThrough } from 'node:stream'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { createScope } from '@deepseek-ai/dsh-scope'
import SessionStore from '@deepseek-ai/dsh-session-store'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import SandboxProvider from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import SandboxPolicyService, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TerminalSessionService, { TerminalBackendCleanupError, type TerminalSessionId } from '@deepseek-ai/dsh-terminal'
import type { TerminalSendRequest, TerminalWaitReason } from '@deepseek-ai/dsh-terminal'
import { BashTerminalBackend, PWSH_PROMPT_SETUP } from '@deepseek-ai/dsh-terminal-bash'
import { ENCODING_PREAMBLE } from '@deepseek-ai/dsh-pwsh-local'
import * as ptyLocal from '@deepseek-ai/dsh-terminal-bash'
import type { ResolvedConfig } from '@deepseek-ai/dsh-terminal-bash/src/config.ts'
import type { LocalPtySession } from '@deepseek-ai/dsh-terminal-bash/src/session.ts'
import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessHandle,
  SubprocessSpawnSpec,
  SubprocessTerminalHandle,
  SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { brandString } from '@deepseek-ai/dsh-brand'

class EmptySandbox extends SandboxProvider {
  async confine(_argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return { argv: [], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

class RecordingSandbox extends SandboxProvider {
  calls: { argv: readonly string[]; policy: SandboxPolicy }[] = []

  async confine(argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> {
    this.calls.push({ argv, policy })
    return { argv: ['/sandbox', '--', ...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

function config(): ResolvedConfig {
  return {
    backendType: 'shell', shellDialect: 'bash', shellPath: '/bin/bash', shellArgs: [], rows: 24, cols: 80,
    scrollbackLines: 10, scrollbackMaxBytes: 100, maxReadBytes: 50,
    pollIntervalMs: 10, exactProbeAfterMs: 20, idleSilenceMs: 50, handoffGraceMs: 10, promptTailGraceMs: 0, timeoutMs: 100,
    disposeGraceMs: 10,
  }
}

async function agent(ctx: Context, cwd?: string): Promise<Agent> {
  const id = brandString<SessionId>('agent')
  const session = await createUnpublishedSession(ctx, {
    id, header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, ...cwd === undefined ? {} : { cwd } },
  })
  return {
    id, options: {}, session, model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx,
    send: () => {},
    followup: () => {}, steer: () => {}, inject: () => {}, wake: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function terminalHandle(): SubprocessTerminalHandle {
  const output = new PassThrough()
  return {
    pid: 123,
    output,
    done: Promise.resolve({ exitCode: 0, signal: null }),
    write: async () => {},
    resize: async () => {},
    inspectActivity: async () => ({ state: 'unknown' as const, revision: 0 }),
    inspectForeground: async () => ({ processGroupId: 123, inputWaiting: true }),
    signalForeground: async () => 123,
    terminate: async () => { output.end() },
  }
}

class StubSubprocessRuntime extends SubprocessRuntime {
  async terminalEnvironment() { return { platform: 'posix' as const } }
  async resolveExecutable(command: string): Promise<string> { return command }
  spawn(_spec: SubprocessSpawnSpec): SubprocessHandle { throw new Error('unused') }
  async spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    return terminalHandle()
  }
}

function spec(owner: Agent, signal?: AbortSignal) {
  return {
    sessionId: brandString<TerminalSessionId>('pty-1'), owner, type: 'shell',
    ...signal !== undefined ? { signal } : {},
  }
}

function stubLocalSession(initialize: () => Promise<void> = () => Promise.resolve()): LocalPtySession {
  return {
    motd: '',
    initialize,
    startSend: () => { throw new Error('unused') },
    read: () => { throw new Error('unused') },
    signal: () => Promise.resolve({ delivered: true, targetPgid: 1 }),
    status: () => ({ kind: 'running' as const }),
    close: () => Promise.resolve(),
  } as unknown as LocalPtySession
}

function registerStubLocalBackend(ctx: Context, createSession: () => LocalPtySession) {
  return ctx.inject(['terminals', 'sandbox', 'sandboxPolicy', 'sessionProjections', 'subprocess'], (providerCtx) => {
    providerCtx.terminals.registerBackend(new BashTerminalBackend(
      providerCtx,
      { ...config(), backendType: 'stub' },
      async () => terminalHandle(),
      createSession,
    ))
  })
}

describe('BashTerminalBackend startup rollback', () => {
  it('rejects pre-aborted setup and empty sandbox argv', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'read-only', workspaceRoot: '/tmp' })
    const backend = new BashTerminalBackend(ctx, config(), async () => terminalHandle())
    const controller = new AbortController()
    const abortReason = new Error('spawn aborted')
    controller.abort(abortReason)
    await expect(backend.spawn(spec(await agent(ctx), controller.signal))).rejects.toBe(abortReason)
    await expect(backend.spawn(spec(await agent(ctx)))).rejects.toThrow('empty argv')
    await expect(backend.spawn(spec(await agent(ctx)))).rejects.toMatchObject({ name: 'SubprocessError', code: 'SUBPROCESS_INVALID_ARGV' })
  })

  it('closes failed startup and aggregates cleanup failure', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    const spawnTerminal = async (): Promise<SubprocessTerminalHandle> => terminalHandle()

    const closed = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const failed = { initialize: () => Promise.reject(new Error('startup failed')), close: closed } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(ctx, config(), spawnTerminal, () => failed)
    await expect(backend.spawn(spec(await agent(ctx)))).rejects.toThrow('startup failed')
    expect(closed).toHaveBeenCalledWith('PTY startup failed')

    const startupFailure = new Error('startup failed')
    const cleanupFailure = new Error('cleanup failed')
    const doublyFailed = {
      initialize: () => Promise.reject(startupFailure),
      close: () => Promise.reject(cleanupFailure),
    } as unknown as LocalPtySession
    const aggregate = new BashTerminalBackend(ctx, config(), spawnTerminal, () => doublyFailed)
    await expect(aggregate.spawn(spec(await agent(ctx)))).rejects.toEqual(expect.objectContaining({
      name: 'TerminalBackendCleanupError',
      code: 'CLEANUP_FAILED',
      spawnError: startupFailure,
      cleanupError: cleanupFailure,
      errors: [startupFailure, cleanupFailure],
      cause: expect.objectContaining({ errors: [startupFailure, cleanupFailure] }) as AggregateError,
    } satisfies Partial<TerminalBackendCleanupError>))
  })

  it('awaits terminal cleanup when session construction fails', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    const quiescent = Promise.withResolvers<undefined>()
    const terminal = {
      ...terminalHandle(),
      terminate: vi.fn(() => quiescent.promise),
    }
    const constructionStarted = Promise.withResolvers<undefined>()
    const failure = new Error('terminal emulator unavailable')
    const backend = new BashTerminalBackend(
      ctx,
      config(),
      async () => terminal,
      () => {
        constructionStarted.resolve(undefined)
        throw failure
      },
    )

    const spawning = backend.spawn(spec(await agent(ctx)))
    await constructionStarted.promise
    expect(terminal.terminate).toHaveBeenCalledOnce()
    let settled = false
    void spawning.then(
      () => { settled = true },
      () => { settled = true },
    )
    await Promise.resolve()
    expect(settled).toBe(false)
    quiescent.resolve(undefined)
    await expect(spawning).rejects.toBe(failure)
  })

  it('starts startup rollback when cancellation wins a stalled initialization', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    const initialization = Promise.withResolvers<undefined>()
    const initializationStarted = Promise.withResolvers<undefined>()
    const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const session = {
      initialize: () => {
        initializationStarted.resolve(undefined)
        return initialization.promise
      },
      close,
    } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(ctx, config(), async () => terminalHandle(), () => session)
    const controller = new AbortController()
    const reason = new Error('cancel stalled startup')

    const spawning = backend.spawn(spec(await agent(ctx), controller.signal))
    await initializationStarted.promise
    controller.abort(reason)

    await expect(spawning).rejects.toBe(reason)
    expect(close).toHaveBeenCalledWith('PTY startup failed')
    initialization.resolve(undefined)
  })

  it('does not allocate a terminal when confinement resolves after cancellation', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(RecordingSandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: '/workspace' })
    const entered = Promise.withResolvers<AbortSignal>()
    const response = Promise.withResolvers<ConfinedArgv>()
    vi.spyOn(ctx.sandbox, 'confine').mockImplementation((_argv, _policy, signal) => {
      entered.resolve(signal!)
      return response.promise
    })
    const spawnTerminal = vi.fn(async () => terminalHandle())
    const backend = new BashTerminalBackend(ctx, config(), spawnTerminal)
    const controller = new AbortController()
    const spawning = backend.spawn(spec(await agent(ctx), controller.signal))
    const signal = await entered.promise
    controller.abort(new Error('cancel confinement'))
    expect(signal.aborted).toBe(true)
    response.resolve({ argv: ['bash'], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] })
    await expect(spawning).rejects.toThrow('cancel confinement')
    expect(spawnTerminal).not.toHaveBeenCalled()
  })

  it('wraps confined argv, scrubs the environment, and returns initialized sessions', async () => {
    const ctx = new Context()
    // The Agent's Session records no directory, so the directory service's default bounds it.
    provideWorkingDirectoryFixture(ctx, resolve('/workspace'))
    await ctx.use(RecordingSandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: '/workspace' })
    const terminal = terminalHandle()
    let spawned: SubprocessTerminalSpawnSpec | undefined
    const spawnTerminal = async (spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> => {
      spawned = spec
      return terminal
    }
    const initialized = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const session = { initialize: initialized } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(
      ctx,
      { ...config(), shellArgs: ['-i'] },
      spawnTerminal,
      () => session,
    )
    const previous = process.env.PTY_TEST_SECRET
    process.env.PTY_TEST_SECRET = 'must-not-leak'
    try {
      expect(await backend.spawn({ ...spec(await agent(ctx)), cwd: '/work' })).toBe(session)
    } finally {
      if (previous === undefined) delete process.env.PTY_TEST_SECRET
      else process.env.PTY_TEST_SECRET = previous
    }

    expect(spawned).toMatchObject({
      argv: ['/sandbox', '--', '/bin/bash', '-i'],
      cols: 80,
      rows: 24,
      cwd: '/work',
      graceMs: 10,
      env: {
        TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', PS1: 'dsh> ', BASH_SILENCE_DEPRECATION_WARNING: '1',
        PROMPT_COMMAND: 'printf "\\033]133;D;%s\\007" "$?"; PS1=\'dsh> \'',
        DSH_SHELL: '1', DSH_SESSION_ID: 'agent', DSH_PTY_SESSION_ID: 'pty-1',
      },
    })
    expect(spawned?.env?.PTY_TEST_SECRET).toBeUndefined()
    expect(initialized).toHaveBeenCalledWith(undefined)
    expect((ctx.sandbox as RecordingSandbox).calls).toEqual([{
      argv: ['/bin/bash', '-i'],
      policy: { mode: 'workspace-write', sessionId: 'agent', workspaceRoot: resolve('/workspace') },
    }])
  })

  it('resolves session mode and root together before wrapping the shell', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(RecordingSandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'read-only', workspaceRoot: '/deployment-fallback' })
    const terminal = terminalHandle()
    let spawned: SubprocessTerminalSpawnSpec | undefined
    const spawnTerminal = async (spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> => {
      spawned = spec
      return terminal
    }
    const initialized = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    const session = { initialize: initialized } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(
      ctx,
      { ...config(), shellArgs: ['-i'] },
      spawnTerminal,
      () => session,
    )
    const owner = await agent(ctx, '/session-workspace')
    setSandboxMode(owner.session, 'workspace-write')
    expect(await backend.spawn(spec(owner))).toBe(session)

    expect(spawned).toMatchObject({
      argv: ['/sandbox', '--', '/bin/bash', '-i'],
      cwd: resolve('/session-workspace'),
    })
    expect((ctx.sandbox as RecordingSandbox).calls).toEqual([{
      argv: ['/bin/bash', '-i'],
      policy: { mode: 'workspace-write', sessionId: 'agent', workspaceRoot: resolve('/session-workspace') },
    }])
  })

  it('rejects a confined spawn without a sandbox provider', async () => {
    const confinedCtx = new Context()
    provideWorkingDirectoryFixture(confinedCtx)
    await confinedCtx.use(MemorySessionDataService)
    await confinedCtx.use(SessionProjectionRegistry)
    await confinedCtx.use(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: '/workspace' })
    const confined = new BashTerminalBackend(
      confinedCtx,
      config(),
      async () => { throw new Error('terminal spawn must not run') },
      () => stubLocalSession(),
    )
    await expect(confined.spawn(spec(await agent(confinedCtx)))).rejects.toThrow(
      'sandbox mode "workspace-write" requires a ctx.sandbox provider in the execution world',
    )
    await expect(confined.spawn(spec(await agent(confinedCtx)))).rejects.toEqual(expect.objectContaining({ name: 'TerminalError', code: 'NO_SANDBOX' }))
  })

  it('forwards terminal allocation cancellation directly', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })

    const publishedController = new AbortController()
    let publishedSignal: AbortSignal | undefined
    const published = new BashTerminalBackend(
      ctx,
      config(),
      async (spawnSpec) => {
        publishedSignal = spawnSpec.signal
        return terminalHandle()
      },
      () => stubLocalSession(),
    )
    await published.spawn(spec(await agent(ctx), publishedController.signal))
    expect(publishedSignal).toBe(publishedController.signal)
    publishedController.abort(new Error('originating turn ended'))
    expect(publishedSignal?.aborted).toBe(true)

    const pendingController = new AbortController()
    const seen = Promise.withResolvers<AbortSignal>()
    const pending = new BashTerminalBackend(
      ctx,
      config(),
      async spawnSpec => await new Promise<SubprocessTerminalHandle>((_resolve, reject) => {
        const setupSignal = spawnSpec.signal as AbortSignal
        seen.resolve(setupSignal)
        const onAbort = (): void => {
          reject(setupSignal.reason instanceof Error ? setupSignal.reason : new Error(String(setupSignal.reason)))
        }
        setupSignal.addEventListener('abort', onAbort, { once: true })
      }),
      () => stubLocalSession(),
    )
    const spawning = pending.spawn(spec(await agent(ctx), pendingController.signal))
    const pendingSignal = await seen.promise
    const reason = new Error('cancel pending allocation')
    pendingController.abort(reason)
    await expect(spawning).rejects.toBe(reason)
    expect(pendingSignal.aborted).toBe(true)
  })

  it('composes the default local session around a spawned terminal', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
    const output = new PassThrough()
    const outcome = Promise.withResolvers<{ exitCode: number | null; signal: NodeJS.Signals | null }>()
    const terminal: SubprocessTerminalHandle = {
      pid: 123,
      output,
      done: outcome.promise,
      write: async () => {},
      resize: async () => {},
      inspectActivity: async () => ({ state: 'unknown' as const, revision: 0 }),
      inspectForeground: async () => ({ processGroupId: 123, inputWaiting: true }),
      signalForeground: async () => 123,
      async terminate() {
        output.end()
        outcome.resolve({ exitCode: null, signal: 'SIGTERM' })
      },
    }
    queueMicrotask(() => { output.write(Buffer.from('\x1b]133;D;0\x07dsh> ')) })
    const backend = new BashTerminalBackend(
      ctx,
      config(),
      async () => terminal,
    )
    const session = await backend.spawn(spec(await agent(ctx)))
    expect(session.motd).toBe('dsh> ')
    await session.close('test complete')
  })

  it('bootstraps a pwsh dialect through the prompt function and scrubs bash-only env', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
    let spawned: SubprocessTerminalSpawnSpec | undefined
    let sent: TerminalSendRequest | undefined
    const session = {
      motd: '',
      startSend: (request: TerminalSendRequest) => {
        sent = request
        return {
          done: Promise.resolve({
            viewport: 'setup-echo dsh> ', waitReason: 'stdin_read' as const,
            sessionStatus: { kind: 'running' as const }, truncated: false,
          }),
          readOutput: () => ({ delta: '', truncated: false }),
          cancel: () => false,
        }
      },
      read: () => ({ text: '', totalLines: 0, lineBegin: 0, lineEnd: 0, truncated: false }),
    } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(
      ctx,
      { ...config(), shellDialect: 'pwsh', shellPath: 'pwsh' },
      async (spec) => { spawned = spec; return terminalHandle() },
      () => session,
    )
    expect(await backend.spawn(spec(await agent(ctx)))).toBe(session)
    expect(sent).toMatchObject({ text: ENCODING_PREAMBLE + PWSH_PROMPT_SETUP, submit: true })
    expect(session.motd).toBe('setup-echo dsh> ')
    expect(spawned?.env).toMatchObject({
      TERM: 'dumb', NO_COLOR: '1', DSH_SHELL: '1', DSH_SESSION_ID: 'agent', DSH_PTY_SESSION_ID: 'pty-1',
    })
    expect(spawned?.env?.PS1).toBeUndefined()
    expect(spawned?.env?.PROMPT_COMMAND).toBeUndefined()
  })

  it('keeps waiting for stdin_read when the first settled output only echoes the prompt literal', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
    const sends: TerminalSendRequest[] = []
    const session = {
      motd: '',
      startSend: (request: TerminalSendRequest) => {
        sends.push(request)
        const second = sends.length > 1
        return {
          done: Promise.resolve({
            viewport: second ? 'dsh> ' : "function prompt { 'dsh> ' }\n",
            waitReason: second ? 'stdin_read' as const : 'inferred_idle' as const,
            sessionStatus: { kind: 'running' as const }, truncated: false,
          }),
          readOutput: () => ({ delta: '', truncated: false }),
          cancel: () => false,
        }
      },
      read: () => ({ text: '', totalLines: 0, lineBegin: 0, lineEnd: 0, truncated: false }),
    } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(
      ctx,
      { ...config(), shellDialect: 'pwsh', shellPath: 'pwsh' },
      async () => terminalHandle(),
      () => session,
    )
    await backend.spawn(spec(await agent(ctx)))
    expect(sends).toHaveLength(2)
    expect(sends[1]).toMatchObject({ text: '', submit: false })
    expect(session.motd).toBe('dsh> ')
  })

  it('rejects a pwsh bootstrap whose shell exits or times out', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
    const sessionFor = (waitReason: TerminalWaitReason): LocalPtySession => ({
      startSend: () => ({
        done: Promise.resolve({
          viewport: 'no-prompt', waitReason,
          sessionStatus: { kind: 'running' as const }, truncated: false,
        }),
        readOutput: () => ({ delta: '', truncated: false }),
        cancel: () => false,
      }),
      read: () => ({ text: '', totalLines: 0, lineBegin: 0, lineEnd: 0, truncated: false }),
      close: () => Promise.resolve(),
    }) as unknown as LocalPtySession
    const exited = new BashTerminalBackend(ctx, { ...config(), shellDialect: 'pwsh' }, async () => terminalHandle(), () => sessionFor('session_exit'))
    await expect(exited.spawn(spec(await agent(ctx)))).rejects.toThrow('PTY shell exited during startup')
    await expect(exited.spawn(spec(await agent(ctx)))).rejects.toEqual(expect.objectContaining({ name: 'TerminalError', code: 'STARTUP_EXITED' }))
    const timedOut = new BashTerminalBackend(ctx, { ...config(), shellDialect: 'pwsh' }, async () => terminalHandle(), () => sessionFor('timeout'))
    await expect(timedOut.spawn(spec(await agent(ctx)))).rejects.toThrow('did not reach readiness before startup timeout')
    await expect(timedOut.spawn(spec(await agent(ctx)))).rejects.toEqual(expect.objectContaining({ name: 'TerminalError', code: 'STARTUP_TIMEOUT' }))
  })

  it('bounds all pwsh startup retries with one deadline', async () => {
    vi.useFakeTimers()
    try {
      const ctx = new Context()
      provideWorkingDirectoryFixture(ctx)
      await ctx.use(EmptySandbox)
      await ctx.use(MemorySessionDataService)
      await ctx.use(SessionProjectionRegistry)
      await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
      const pending = Promise.withResolvers<{
        viewport: string
        waitReason: 'inferred_idle'
        sessionStatus: { kind: 'running' }
        truncated: boolean
      }>()
      let sends = 0
      let cancellations = 0
      let closes = 0
      const session = {
        motd: '',
        startSend: () => {
          sends += 1
          return {
            done: sends === 1
              ? Promise.resolve({
                viewport: 'setup echo', waitReason: 'inferred_idle' as const,
                sessionStatus: { kind: 'running' as const }, truncated: false,
              })
              : pending.promise,
            readOutput: () => ({ delta: '', truncated: false }),
            cancel: () => { cancellations += 1; return true },
          }
        },
        read: () => ({ text: '', totalLines: 0, lineBegin: 0, lineEnd: 0, truncated: false }),
        close: () => { closes += 1; return Promise.resolve() },
      } as unknown as LocalPtySession
      const backend = new BashTerminalBackend(
        ctx,
        { ...config(), shellDialect: 'pwsh', shellPath: 'pwsh' },
        async () => terminalHandle(),
        () => session,
      )

      const spawning = backend.spawn(spec(await agent(ctx)))
      await vi.advanceTimersByTimeAsync(0)
      expect(sends).toBe(2)
      const rejected = expect(spawning).rejects.toThrow('did not reach readiness before startup timeout')
      await vi.advanceTimersByTimeAsync(100)

      await rejected
      expect(cancellations).toBe(1)
      expect(closes).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards the spawn signal into the pwsh bootstrap sends', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(EmptySandbox)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/workspace' })
    const sends: TerminalSendRequest[] = []
    const session = {
      motd: '',
      startSend: (request: TerminalSendRequest) => {
        sends.push(request)
        return {
          done: Promise.resolve({
            viewport: 'dsh> ', waitReason: 'stdin_read' as const,
            sessionStatus: { kind: 'running' as const }, truncated: false,
          }),
          readOutput: () => ({ delta: '', truncated: false }),
          cancel: () => false,
        }
      },
      read: () => ({ text: '', totalLines: 0, lineBegin: 0, lineEnd: 0, truncated: false }),
    } as unknown as LocalPtySession
    const backend = new BashTerminalBackend(
      ctx,
      { ...config(), shellDialect: 'pwsh', shellPath: 'pwsh' },
      async () => terminalHandle(),
      () => session,
    )
    const signal = new AbortController().signal
    const spawned = await backend.spawn({ ...spec(await agent(ctx)), signal })
    expect(spawned.motd).toBe('dsh> ')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.signal).toBe(signal)
  })
})

describe('terminal-bash plugin shape', () => {
  it('keeps name, inject, and Config through Loader unwrapExports', () => {
    expect('default' in ptyLocal).toBe(false)
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(ptyLocal) as Record<string, unknown>
    expect(unwrapped.name).toBe('terminal-bash')
    expect(unwrapped.inject).toEqual(['terminals', 'sandboxPolicy', 'subprocess', 'workingDirectory'])
    expect(unwrapped.Config).toBeDefined()
  })

  it('validates config and registers the configured backend', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    await ctx.use(TerminalSessionService)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    await ctx.use(StubSubprocessRuntime)
    const fiber = ctx.use(ptyLocal, config())
    await fiber
    expect(ctx.terminals.listBackends()).toEqual(['shell'])
    await fiber.dispose()
    expect(ctx.terminals.listBackends()).toEqual([])
  })

  it('ignores unrelated session events and mode changes without a live owner', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    await ctx.use(TerminalSessionService)
    await ctx.use(EmptySandbox)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    await ctx.use(StubSubprocessRuntime)
    await ctx.use(ptyLocal, config())

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('unowned-mode') })
    expect(() => {
      session.append('turn/start', { turn: 1 })
    }).not.toThrow()
    expect(() => { setSandboxMode(session, 'read-only') }).not.toThrow()
  })

  it('fences the owner through the agent scope that carries its session', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    await ctx.use(TerminalSessionService)
    await ctx.use(RecordingSandbox)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    await ctx.use(StubSubprocessRuntime)
    await ctx.use(ptyLocal, config())

    // AgentLoop enters the Session through the Agent's scoped context.
    let scoped!: Context
    await ctx.use(Object.assign(
      (inner: Context) => { scoped = createScope(inner, {}).ctx },
      { inject: ['sessions', 'sessionData'] },
    ))
    const session = await createLiveSession(scoped, { id: brandString<SessionId>('scoped-mode-owner') })
    const owner: Agent = {
      id: session.id, options: {}, session, model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle',
      ctx: scoped,
      send: () => {},
      followup: () => {}, steer: () => {}, inject: () => {}, wake: () => {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    await registerTestAgent(ctx, owner)
    await registerStubLocalBackend(ctx, () => stubLocalSession())
    const created = await ctx.terminals.spawn(owner, { type: 'stub' })

    expect(() => { setSandboxMode(session, 'read-only') }).toThrow(expect.objectContaining({
      message: expect.stringContaining('open or being created'),
    }))
    await ctx.terminals.kill(owner, created.sessionId)
    expect(() => { setSandboxMode(session, 'read-only') }).not.toThrow()
  })

  it('keeps the owner-lifetime sandbox fence after the local provider unloads', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    await ctx.use(TerminalSessionService)
    await ctx.use(RecordingSandbox)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    await ctx.use(StubSubprocessRuntime)

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('mode-owner') })
    const ownerFiber = ctx.use(() => {})
    await ownerFiber
    const owner: Agent = {
      id: session.id, options: {}, session, model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle',
      ctx: ownerFiber.ctx,
      send: () => {},
      followup: () => {}, steer: () => {}, inject: () => {}, wake: () => {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    await registerTestAgent(ctx, owner)
    const providerFiber = registerStubLocalBackend(ctx, () => stubLocalSession())
    await providerFiber
    const created = await ctx.terminals.spawn(owner, { type: 'stub' })

    const unrelated = await createLiveSession(ctx, { id: brandString<SessionId>('unrelated-mode') })
    expect(() => { setSandboxMode(unrelated, 'read-only') }).not.toThrow()
    expect(() => {
      session.append('turn/start', { turn: 1 })
    }).not.toThrow()

    expect(() => { setSandboxMode(session, 'danger-full-access') }).not.toThrow()
    await providerFiber.dispose()
    expect(ctx.terminals.listBackends()).toEqual([])
    expect(() => { setSandboxMode(session, 'read-only') }).toThrow(expect.objectContaining({
      message: expect.stringContaining('cannot change sandbox mode from "danger-full-access" to "read-only" while persistent terminal sessions are open or being created; wait for creation to settle and close them first'),
    }))
    expect(session.snapshotEvents().filter(event => event.type === 'sandbox/mode')).toHaveLength(1)

    const replacementFiber = registerStubLocalBackend(ctx, () => stubLocalSession())
    await replacementFiber
    const second = await ctx.terminals.spawn(owner, { type: 'stub' })
    await replacementFiber.dispose()
    expect(() => { setSandboxMode(session, 'read-only') }).toThrow(expect.objectContaining({
      message: expect.stringContaining('open or being created'),
    }))

    await ctx.terminals.kill(owner, created.sessionId)
    await ctx.terminals.kill(owner, second.sessionId)
    expect(() => { setSandboxMode(session, 'read-only') }).not.toThrow()
    expect(session.snapshotEvents().filter(event => event.type === 'sandbox/mode')).toHaveLength(2)
  })

  it('also fences sandbox-mode changes across unpublished PTY creation', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.use(SessionStore)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(AgentRegistry)
    await ctx.use(TerminalSessionService)
    await ctx.use(RecordingSandbox)
    await ctx.use(SandboxPolicyService, { mode: 'danger-full-access', workspaceRoot: '/tmp' })
    await ctx.use(StubSubprocessRuntime)

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('pending-mode-owner') })
    const ownerFiber = ctx.use(() => {})
    await ownerFiber
    const owner: Agent = {
      id: session.id, options: {}, session, model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle',
      ctx: ownerFiber.ctx,
      send: () => {},
      followup: () => {}, steer: () => {}, inject: () => {}, wake: () => {}, cancel() {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    await registerTestAgent(ctx, owner)
    const gate = Promise.withResolvers<undefined>()
    await registerStubLocalBackend(ctx, () => stubLocalSession(() => gate.promise))
    const spawning = ctx.terminals.spawn(owner, { type: 'stub' })

    expect(ctx.terminals.hasOwnerActivity(owner)).toBe(true)
    expect(() => { setSandboxMode(session, 'read-only') }).toThrow(expect.objectContaining({
      message: expect.stringContaining('open or being created'),
    }))
    gate.resolve(undefined)
    const created = await spawning
    await ctx.terminals.kill(owner, created.sessionId)
    expect(ctx.terminals.hasOwnerActivity(owner)).toBe(false)
  })
})
