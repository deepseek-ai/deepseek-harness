/** Session identity, allocation races, human execution permissions and real PTY behavior. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { SubprocessExecutableNotFoundError, type SubprocessRuntime, type SubprocessSpawnSpec, type SubprocessTerminalEnvironment, type SubprocessTerminalHandle } from '@deepseek-ai/dsh-subprocess'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalController, type Config } from '../src/index.ts'
import { inputChannel } from './input.ts'
import type { RemoteInvocation, PeerId } from '@deepseek-ai/dsh-typert-protocol'
import { resolveShell } from '../src/shells.ts'
import type { TerminalInput, WebTerminalId } from '../src/types.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })
const config: Config = { shellCandidates: ['zsh', 'bash', 'sh'], shell: { path: '/bin/bash', name: 'bash', args: ['--noprofile', '--norc', '-i'] }, maxTerminals: 2, maxAgentTerminals: 1, maxCols: 200, maxRows: 100, scrollback: 100, maxBufferedBytes: 100_000, maxInputBytes: 1000, disposeGraceMs: 100, unattendedTimeoutMs: 7_200_000, activityPollIntervalMs: 30_000, cleanupRetryMs: 60_000 }
const id = 'test-terminal' as WebTerminalId
const request = { id, cols: 80, rows: 24 }
const signal = (): AbortSignal => new AbortController().signal

function owner(ctx: Context, id = 'session', cwd?: string): Agent {
  return { id: id as SessionId, ctx, session: { id: id as SessionId, header: { cwd } } } as unknown as Agent
}

function fakeHandle() {
  const output = new PassThrough()
  const done = Promise.withResolvers<{ exitCode: number; signal: null }>()
  const handle = {
    pid: 123, output, done: done.promise, write: vi.fn(async () => {}), resize: vi.fn(async () => {}),
    inspectActivity: vi.fn<SubprocessTerminalHandle['inspectActivity']>(async () => ({ state: 'unknown', revision: 0 })),
    inspectForeground: async () => undefined, signalForeground: async () => 123,
    terminate: vi.fn(async () => { output.end(); done.resolve({ exitCode: 0, signal: null }) }) }
  const checked: SubprocessTerminalHandle = handle
  return { handle, checked }
}

function fixture(overrides: Partial<Config> = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const effects = vi.spyOn(ctx.fiber, 'effect')
  const sandboxPolicy = { defaultMode: 'danger-full-access', workspaceRoot: '/workspace', resolve: vi.fn((): SandboxExecutionPolicy => ({ mode: 'danger-full-access', workspaceRoot: '/workspace' })) }
  const workingDirectory = {
    get: vi.fn<(session: Agent['session']) => string>(session => session.header.cwd ?? '/workspace'),
    ensure: vi.fn<(agent: Agent, signal?: AbortSignal) => Promise<string>>(async agent => agent.session.header.cwd ?? '/workspace'),
  }
  ctx.provide('sandboxPolicy', sandboxPolicy as never)
  ctx.provide('workingDirectory', workingDirectory as never)
  const { handle, checked } = fakeHandle()
  const subprocess = {
    terminalEnvironment: vi.fn(async (): Promise<SubprocessTerminalEnvironment> => ({ platform: 'posix', defaultShell: '/bin/bash' })),
    resolveExecutable: vi.fn(async (path: string) => path), spawnTerminal: vi.fn(async () => checked),
    spawn: vi.fn((_spec: SubprocessSpawnSpec) => ({
      done: Promise.resolve<{ exitCode: number | null; signal: NodeJS.Signals | null }>({ exitCode: 0, signal: null }),
    })),
  }
  ctx.provide('subprocess', subprocess as never)
  const controller = new TerminalController(ctx, { ...config, ...overrides })
  const disposeEffect = (label: string): Promise<void> => {
    const index = effects.mock.calls.findIndex(call => call[1] === label)
    const result = effects.mock.results[index]
    if (result?.type !== 'return' || typeof result.value !== 'function') throw new Error(`Missing effect: ${label}`)
    return result.value()
  }
  return { ctx, agent: owner(ctx), controller, subprocess, handle, sandboxPolicy, workingDirectory, disposeEffect }
}

describe('TerminalController', () => {
  it('resolves execution services from an Agent plugin context without consumer injections', async () => {
    const { ctx, controller } = fixture()
    let agent: Agent | undefined
    await ctx.use((child) => { agent = owner(child) })
    if (agent === undefined) throw new Error('Agent plugin did not load')
    expect(controller.environment(agent, signal())).toMatchObject({ cwd: '/workspace' })
    await controller.create(agent, request, signal())
    await controller.close(agent, id)
  })

  it('creates the environment default shell and keeps an existing identity when that default changes', async () => {
    const { controller, agent, subprocess } = fixture({ shell: undefined })
    subprocess.terminalEnvironment.mockResolvedValue({ platform: 'posix', defaultShell: '/usr/local/bin/zsh' })
    expect(controller.environment(agent, signal())).toEqual({ cwd: '/workspace', maxCols: 200, maxRows: 100, maxInputBytes: 1000, maxBufferedBytes: 100_000, scrollback: 100 })
    expect(subprocess.terminalEnvironment).not.toHaveBeenCalled()
    const created = await controller.create(agent, request, signal())
    expect(created.shell.path).toBe('/usr/local/bin/zsh')
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ argv: ['/usr/local/bin/zsh', '-i'] }))
    subprocess.terminalEnvironment.mockResolvedValue({ platform: 'posix', defaultShell: '/bin/sh' })
    expect(await controller.create(agent, request, signal())).toBe(created)
    expect(subprocess.terminalEnvironment).toHaveBeenCalledOnce()
    expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
  })

  it('restores a running terminal after its default executable becomes unavailable', async () => {
    const { controller, agent, subprocess } = fixture({ shell: undefined })
    await controller.create(agent, request, signal())
    subprocess.resolveExecutable.mockRejectedValue(new SubprocessExecutableNotFoundError('default shell was removed'))
    expect(controller.environment(agent, signal())).toMatchObject({ cwd: '/workspace', maxInputBytes: 1000 })
    expect(controller.list(agent.id)).toMatchObject([{ id, state: 'running' }])
    const stream = attachController(agent, id, signal())[Symbol.asyncIterator]()
    try {
      expect(await stream.next()).toMatchObject({ done: false, value: { type: 'snapshot', info: { id, state: 'running' } } })
      expect(subprocess.resolveExecutable).toHaveBeenCalledOnce()
      await expect(controller.create(agent, { ...request, id: 'new-terminal' as WebTerminalId }, signal())).rejects.toThrow('default shell was removed')
      expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
    } finally { await stream.return?.() }
  })

  it('honors cancellation before reading environment limits', () => {
    const { controller, agent, subprocess, sandboxPolicy } = fixture()
    const abort = new AbortController()
    abort.abort(new Error('request cancelled'))
    expect(() => controller.environment(agent, abort.signal)).toThrow('request cancelled')
    expect(subprocess.terminalEnvironment).not.toHaveBeenCalled()
    expect(sandboxPolicy.resolve).not.toHaveBeenCalled()
  })

  it('uses the current directory for new user terminals while retaining earlier directories and permissions', async () => {
    const { ctx, controller, agent, subprocess, sandboxPolicy, workingDirectory } = fixture()
    const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/workspace', sessionId: agent.id }
    sandboxPolicy.resolve.mockReturnValue(policy)
    const confine = vi.fn(async (argv: readonly string[], _policy: SandboxExecutionPolicy) => ({ argv: [...argv] }))
    ctx.provide('sandbox', { confine } as never)
    const first = await controller.create(agent, request, signal())
    workingDirectory.get.mockReturnValue('/workspace/selected')
    workingDirectory.ensure.mockResolvedValue('/workspace/selected')

    expect(controller.environment(agent, signal()).cwd).toBe('/workspace/selected')
    expect(workingDirectory.ensure).toHaveBeenCalledOnce()
    expect(await controller.create(agent, request, signal())).toBe(first)
    expect(first.cwd).toBe('/workspace')
    const second = await controller.create(agent, { ...request, id: 'second' as WebTerminalId }, signal())

    expect(second.cwd).toBe('/workspace/selected')
    expect(subprocess.spawnTerminal).toHaveBeenNthCalledWith(1, expect.objectContaining({ cwd: '/workspace' }))
    expect(subprocess.spawnTerminal).toHaveBeenNthCalledWith(2, expect.objectContaining({ cwd: '/workspace/selected' }))
    expect(confine).not.toHaveBeenCalled()
    expect(sandboxPolicy.resolve).not.toHaveBeenCalled()
    expect(controller.list(agent.id).map(terminal => terminal.cwd)).toEqual(['/workspace', '/workspace/selected'])
  })

  it('captures the validated directory before a delayed shell lookup', async () => {
    const { controller, agent, subprocess, workingDirectory } = fixture()
    workingDirectory.ensure.mockResolvedValue('/workspace/starting')
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    subprocess.resolveExecutable.mockImplementationOnce(async (path) => {
      entered.resolve(undefined)
      await release.promise
      return path
    })
    const creating = controller.create(agent, request, signal())
    try {
      await entered.promise
      workingDirectory.get.mockReturnValue('/workspace/later')
      workingDirectory.ensure.mockResolvedValue('/workspace/later')
      release.resolve(undefined)
      expect((await creating).cwd).toBe('/workspace/starting')
      expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/workspace/starting' }))
      expect(workingDirectory.ensure).toHaveBeenCalledOnce()
    } finally {
      release.resolve(undefined)
      await creating
    }
  })

  it('uses recovered directory values for new creation and leaves environment reads unvalidated', async () => {
    const { controller, agent, subprocess, workingDirectory } = fixture()
    workingDirectory.get.mockReturnValue('/missing')
    workingDirectory.ensure.mockResolvedValue('/workspace/recovered')
    expect(controller.environment(agent, signal()).cwd).toBe('/missing')
    expect(workingDirectory.ensure).not.toHaveBeenCalled()

    const created = await controller.create(agent, request, signal())

    expect(created.cwd).toBe('/workspace/recovered')
    expect(workingDirectory.ensure).toHaveBeenCalledWith(agent, expect.any(AbortSignal))
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/workspace/recovered' }))
    workingDirectory.ensure.mockRejectedValue(new Error('original directory is unavailable'))
    expect(controller.environment(agent, signal()).cwd).toBe('/missing')
    expect(await controller.create(agent, request, signal())).toBe(created)
    await expect(controller.create(agent, { ...request, id: 'unavailable' as WebTerminalId }, signal()))
      .rejects.toThrow('original directory is unavailable')
    expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
  })

  it('deduplicates concurrent creates, scopes access by Session, and preserves terminals when a stream aborts', async () => {
    const { controller, agent, ctx, subprocess, handle } = fixture()
    const [first, second] = await Promise.all([controller.create(agent, request, signal()), controller.create(agent, request, signal())])
    expect(first.id).toBe(second.id)
    expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ terminalType: 'xterm-256color', cwd: '/workspace' }))
    expect(controller.list('other' as SessionId)).toEqual([])
    expect(() => attachController(owner(ctx, 'other'), id, signal())).toThrow('no longer exists')
    const abort = new AbortController()
    const stream = attachController(agent, id, abort.signal)[Symbol.asyncIterator]()
    const firstFrame = await stream.next()
    if (firstFrame.done === true) throw new Error('Terminal stream ended before its snapshot')
    expect(firstFrame.value.type).toBe('snapshot')
    abort.abort()
    await stream.return?.()
    expect(handle.terminate).not.toHaveBeenCalled()
    await controller.close(agent, id)
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(agent.id)).toEqual([])
    await controller.close(agent, id)
  })

  it('waits for pending allocation when explicitly closing and rolls back cancellation before publication', async () => {
    const { controller, agent, subprocess, handle } = fixture()
    const allocation = Promise.withResolvers<SubprocessTerminalHandle>()
    subprocess.spawnTerminal.mockImplementationOnce(() => allocation.promise)
    const creating = controller.create(agent, request, signal())
    const rejected = expect(creating).rejects.toThrow('closed in this Session')
    const closing = controller.close(agent, id)
    allocation.resolve(handle)
    await rejected
    await closing
    expect(controller.list(agent.id)).toEqual([])
    expect(handle.terminate).toHaveBeenCalledOnce()
  })

  it('rejects a delayed create after close even when that identity has never been allocated', async () => {
    const { controller, agent, subprocess } = fixture()
    await controller.close(agent, id)
    await controller.close(agent, id)
    await expect(controller.create(agent, request, signal())).rejects.toThrow('closed in this Session')
    expect(subprocess.spawnTerminal).not.toHaveBeenCalled()
    const nextId = 'next-terminal' as WebTerminalId
    await expect(controller.create(agent, { ...request, id: nextId }, signal())).resolves.toMatchObject({ id: nextId })
    expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
  })

  it('rejects original, duplicate and later creates when close arrives during allocation', async () => {
    const { controller, agent, subprocess, handle } = fixture()
    const allocation = Promise.withResolvers<SubprocessTerminalHandle>()
    const spawning = Promise.withResolvers<undefined>()
    subprocess.spawnTerminal.mockImplementationOnce(() => { spawning.resolve(undefined); return allocation.promise })
    const creating = controller.create(agent, request, signal())
    const duplicate = controller.create(agent, request, signal())
    const rejected = expect(creating).rejects.toThrow('closed in this Session')
    const duplicateRejected = expect(duplicate).rejects.toThrow('closed in this Session')
    try {
      await spawning.promise
      const closing = controller.close(agent, id)
      await expect(controller.create(agent, request, signal())).rejects.toThrow('closed in this Session')
      allocation.resolve(handle)
      await Promise.all([rejected, duplicateRejected, closing])
      await expect(controller.create(agent, request, signal())).rejects.toThrow('closed in this Session')
      expect(handle.terminate).toHaveBeenCalledOnce()
      expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
      expect(controller.list(agent.id)).toEqual([])
    } finally { allocation.resolve(handle) }
  })

  it('retains failed allocation cleanup for a later explicit close', async () => {
    const { controller, agent, subprocess, handle } = fixture()
    const abort = new AbortController()
    subprocess.spawnTerminal.mockImplementationOnce(async () => { abort.abort(new Error('request disconnected')); return handle })
    vi.mocked(handle.terminate).mockRejectedValueOnce(new Error('cleanup failed'))
    await expect(controller.create(agent, request, abort.signal)).rejects.toThrow('cleanup failed')
    expect(controller.list(agent.id)).toMatchObject([{ id, state: 'failed' }])
    await controller.close(agent, id)
    expect(handle.terminate).toHaveBeenCalledTimes(2)
    expect(controller.list(agent.id)).toEqual([])
  })

  it('retains a terminal when process cleanup fails so closing can be retried', async () => {
    const { controller, agent, handle } = fixture()
    await controller.create(agent, request, signal())
    vi.mocked(handle.terminate).mockRejectedValueOnce(new Error('process still alive'))
    await expect(controller.close(agent, id)).rejects.toThrow('still alive')
    expect(controller.list(agent.id)).toHaveLength(1)
    await expect(controller.create(agent, request, signal())).rejects.toThrow('closed in this Session')
    await controller.close(agent, id)
    expect(controller.list(agent.id)).toHaveLength(0)
  })

  it('rejects invalid dimensions and unavailable shells before allocating a process', async () => {
    const { controller, agent, subprocess } = fixture()
    await expect(controller.create(agent, { ...request, cols: 1 }, signal())).rejects.toThrow('dimensions')
    subprocess.resolveExecutable.mockRejectedValueOnce(new SubprocessExecutableNotFoundError('shell unavailable'))
    await expect(controller.create(agent, request, signal())).rejects.toThrow('unavailable')
    expect(subprocess.spawnTerminal).not.toHaveBeenCalled()

  })

  it('keeps the committed identity on repeated creation and counts pending reservations toward the Session limit', async () => {
    const { controller, agent, subprocess, handle } = fixture({ maxTerminals: 1 })
    const allocation = Promise.withResolvers<SubprocessTerminalHandle>()
    const spawning = Promise.withResolvers<undefined>()
    subprocess.spawnTerminal.mockImplementationOnce(() => { spawning.resolve(undefined); return allocation.promise })
    const creating = controller.create(agent, request, signal())
    try {
      await spawning.promise
      await expect(controller.create(agent, { ...request, id: 'another' as WebTerminalId }, signal())).rejects.toMatchObject({ code: 'terminal/limit-reached', details: { limit: 1 } })
    } finally { allocation.resolve(handle) }
    const first = await creating
    expect(await controller.create(agent, request, signal())).toBe(first)
    expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
  })

  it('keeps failed allocations reserved until their cleanup succeeds', async () => {
    const { controller, agent, subprocess, handle } = fixture({ maxTerminals: 1 })
    const abort = new AbortController()
    subprocess.spawnTerminal.mockImplementationOnce(async () => { abort.abort('lost request'); return handle })
    handle.terminate.mockRejectedValueOnce(new Error('still alive'))
    await expect(controller.create(agent, request, abort.signal)).rejects.toThrow('cleanup failed')
    expect(controller.list(agent.id)).toMatchObject([{ id, state: 'failed', error: 'lost request' }])
    await expect(controller.create(agent, request, signal())).rejects.toThrow('closed in this Session')
    await expect(controller.create(agent, { ...request, id: 'another' as WebTerminalId }, signal())).rejects.toMatchObject({ code: 'terminal/limit-reached', details: { limit: 1 } })
    await controller.close(agent, id)
    expect(controller.list(agent.id)).toEqual([])
  })

  it('lets close reclaim an allocation whose request failed while close was waiting', async () => {
    const { controller, agent, subprocess, handle } = fixture()
    const allocation = Promise.withResolvers<SubprocessTerminalHandle>()
    const abort = new AbortController()
    subprocess.spawnTerminal.mockImplementationOnce(() => allocation.promise)
    const creating = controller.create(agent, request, abort.signal)
    const rejected = expect(creating).rejects.toThrow('cancelled')
    const closing = controller.close(agent, id)
    abort.abort(new Error('cancelled'))
    allocation.resolve(handle)
    await rejected
    await closing
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(agent.id)).toEqual([])
  })

  it('routes ordered input and resize through the current Remote attachment', async () => {
    const { controller, agent, handle } = fixture({ maxInputBytes: 6 })
    await controller.create(agent, request, signal())
    const input = inputChannel<TerminalInput>()
    const stream = attachController(agent, id, signal(), input.source)[Symbol.asyncIterator]()
    await stream.next()
    try {
      input.push({ type: 'write', sequence: 1, data: '终端' })
      expect((await stream.next()).value).toMatchObject({ type: 'ack', sequence: 1 })
      expect(handle.write).toHaveBeenCalledWith('终端')
      input.push({ type: 'resize', sequence: 2, cols: 200, rows: 100 })
      expect((await stream.next()).value).toMatchObject({ type: 'state', info: { cols: 200, rows: 100 } })
      expect((await stream.next()).value).toMatchObject({ type: 'ack', sequence: 2 })
      expect(handle.resize).toHaveBeenCalledWith(200, 100)
      controller.rename(agent, id, '  server logs  ')
      expect(controller.list(agent.id)).toMatchObject([{ title: 'server logs', cols: 200, rows: 100 }])
      input.push({ type: 'write', sequence: 3, data: '终端!' })
      await stream.next()
      await expect(stream.next()).rejects.toThrow('input exceeds')
    } finally { await stream.return?.() }
  })

  it.each([{ cols: 1.5, rows: 24 }, { cols: 201, rows: 24 }, { cols: 80, rows: 1.5 }, { cols: 80, rows: 0 }, { cols: 80, rows: 101 }])('rejects dimensions $cols × $rows before allocation', async (dimensions) => {
    const { controller, agent, subprocess, handle } = fixture()
    await expect(controller.create(agent, { ...request, ...dimensions }, signal())).rejects.toThrow('dimensions')

    expect(subprocess.spawnTerminal).not.toHaveBeenCalled()
    expect(handle.resize).not.toHaveBeenCalled()
  })

  it('rejects invalid wire identities and names without changing retained terminals', async () => {
    const { controller, agent } = fixture()
    await expect(controller.create(agent, { ...request, id: '../terminal' as WebTerminalId }, signal())).rejects.toThrow('Invalid terminal identity')
    expect(() => controller.attach(agent, id, signal())).toThrow('Remote invocation')
    expect(() => { controller.rename(agent, id, '  ') }).toThrow('1–120')
    expect(() => { controller.rename(agent, id, 'x'.repeat(121)) }).toThrow('1–120')
    await controller.close(agent, id)
    expect(controller.list(agent.id)).toEqual([])
  })

  it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)('starts a user shell without confinement under %s Agent permissions', async (mode) => {
    const { controller, agent, ctx, sandboxPolicy, subprocess } = fixture()
    sandboxPolicy.resolve.mockReturnValue({ mode, workspaceRoot: '/workspace', sessionId: agent.id })
    const confine = vi.fn((argv: readonly string[]) => ({ argv: ['sandbox-runner', ...argv] }))
    ctx.provide('sandbox', { confine } as never)
    await controller.create(agent, request, signal())
    expect(confine).not.toHaveBeenCalled()
    expect(sandboxPolicy.resolve).not.toHaveBeenCalled()
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ argv: ['/bin/bash', '--noprofile', '--norc', '-i'], env: { DSH_SESSION_ID: agent.id }, graceMs: 100 }))
  })

  it('uses the Session working directory without requiring a sandbox provider', async () => {
    const { controller, ctx, subprocess } = fixture()
    const agent = owner(ctx, 'workspace-session', '/another-workspace')
    expect(controller.environment(agent, signal())).toMatchObject({ cwd: '/another-workspace' })
    await controller.create(agent, request, signal())
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/another-workspace' }))
  })

  it.each(['subprocess', 'sandboxPolicy', 'workingDirectory'] as const)('fails clearly when the Session lacks %s', (missing) => {
    const { controller, subprocess, sandboxPolicy, workingDirectory } = fixture()
    const isolated = new Context()
    roots.push(isolated)
    if (missing !== 'subprocess') isolated.provide('subprocess', subprocess as never)
    if (missing !== 'sandboxPolicy') isolated.provide('sandboxPolicy', sandboxPolicy as never)
    if (missing !== 'workingDirectory') isolated.provide('workingDirectory', workingDirectory as never)
    expect(() => controller.environment(owner(isolated), signal())).toThrow(missing === 'workingDirectory'
      ? 'requires a working-directory provider' : 'requires subprocess and sandbox policy providers')
  })

  it('allows Agent sandbox-mode changes while retaining the same user terminal', async () => {
    const { controller, agent, ctx, subprocess, handle } = fixture()
    const mode = (mode: SandboxMode): void => { ctx.emit('session/event', agent.session, { type: 'sandbox/mode', data: { mode } } as SessionEvent) }
    await controller.create(agent, request, signal())
    for (const value of ['read-only', 'workspace-write', 'danger-full-access'] as const) {
      expect(() => { mode(value) }).not.toThrow()
      expect(controller.list(agent.id)).toMatchObject([{ id, state: 'running' }])
    }
    expect(subprocess.spawnTerminal).toHaveBeenCalledOnce()
    expect(handle.terminate).not.toHaveBeenCalled()
  })

  it('terminates committed processes when the Session effect ends', async () => {
    const { controller, agent, handle, disposeEffect } = fixture()
    await controller.create(agent, request, signal())
    await disposeEffect('terminal-controller.owner')
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(agent.id)).toEqual([])
  })

  it('cleans up a Session when its real Agent plugin fiber is disposed', async () => {
    const { controller, ctx, handle } = fixture()
    let agent: Agent | undefined
    const fiber = ctx.use((child) => { agent = owner(child) })
    await fiber
    if (agent === undefined) throw new Error('Agent plugin did not load')
    await controller.create(agent, request, signal())
    await fiber.dispose()
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(agent.id)).toEqual([])
  })

  it('waits for pending creation during Host disposal and rolls back its process before resolving', async () => {
    const { controller, agent, subprocess, handle, disposeEffect } = fixture()
    const allocation = Promise.withResolvers<SubprocessTerminalHandle>()
    const spawning = Promise.withResolvers<undefined>()
    subprocess.spawnTerminal.mockImplementationOnce(() => { spawning.resolve(undefined); return allocation.promise })
    const creating = controller.create(agent, request, signal())
    const rejected = expect(creating).rejects.toThrow('disposed')
    await spawning.promise
    const disposing = disposeEffect('terminal-controller.processes')
    allocation.resolve(handle)
    await rejected
    await disposing
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(agent.id)).toEqual([])
    await expect(controller.create(agent, request, signal())).rejects.toThrow('controller disposed')
  })

  it('shares cleanup between the Session and Host effects while awaiting process termination', async () => {
    const { controller, agent, handle, disposeEffect } = fixture()
    await controller.create(agent, request, signal())
    const stopping = Promise.withResolvers<undefined>()
    const stopped = Promise.withResolvers<undefined>()
    const terminate = handle.terminate.getMockImplementation()
    if (terminate === undefined) throw new Error('Missing process cleanup fixture')
    handle.terminate.mockImplementationOnce(async () => { stopping.resolve(undefined); await stopped.promise; await terminate() })
    const ownerDisposal = disposeEffect('terminal-controller.owner')
    try {
      await stopping.promise
      const hostDisposal = disposeEffect('terminal-controller.processes')
      stopped.resolve(undefined)
      await Promise.all([ownerDisposal, hostDisposal])
      expect(handle.terminate).toHaveBeenCalledOnce()
      expect(controller.list(agent.id)).toEqual([])
    } finally { stopped.resolve(undefined) }
  })

  it('retains cleanup failures from both Session and Host disposal for explicit retry', async () => {
    const { controller, agent, handle, disposeEffect } = fixture()
    await controller.create(agent, request, signal())
    handle.terminate.mockRejectedValueOnce(new Error('still alive'))
    await expect(disposeEffect('terminal-controller.owner')).rejects.toThrow('Session terminal cleanup failed')
    await expect(controller.create(agent, request, signal())).rejects.toThrow('Session owner disposed')
    handle.terminate.mockRejectedValueOnce(new Error('still alive again'))
    await expect(disposeEffect('terminal-controller.processes')).rejects.toThrow('Browser terminal cleanup failed')
    expect(controller.list(agent.id)).toHaveLength(1)
    await controller.close(agent, id)
    expect(controller.list(agent.id)).toEqual([])
    expect(handle.terminate).toHaveBeenCalledTimes(3)
  })

  it('reclaims retained failed allocations when the owning Session ends', async () => {
    const { controller, agent, subprocess, handle, disposeEffect } = fixture()
    const abort = new AbortController()
    subprocess.spawnTerminal.mockImplementationOnce(async () => { abort.abort(new Error('disconnected')); return handle })
    handle.terminate.mockRejectedValueOnce(new Error('first cleanup failed'))
    await expect(controller.create(agent, request, abort.signal)).rejects.toThrow('cleanup failed')
    await disposeEffect('terminal-controller.owner')
    expect(handle.terminate).toHaveBeenCalledTimes(2)
    expect(controller.list(agent.id)).toEqual([])
  })
})

describe('shell resolution', () => {
  it('accepts an omitted shell profile and defaults configured arguments to an empty list', () => {
    // Loader input is unvalidated; the schema's declared type describes its normalized output.
    const parse = (input: unknown): Config => TerminalController.Config(input as Config)
    expect(parse({}).shell).toBeUndefined()
    expect(parse({})).toMatchObject({ unattendedTimeoutMs: 7_200_000, activityPollIntervalMs: 30_000, cleanupRetryMs: 60_000 })
    expect(parse({ unattendedTimeoutMs: 0 }).unattendedTimeoutMs).toBe(0)
    for (const key of ['unattendedTimeoutMs', 'activityPollIntervalMs', 'cleanupRetryMs']) {
      for (const value of [-1, 0.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => parse({ [key]: value })).toThrow()
      }
    }
    for (const key of ['activityPollIntervalMs', 'cleanupRetryMs']) expect(() => parse({ [key]: 0 })).toThrow()
    expect(parse({ shell: { path: 'custom', name: 'Project shell' } }).shell).toEqual({ path: 'custom', name: 'Project shell', args: [] })
    expect(() => parse({ shell: { name: 'Project shell' } })).toThrow()
  })

  it.each([
    { platform: 'posix' as const, path: '/bin/sh', name: 'sh', args: ['-i'] },
    { platform: 'windows' as const, path: 'cmd.exe', name: 'cmd.exe', args: [] },
  ])('uses the conservative $platform fallback only when the provider omits its default shell', async ({ platform, path, name, args }) => {
    const { subprocess } = fixture()
    subprocess.terminalEnvironment.mockResolvedValue({ platform })
    const runtime = subprocess as unknown as SubprocessRuntime
    const requestSignal = signal()
    expect(await resolveShell(runtime, undefined, requestSignal)).toEqual({ path, name, args })
    expect(subprocess.resolveExecutable).toHaveBeenCalledExactlyOnceWith(path, undefined, requestSignal)
  })

  it.each([
    { platform: 'posix' as const, defaultShell: '/usr/local/bin/fish', name: 'fish', args: ['-i'] },
    { platform: 'windows' as const, defaultShell: 'C:\\Windows\\CMD.EXE', name: 'CMD.EXE', args: [] },
    { platform: 'windows' as const, defaultShell: 'C:\\PowerShell\\powershell.exe', name: 'powershell.exe', args: ['-NoLogo'] },
    { platform: 'posix' as const, defaultShell: '/usr/local/bin/pwsh', name: 'pwsh', args: ['-NoLogo'] },
  ])('resolves only the declared default $defaultShell with its interactive arguments', async ({ platform, defaultShell, name, args }) => {
    const { subprocess } = fixture()
    subprocess.terminalEnvironment.mockResolvedValue({ platform, defaultShell })
    subprocess.resolveExecutable.mockResolvedValue('/resolved/shell')
    const runtime = subprocess as unknown as SubprocessRuntime
    const requestSignal = signal()
    expect(await resolveShell(runtime, undefined, requestSignal)).toEqual({ path: '/resolved/shell', name, args })
    expect(subprocess.terminalEnvironment).toHaveBeenCalledExactlyOnceWith(requestSignal)
    expect(subprocess.resolveExecutable).toHaveBeenCalledExactlyOnceWith(defaultShell, undefined, requestSignal)
  })

  it('uses an explicit profile without querying the environment and preserves its name and arguments', async () => {
    const { subprocess } = fixture()
    subprocess.resolveExecutable.mockResolvedValue('/resolved/custom')
    const runtime = subprocess as unknown as SubprocessRuntime
    const requestSignal = signal()
    const configured = { path: 'custom', name: 'Project shell', args: ['--project'] }
    expect(await resolveShell(runtime, configured, requestSignal)).toEqual({ ...configured, path: '/resolved/custom' })
    expect(subprocess.terminalEnvironment).not.toHaveBeenCalled()
    expect(subprocess.resolveExecutable).toHaveBeenCalledExactlyOnceWith('custom', undefined, requestSignal)
  })

  it.each([new SubprocessExecutableNotFoundError('missing default'), new Error('transport unavailable')])('reports default resolution failure without attempting fallback: %s', async (failure) => {
    const { subprocess } = fixture()
    subprocess.resolveExecutable.mockRejectedValue(failure)
    const runtime = subprocess as unknown as SubprocessRuntime
    await expect(resolveShell(runtime, undefined, signal())).rejects.toBe(failure)
    expect(subprocess.resolveExecutable).toHaveBeenCalledOnce()
  })

  it('reports an unavailable configured shell without consulting the provider default', async () => {
    const { subprocess } = fixture()
    const failure = new SubprocessExecutableNotFoundError('missing configured shell')
    subprocess.resolveExecutable.mockRejectedValue(failure)
    const runtime = subprocess as unknown as SubprocessRuntime
    await expect(resolveShell(runtime, { path: '/missing', name: 'missing', args: [] }, signal())).rejects.toBe(failure)
    expect(subprocess.resolveExecutable).toHaveBeenCalledOnce()
    expect(subprocess.terminalEnvironment).not.toHaveBeenCalled()
  })

  it('propagates environment cancellation before verifying an executable', async () => {
    const { subprocess } = fixture()
    const cancelled = new Error('request disconnected')
    subprocess.terminalEnvironment.mockRejectedValue(cancelled)
    const runtime = subprocess as unknown as SubprocessRuntime
    await expect(resolveShell(runtime, undefined, signal())).rejects.toBe(cancelled)
    expect(subprocess.resolveExecutable).not.toHaveBeenCalled()
  })
})

it.skipIf(process.platform === 'win32')('runs a real interactive shell with completion, TERM and live window dimensions', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-web-terminal-'))
  const ctx = new Context()
  const runtime = ctx.use(LocalSubprocessRuntime)
  await runtime
  try {
    const handle = await ctx.subprocess.spawnTerminal({ argv: ['/bin/bash', '--noprofile', '--norc', '-i'], cwd, rows: 24, cols: 80, terminalType: 'xterm-256color', graceMs: 100, env: { PS1: 'READY> ', PS2: '' } })
    let output = ''
    handle.output.on('data', (data: Buffer) => { output += data.toString('utf8') })
    try {
      await expect.poll(() => output).toContain('READY>')
      await handle.resize(100, 30)
      await handle.write("printf 'TERM:%s\\n' \"$TERM\"; stty size\r")
      await expect.poll(() => output).toContain('TERM:xterm-256color')
      await expect.poll(() => output).toContain('30 100')
      // Bash's builtin completion expands this unambiguous command before Enter.
      await handle.write('histor\t')
      await expect.poll(() => output).toContain('history')
    } finally { await handle.terminate() }
    await expect(handle.done).resolves.toBeDefined()
  } finally {
    await runtime.dispose()
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  }
})

it('discovers installed shells once per path, preserves default arguments, and refuses unlisted paths', async () => {
  const h = fixture({ shellCandidates: ['bash', 'zsh', 'missing'] })
  const missing = Object.assign(new Error('absent'), { name: 'SubprocessExecutableNotFoundError' })
  expect(missing).not.toBeInstanceOf(SubprocessExecutableNotFoundError)
  h.subprocess.resolveExecutable.mockImplementation(async (path) => {
    if (path === 'missing') throw missing
    return path.startsWith('/') ? path : `/bin/${path}`
  })
  const shells = await h.controller.shells(h.agent, signal())
  expect(shells).toEqual([config.shell, { path: '/bin/zsh', name: 'zsh', args: ['-i'] }])
  expect(h.subprocess.spawnTerminal).not.toHaveBeenCalled()
  await expect(h.controller.create(h.agent, { ...request, shellPath: '/bin/unlisted' }, signal())).rejects.toThrow('Selected shell is not available')
  expect(h.subprocess.spawnTerminal).not.toHaveBeenCalled()
  const created = await h.controller.create(h.agent, { ...request, shellPath: '/bin/zsh' }, signal())
  expect(created.shell.path).toBe('/bin/zsh')
  expect(h.subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ argv: ['/bin/zsh', '-i'] }))
  h.subprocess.resolveExecutable.mockRejectedValue(new Error('SSH disconnected'))
  await expect(h.controller.shells(h.agent, signal())).rejects.toThrow('SSH disconnected')
  expect(await h.controller.create(h.agent, { ...request, shellPath: '/bin/bash' }, signal())).toBe(created)
})

it('propagates optional-shell discovery transport errors and cancellation', async () => {
  const h = fixture({ shellCandidates: ['fish'] })
  h.subprocess.resolveExecutable.mockImplementation(async (path) => {
    if (path === 'fish') throw new Error('lookup transport failed')
    return path
  })
  await expect(h.controller.shells(h.agent, signal())).rejects.toThrow('lookup transport failed')
  const cancelled = AbortSignal.abort(new Error('cancelled discovery'))
  expect(() => h.controller.shells(h.agent, cancelled)).toThrow('cancelled discovery')
})

it('deduplicates Windows executable paths regardless of letter case', async () => {
  const h = fixture({ shell: { path: 'C:\\Windows\\cmd.exe', name: 'Command Prompt', args: [] }, shellCandidates: ['c:\\windows\\cmd.exe'] })
  expect(await h.controller.shells(h.agent, signal())).toEqual([{ path: 'C:\\Windows\\cmd.exe', name: 'Command Prompt', args: [] }])
})

it('lists each executable name once when PATH reaches the default shell through another directory', async () => {
  const h = fixture({ shell: undefined, shellCandidates: ['zsh', 'bash'] })
  // Merged /usr: the login shell is /bin/bash, while PATH lists /usr/bin before the /bin link.
  h.subprocess.resolveExecutable.mockImplementation(async path => path.startsWith('/') ? path : `/usr/bin/${path}`)
  expect(await h.controller.shells(h.agent, signal())).toEqual([
    { path: '/bin/bash', name: 'bash', args: ['-i'] },
    { path: '/usr/bin/zsh', name: 'zsh', args: ['-i'] },
  ])
})

it('retains a known terminal without Agent resolution and fences stream admission after explicit close', async () => {
  const h = fixture()
  await h.controller.create(h.agent, request, signal())
  const abort = new AbortController()
  const held = h.controller.retain(h.agent.id, id, abort.signal)[Symbol.asyncIterator]()
  expect(await held.next()).toMatchObject({ value: { type: 'retained' } })
  expect(h.subprocess.spawnTerminal).toHaveBeenCalledOnce()
  expect(() => h.controller.retain('missing-session' as SessionId, id, signal())).toThrow('unavailable')
  const ended = held.next()
  await h.controller.close(h.agent, id)
  expect(await ended).toMatchObject({ done: true })
  expect(() => h.controller.retain(h.agent.id, id, signal())).toThrow('unavailable')
  await expect(h.controller.create(h.agent, request, signal())).rejects.toThrow('closed in this Session')
})

it('reclaims confirmed idle processes and preserves closed identity exclusion after removing their screens', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const h = fixture({ unattendedTimeoutMs: 100, activityPollIntervalMs: 10 })
  try {
    h.handle.inspectActivity.mockResolvedValue({ state: 'busy', revision: 0 })
    await h.controller.create(h.agent, request, signal())
    await vi.advanceTimersByTimeAsync(500)
    expect(h.handle.terminate).not.toHaveBeenCalled()
    h.handle.inspectActivity.mockResolvedValue({ state: 'idle', revision: 1 })
    await vi.advanceTimersByTimeAsync(110)
    expect(h.handle.terminate).toHaveBeenCalledOnce()
    expect(h.controller.list(h.agent.id)).toEqual([])
    await expect(h.controller.create(h.agent, request, signal())).rejects.toThrow('closed in this Session')
    expect(h.subprocess.spawnTerminal).toHaveBeenCalledOnce()
  } finally {
    await h.ctx.fiber.dispose()
    vi.useRealTimers()
  }
})

it.each(['allocation', 'committed'] as const)('retains failed %s cleanup, reports scheduled failures, and releases resources after retry', async (phase) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const h = fixture({ unattendedTimeoutMs: 100, activityPollIntervalMs: 10, cleanupRetryMs: 20 })
  h.handle.terminate.mockRejectedValueOnce(new Error('still alive')).mockRejectedValueOnce(new Error('still alive again'))
  try {
    if (phase === 'allocation') {
      const abort = new AbortController()
      h.subprocess.spawnTerminal.mockImplementationOnce(async () => { abort.abort(new Error('disconnected during spawn')); return h.handle })
      await expect(h.controller.create(h.agent, request, abort.signal)).rejects.toThrow('cleanup failed')
    } else {
      h.handle.inspectActivity.mockResolvedValue({ state: 'idle', revision: 1 })
      await h.controller.create(h.agent, request, signal())
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(h.controller.list(h.agent.id)).toHaveLength(1)
    expect(() => h.controller.retain(h.agent.id, id, signal())).toThrow('unavailable')
    await vi.advanceTimersByTimeAsync(20)
    expect(h.handle.terminate).toHaveBeenCalledTimes(2)
    expect(h.controller.list(h.agent.id)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    expect(h.handle.terminate).toHaveBeenCalledTimes(3)
    expect(h.controller.list(h.agent.id)).toEqual([])
  } finally {
    await h.ctx.fiber.dispose()
    vi.useRealTimers()
  }
})

it('classifies missing and closing terminal identities for localized recovery actions', async () => {
  const h = fixture()
  expect(() => attachController(h.agent, id, signal()))
    .toThrow(expect.objectContaining({ code: 'terminal/unavailable' }))
  await h.controller.create(h.agent, request, signal())
  h.handle.terminate.mockRejectedValueOnce(new Error('cleanup pending'))
  await expect(h.controller.close(h.agent, id)).rejects.toThrow('cleanup pending')
  expect(() => attachController(h.agent, id, signal()))
    .toThrow(expect.objectContaining({ code: 'terminal/unavailable' }))
  await expect(h.controller.create(h.agent, request, signal())).rejects.toMatchObject({ code: 'terminal/unavailable' })
})

it('publishes the carrier input window in the attachment snapshot', async () => {
  const { controller, agent } = fixture()
  await controller.create(agent, request, signal())
  const abort = new AbortController()
  const window = { maxBytes: 512, frameOverheadBytes: 76 }
  const frames = attachController(agent, id, abort.signal, inputChannel<TerminalInput>().source, window)[Symbol.asyncIterator]()
  try {
    expect(await frames.next()).toMatchObject({ value: { type: 'snapshot', inputWindow: window } })
  } finally {
    abort.abort()
    await frames.return?.()
  }
})

function attachController(
  agent: Agent, terminalId: WebTerminalId, signal: AbortSignal,
  input: AsyncIterable<unknown> = inputChannel<TerminalInput>().source,
  uplinkWindow?: RemoteInvocation['uplinkWindow'],
) {
  const invocation: RemoteInvocation = {
    request: { namespace: 'terminal', method: 'attach', args: {} }, service: 'terminalController', signal,
    peer: { id: 'test-peer' as PeerId, ctx: agent.ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
    uplink: <In>() => input as AsyncIterable<In>,
    uplinkWindow,
  }
  return agent.ctx.extend({ invocation }).terminalController.attach(agent, terminalId, signal)
}

describe('Agent terminals', () => {
  const confined: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/workspace' }
  const agentRequest = { title: 'dev server', cols: 80, rows: 24, policy: confined, preferredShells: [] as string[] }

  function withSandbox(ctx: Context) {
    const sandbox = { confine: vi.fn(async (argv: readonly string[]) => ({ argv: ['sandbox-run', ...argv], enforcement: 'full' as const, denialSignatures: [], runnerFailureRules: [] })) }
    ctx.provide('sandbox', sandbox as never)
    return sandbox
  }

  it('opens a confined agent terminal and publishes its origin, control and sandbox mode', async () => {
    const { ctx, controller, agent, subprocess } = fixture()
    const sandbox = withSandbox(ctx)
    const terminal = await controller.openForAgent(agent, agentRequest, signal())
    expect(sandbox.confine).toHaveBeenCalledWith(['/bin/bash', '--noprofile', '--norc', '-i'], confined, expect.any(AbortSignal))
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({
      argv: ['sandbox-run', '/bin/bash', '--noprofile', '--norc', '-i'], cwd: '/workspace',
      env: { DSH_SESSION_ID: 'session', HISTFILE: `/tmp/dsh-agent-history-${terminal.id}` },
    }))
    expect(terminal.id).toMatch(/^[\w-]{1,128}$/u)
    expect(terminal.info).toMatchObject({ title: 'dev server', origin: 'agent', control: 'agent', sandboxMode: 'workspace-write', state: 'running' })
    expect(controller.list(agent.id)).toEqual([terminal.info])
    expect(subprocess.spawn).not.toHaveBeenCalled()
    await terminal.close()
    expect(subprocess.spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      argv: ['rm', '-f', '--', `/tmp/dsh-agent-history-${terminal.id}`], cwd: '/',
    }))
  })

  it.each([
    ['a read-only POSIX shell an empty HISTFILE', 'posix', { mode: 'read-only', workspaceRoot: '/workspace' }, { HISTFILE: '' }],
    ['a confined Windows shell no HISTFILE', 'windows', confined, {}],
  ] as const)('gives %s and removes no history file', async (_name, platform, policy, history) => {
    const { ctx, controller, agent, subprocess } = fixture()
    withSandbox(ctx)
    subprocess.terminalEnvironment.mockResolvedValue({ platform, defaultShell: '/bin/bash' })
    const terminal = await controller.openForAgent(agent, { ...agentRequest, policy }, signal())
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({ env: { DSH_SESSION_ID: 'session', ...history } }))
    await terminal.close()
    expect(subprocess.spawn).not.toHaveBeenCalled()
  })

  it('logs a failed history cleanup and still closes the terminal', async () => {
    const { ctx, controller, agent, subprocess } = fixture()
    withSandbox(ctx)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    const warn = vi.spyOn(ctx.logger, 'warn')
    subprocess.spawn.mockReturnValueOnce({ done: Promise.resolve({ exitCode: 1, signal: null }) })
    subprocess.spawn.mockReturnValueOnce({ done: Promise.resolve({ exitCode: null, signal: 'SIGKILL' }) })
    subprocess.spawn.mockImplementationOnce(() => { throw new Error('spawn unavailable') })
    for (let index = 0; index < 3; index++) await (await controller.openForAgent(agent, agentRequest, signal())).close()
    expect(controller.list(agent.id)).toEqual([])
    expect(warn.mock.calls.map(call => String((call[1] as { error: unknown }).error)))
      .toEqual(['Error: rm ended with 1', 'Error: rm ended with SIGKILL', 'Error: spawn unavailable'])
  })

  it('removes the history file of a failed Agent allocation after its cleanup', async () => {
    const { ctx, controller, agent, subprocess } = fixture()
    withSandbox(ctx)
    const abort = new AbortController()
    subprocess.spawnTerminal.mockImplementationOnce(async () => { abort.abort(new Error('request disconnected')); return fakeHandle().checked })
    await expect(controller.openForAgent(agent, agentRequest, abort.signal)).rejects.toThrow('request disconnected')
    expect(subprocess.spawn).toHaveBeenCalledOnce()
    const [cleanup] = subprocess.spawn.mock.calls[0]!
    expect(cleanup.argv.slice(0, 3)).toEqual(['rm', '-f', '--'])
    expect(cleanup.argv[3]).toMatch(/^\/tmp\/dsh-agent-history-/u)
    expect(controller.list(agent.id)).toEqual([])
  })

  it('starts a full-access agent terminal in the requested directory and environment, keeping its own variables', async () => {
    const { controller, agent, subprocess } = fixture()
    await controller.openForAgent(agent, {
      ...agentRequest, cwd: '/elsewhere', policy: { mode: 'danger-full-access', workspaceRoot: '/workspace' },
      env: { PAGER: 'cat', DSH_SESSION_ID: 'spoofed' },
    }, signal())
    expect(subprocess.spawnTerminal).toHaveBeenCalledWith(expect.objectContaining({
      argv: ['/bin/bash', '--noprofile', '--norc', '-i'], cwd: '/elsewhere', env: { PAGER: 'cat', DSH_SESSION_ID: 'session' },
    }))
  })

  it('fails before allocation when a confined policy has no sandbox provider', async () => {
    const { controller, agent, subprocess } = fixture()
    await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toThrow('require a sandbox provider')
    expect(subprocess.spawnTerminal).not.toHaveBeenCalled()
    expect(controller.list(agent.id)).toEqual([])
  })

  it('prefers the first discovered preferred shell and otherwise uses the default', async () => {
    const { ctx, controller, agent, subprocess } = fixture({ shell: undefined })
    withSandbox(ctx)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    subprocess.resolveExecutable.mockImplementation(async (path: string) => {
      if (path === 'fish') throw new SubprocessExecutableNotFoundError(path)
      return path === 'zsh' ? '/bin/zsh' : path
    })
    const zsh = await controller.openForAgent(agent, { ...agentRequest, preferredShells: ['fish', 'ZSH.exe'] }, signal())
    expect(zsh.info.shell.path).toBe('/bin/zsh')
    await zsh.close()
    const fallback = await controller.openForAgent(agent, { ...agentRequest, preferredShells: ['fish'] }, signal())
    expect(fallback.info.shell.path).toBe('/bin/bash')
  })

  it('limits Agent-controlled terminals and frees the slot when the person takes over', async () => {
    const { ctx, controller, agent, subprocess } = fixture({ maxTerminals: 3 })
    withSandbox(ctx)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    const first = await controller.openForAgent(agent, agentRequest, signal())
    await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ code: 'terminal/limit-reached', details: { limit: 1 } })
    const input = inputChannel<TerminalInput>()
    const stream = attachController(agent, first.id, signal(), input.source)[Symbol.asyncIterator]()
    await stream.next()
    try {
      input.push({ type: 'write', sequence: 1, data: 'ls\r', typed: true })
      expect((await stream.next()).value).toMatchObject({ type: 'state', info: { control: 'user' } })
      await expect(first.close()).rejects.toMatchObject({ code: 'user-control' })
      await expect(first.write('pwd\r')).rejects.toMatchObject({ code: 'user-control' })
      const second = await controller.openForAgent(agent, agentRequest, signal())
      expect(second.info.control).toBe('agent')
      await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ details: { limit: 1 } })
    } finally { await stream.return?.() }
  })

  it('hands a taken-over terminal back to the Agent, which then counts toward the Agent limit again', async () => {
    const { ctx, controller, agent, subprocess } = fixture({ maxTerminals: 3 })
    withSandbox(ctx)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    const first = await controller.openForAgent(agent, agentRequest, signal())
    const input = inputChannel<TerminalInput>()
    const stream = attachController(agent, first.id, signal(), input.source)[Symbol.asyncIterator]()
    await stream.next()
    try {
      input.push({ type: 'write', sequence: 1, data: 'ls\r', typed: true })
      expect((await stream.next()).value).toMatchObject({ type: 'state', info: { control: 'user' } })
      // The fake provider reports no foreground, so the person has to confirm.
      expect(await controller.handBack(agent, first.id, false)).toBe('needs-confirmation')
      expect(await controller.handBack(agent, first.id, true)).toBe('returned')
      expect(controller.list(agent.id)).toEqual([expect.objectContaining({ id: first.id, origin: 'agent', control: 'agent' })])
      await first.write('pwd\r')
      await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ code: 'terminal/limit-reached', details: { limit: 1 } })
    } finally { await stream.return?.() }
  })

  it('lets the Agent give up a terminal without ending it, after which it cannot be handed back', async () => {
    const { ctx, controller, agent, handle } = fixture()
    withSandbox(ctx)
    const terminal = await controller.openForAgent(agent, agentRequest, signal())
    terminal.release()
    expect(controller.list(agent.id)).toEqual([expect.objectContaining({ id: terminal.id, control: 'user', agentReleased: true })])
    expect(await controller.handBack(agent, terminal.id, true)).toBe('unavailable')
    expect(handle.terminate).not.toHaveBeenCalled()
    expect(() => controller.handBack(agent, 'missing' as WebTerminalId, true)).toThrow('no longer exists')
  })

  it('applies the Session limit to agent terminals', async () => {
    const { ctx, controller, agent, subprocess } = fixture()
    withSandbox(ctx)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    await controller.create(agent, request, signal())
    await controller.create(agent, { ...request, id: 'second' as WebTerminalId }, signal())
    await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ code: 'terminal/limit-reached', details: { limit: 2 } })
  })

  it('lets the Session limit bound Agent terminals when the Agent limit is larger', async () => {
    const { ctx, controller, agent, subprocess } = fixture({ maxTerminals: 1, maxAgentTerminals: 4 })
    withSandbox(ctx)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    await controller.openForAgent(agent, agentRequest, signal())
    await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ code: 'terminal/limit-reached', details: { limit: 1 } })
  })

  it('frees the Agent slot when its terminal exits', async () => {
    const { ctx, controller, agent, subprocess } = fixture({ maxTerminals: 3 })
    withSandbox(ctx)
    const exiting = fakeHandle()
    subprocess.spawnTerminal.mockImplementationOnce(async () => exiting.checked)
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    const first = await controller.openForAgent(agent, agentRequest, signal())
    await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ details: { limit: 1 } })
    await exiting.handle.terminate()
    await vi.waitFor(() => { expect(first.info.state).toBe('exited') })
    const second = await controller.openForAgent(agent, agentRequest, signal())
    expect(controller.list(agent.id).map(info => info.id)).toEqual([first.id, second.id])
  })

  it('counts a failed Agent allocation awaiting cleanup toward the Session limit only', async () => {
    const { ctx, controller, agent, subprocess, handle } = fixture({ maxTerminals: 2 })
    withSandbox(ctx)
    const abort = new AbortController()
    subprocess.spawnTerminal.mockImplementationOnce(async () => { abort.abort(new Error('request disconnected')); return handle })
    vi.mocked(handle.terminate).mockRejectedValueOnce(new Error('cleanup failed'))
    await expect(controller.openForAgent(agent, agentRequest, abort.signal)).rejects.toThrow('cleanup failed')
    expect(controller.list(agent.id)).toMatchObject([{ origin: 'agent', control: 'agent', state: 'failed' }])
    subprocess.spawnTerminal.mockImplementation(async () => fakeHandle().checked)
    await controller.openForAgent(agent, agentRequest, signal())
    await expect(controller.openForAgent(agent, agentRequest, signal())).rejects.toMatchObject({ details: { limit: 2 } })
  })

  it('trims Agent terminal titles and rejects blank or over-long ones before allocating', async () => {
    const { ctx, controller, agent, subprocess } = fixture()
    withSandbox(ctx)
    await expect(controller.openForAgent(agent, { ...agentRequest, title: '   ' }, signal())).rejects.toThrow('1–120 characters')
    await expect(controller.openForAgent(agent, { ...agentRequest, title: 'x'.repeat(121) }, signal())).rejects.toThrow('1–120 characters')
    expect(subprocess.spawnTerminal).not.toHaveBeenCalled()
    const terminal = await controller.openForAgent(agent, { ...agentRequest, title: '  dev server  ' }, signal())
    expect(terminal.info.title).toBe('dev server')
  })

  it('reports a terminal closed while its screen read drains as unavailable', async () => {
    const { ctx, controller, agent, handle } = fixture()
    withSandbox(ctx)
    const terminal = await controller.openForAgent(agent, agentRequest, signal())
    const accepted = Promise.withResolvers<undefined>()
    handle.write.mockImplementationOnce(() => accepted.promise)
    const writing = terminal.write('sleep 1\r')
    const reading = controller.readScreen(agent, terminal.id, { offset: 0, count: 5, maxBytes: 100 })
    await terminal.close()
    accepted.resolve(undefined)
    await writing
    await expect(reading).rejects.toMatchObject({ code: 'terminal/unavailable' })
  })

  it('drives its terminal through the handle and closes it while the agent controls it', async () => {
    const { ctx, controller, agent, handle } = fixture()
    withSandbox(ctx)
    const terminal = await controller.openForAgent(agent, agentRequest, signal())
    expect(terminal.pid).toBe(123)
    await terminal.write('echo ready\r')
    expect(handle.write).toHaveBeenCalledExactlyOnceWith('echo ready\r')
    expect(await terminal.signal('SIGINT')).toBe(123)
    expect(await terminal.inspectForeground()).toBeUndefined()
    await terminal.drain()
    const mark = terminal.mark()
    expect(mark.lines()).toEqual({ lines: [''], truncated: false })
    mark.dispose()
    expect(terminal.read({ offset: 0, count: 10, maxBytes: 100 })).toMatchObject({ text: '', totalLines: 1 })
    const revision = terminal.revision
    const changed = terminal.changed(revision, signal())
    controller.rename(agent, terminal.id, 'server')
    expect(await changed).toBeGreaterThan(revision)
    await terminal.close()
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(controller.list(agent.id)).toEqual([])
  })

  it('reads and observes any terminal of the Session but not another Session', async () => {
    const { controller, agent, handle, ctx } = fixture()
    await controller.create(agent, request, signal())
    handle.inspectActivity.mockResolvedValue({ state: 'busy', revision: 3 })
    expect(await controller.readScreen(agent, id, { offset: 0, count: 5, maxBytes: 100 })).toMatchObject({ text: '', totalLines: 1 })
    expect(await controller.inspectActivity(agent, id)).toBe('busy')
    expect(() => controller.readScreen(owner(ctx, 'other'), id, { offset: 0, count: 5, maxBytes: 100 })).toThrow('no longer exists')
  })

  it('streams whole rosters on open, state changes and close until cancellation', async () => {
    const { ctx, controller, agent } = fixture()
    withSandbox(ctx)
    const abort = new AbortController()
    const roster = controller.watch(agent.id, abort.signal)[Symbol.asyncIterator]()
    expect((await roster.next()).value).toEqual([])
    const terminal = await controller.openForAgent(agent, agentRequest, signal())
    expect((await roster.next()).value).toEqual([expect.objectContaining({ id: terminal.id, origin: 'agent' })])
    controller.rename(agent, terminal.id, 'server')
    expect((await roster.next()).value).toEqual([expect.objectContaining({ title: 'server' })])
    await terminal.close()
    expect((await roster.next()).value).toEqual([])
    abort.abort()
    expect(await roster.next()).toEqual({ done: true, value: undefined })
  })
})

it('wakes a waiting roster consumer and keeps other watchers when one stops', async () => {
  const { ctx, controller, agent } = fixture()
  ctx.provide('sandbox', { confine: async (argv: readonly string[]) => ({ argv, enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }) } as never)
  const first = new AbortController()
  const second = new AbortController()
  const a = controller.watch(agent.id, first.signal)[Symbol.asyncIterator]()
  const b = controller.watch(agent.id, second.signal)[Symbol.asyncIterator]()
  expect((await a.next()).value).toEqual([])
  expect((await b.next()).value).toEqual([])
  const waiting = a.next()
  const terminal = await controller.openForAgent(agent, { title: 'agent', cols: 80, rows: 24, policy: { mode: 'workspace-write', workspaceRoot: '/workspace' }, preferredShells: [] }, signal())
  expect((await waiting).value).toEqual([expect.objectContaining({ id: terminal.id })])
  second.abort()
  expect(await b.next()).toEqual({ done: true, value: undefined })
  const next = a.next()
  controller.rename(agent, terminal.id, 'still watched')
  expect((await next).value).toEqual([expect.objectContaining({ title: 'still watched' })])
  first.abort()
  expect(await a.next()).toEqual({ done: true, value: undefined })
})

it.skipIf(process.platform === 'win32')('runs a command typed by the agent in a real shell and renders its output', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-agent-terminal-'))
  const ctx = new Context()
  await ctx.use(LocalSubprocessRuntime)
  ctx.provide('sandboxPolicy', { defaultMode: 'danger-full-access', workspaceRoot: cwd } as never)
  ctx.provide('workingDirectory', { get: () => cwd, ensure: async () => cwd } as never)
  const controller = new TerminalController(ctx, { ...config, shell: { path: '/bin/sh', name: 'sh', args: ['-i'] } })
  try {
    const terminal = await controller.openForAgent(owner(ctx, 'real-session', cwd), {
      title: 'agent', cols: 80, rows: 24, policy: { mode: 'danger-full-access', workspaceRoot: cwd }, preferredShells: [],
    }, signal())
    await terminal.write('echo agent-$((40 + 2))\r')
    await expect.poll(() => terminal.read({ offset: 0, count: 20, maxBytes: 4000 }).text, { timeout: 10_000 }).toContain('agent-42')
    await terminal.close()
  } finally {
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  }
})
