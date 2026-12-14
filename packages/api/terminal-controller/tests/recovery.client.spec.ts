/** Reloaded tab identities and nonblocking close requests use independent lifetimes. */
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { streamMethod } from '@deepseek-ai/dsh-remote-mock'
import { RemoteStream, type ClientRemote } from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-terminal-controller/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WebTerminalId, WebTerminalInfo, TerminalEnvironment } from '../src/types.ts'
import { TerminalView, type TerminalRemote } from '../src/client/model.ts'
import { TerminalInventory } from '../src/client/inventory.ts'
import { TerminalCloseRequests } from '../src/client/close-requests.ts'
import { TerminalBindings } from '../src/client/bindings.ts'
import * as TerminalClient from '../src/client/index.ts'

const sessionId = 'session' as SessionId
const info: WebTerminalInfo = { id: 'terminal' as WebTerminalId, shell: { name: 'zsh', path: '/bin/zsh', args: ['-i'] }, title: 'zsh', cwd: '/workspace', rows: 24, cols: 80, state: 'running', exitCode: null, origin: 'user', control: 'user' }
const environment: TerminalEnvironment = {
  cwd: info.cwd, maxInputBytes: 1000, maxBufferedBytes: 100_000, maxCols: 200, maxRows: 100, scrollback: 100,
}
const success = <T>(value: T): RemoteResult<T> => ({ ok: true, value })
const failure = (message: string): RemoteResult<never> => ({ ok: false, error: new RemoteError('gateway/bad-request', message, {}) })
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function storage() {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', { get length() { return data.size }, key: (index: number) => [...data.keys()][index] ?? null, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) }, removeItem: (key: string) => { data.delete(key) } })
  return data
}

function fixture() {
  const rosterFrames: WebTerminalInfo[][] = []
  const remote: TerminalRemote = {
    retain: vi.fn<TerminalRemote['retain']>(streamMethod<TerminalRemote['retain']>(async function* (_session, _id, signal) {
      yield { type: 'retained' }
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => { resolve() }, { once: true })
      })
    })),
    shells: vi.fn<TerminalRemote['shells']>(async () => success([info.shell])),
    environment: vi.fn<TerminalRemote['environment']>(async () => success(environment)), list: vi.fn<TerminalRemote['list']>(async () => success([])),
    create: vi.fn<TerminalRemote['create']>(async (_session, request) => success({ ...info, id: request.id })),
    close: vi.fn<TerminalRemote['close']>(async () => success(undefined)), rename: vi.fn<TerminalRemote['rename']>(async () => success(undefined)),
    handBack: vi.fn<TerminalRemote['handBack']>(async () => success('returned')),
    watch: vi.fn<TerminalRemote['watch']>(streamMethod<TerminalRemote['watch']>(async function* (_session, signal) {
      yield* rosterFrames
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => { resolve() }, { once: true })
      })
    })),
    attach: vi.fn<TerminalRemote['attach']>(streamMethod<TerminalRemote['attach']>(async function* (_session, id, signal) {
      yield { type: 'snapshot', writable: true, sequence: 0, screen: 'retained', info: { ...info, id } }
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => { resolve() }, { once: true })
      })
    })),
  }
  const gateway: Pick<ClientRemote, '$stream'> = { $stream: options => new RemoteStream({ generation: createSnapshotStore(undefined) }, options) }
  function view(restored = false) {
    const inventory = new TerminalInventory(() => remote.list(sessionId))
    cleanups.push(() => inventory.dispose())
    const model = new TerminalView(sessionId, remote, gateway, inventory, info.id, !restored)
    cleanups.push(() => model.dispose())
    return model
  }
  async function service(connected = false) {
    const ctx = new Context()
    ctx.provide('remote', { ...gateway, terminal: remote } as never)
    ctx.provide('remote.terminal', remote)
    ctx.provide('connection', { generation: createSnapshotStore(connected ? {} : undefined) } as never)
    const fiber = ctx.plugin(TerminalClient)
    cleanups.push(async () => { await ctx.fiber.dispose() })
    await fiber
    return { service: ctx.webTerminals, ctx, dispose: () => fiber.dispose() }
  }
  return { remote, view, service, rosterFrames }
}

it('shares one Session list across concurrent and later restored terminal views', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  const terminals = Array.from({ length: 8 }, (_, index) => ({ ...info, id: `restored-${index}` as WebTerminalId }))
  vi.mocked(h.remote.list).mockResolvedValue(success(terminals))
  const first = terminals.slice(0, 4).map((terminal, index) => service.view(sessionId, `tab-${index}`, `content-${index}`, terminal.id))
  await Promise.all(first.map(model => model.refresh()))
  for (const [index, terminal] of terminals.slice(4).entries()) {
    const model = service.view(sessionId, `later-${index}`, `later-${index}`, terminal.id)
    await model.refresh()
    expect(model.state.getSnapshot().info?.id).toBe(terminal.id)
  }
  expect(h.remote.list).toHaveBeenCalledOnce()
  expect(h.remote.create).not.toHaveBeenCalled()
})

it('creates new terminal identities without reading the Session list', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  for (let index = 0; index < 8; index++) {
    const model = service.view(sessionId, `new-${index}`, `new-${index}`)
    await model.refresh()
  }
  expect(h.remote.create).toHaveBeenCalledTimes(8)
  expect(h.remote.list).not.toHaveBeenCalled()
})

it('preserves a missing terminal failure across remounts without retrying discovery', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  const model = service.view(sessionId, 'missing', 'missing', info.id)
  await model.refresh()
  const failed = model.state.getSnapshot()
  expect(failed.issue).toBe('missingTerminal')
  for (let index = 0; index < 5; index++) {
    model.mount()()
    await setImmediate()
  }
  expect(model.state.getSnapshot()).toBe(failed)
  expect(h.remote.list).toHaveBeenCalledOnce()
  expect(h.remote.create).not.toHaveBeenCalled()
})

it('refreshes each discovered Session once per reconnect and ignores the initial connection notification', async () => {
  storage()
  const h = fixture()
  const { service, ctx } = await h.service()
  vi.mocked(h.remote.list).mockResolvedValue(success([info]))
  await service.view(sessionId, 'a', 'a', info.id).refresh()
  await service.view(sessionId, 'b', 'b', info.id).refresh()
  await service.view('new-session' as SessionId, 'new', 'new').refresh()
  ctx.emit('connection/reset')
  expect(h.remote.list).toHaveBeenCalledOnce()
  ctx.emit('connection/reset')
  await service.recover(sessionId)
  expect(h.remote.list).toHaveBeenCalledTimes(2)
  expect(vi.mocked(h.remote.list).mock.calls.every(call => call[0] === sessionId)).toBe(true)
})

it('refreshes after late plugin activation and retains a failed refresh for explicit retry', async () => {
  const h = fixture()
  const { service, ctx, dispose } = await h.service(true)
  vi.mocked(h.remote.list).mockResolvedValueOnce(success([info]))
  expect(await service.recover(sessionId)).toEqual([info])
  vi.mocked(h.remote.list).mockResolvedValueOnce(failure('Offline'))
  ctx.emit('connection/reset')
  await expect(service.recover(sessionId)).rejects.toThrow('Offline')
  await expect(service.recover(sessionId)).rejects.toThrow('Offline')
  expect(h.remote.list).toHaveBeenCalledTimes(2)
  vi.mocked(h.remote.list).mockResolvedValueOnce(success([]))
  expect(await service.recover(sessionId, true)).toEqual([])
  await dispose()
  ctx.emit('connection/reset')
  expect(h.remote.list).toHaveBeenCalledTimes(3)
})

it('shares failed discovery between views and keeps a disposed view from cancelling another waiter', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  vi.mocked(h.remote.list).mockResolvedValueOnce(failure('Offline'))
  const first = service.view(sessionId, 'a', 'a', info.id)
  await first.refresh()
  const second = service.view(sessionId, 'b', 'b', info.id)
  await second.refresh()
  expect(h.remote.list).toHaveBeenCalledOnce()
  expect(second.state.getSnapshot().error).toBe('Offline')
  const listed = Promise.withResolvers<RemoteResult<WebTerminalInfo[]>>()
  vi.mocked(h.remote.list).mockReturnValueOnce(listed.promise)
  const pending = Promise.all([first.refresh(), second.refresh()])
  try {
    await first.dispose()
    const disposed = first.state.getSnapshot()
    listed.resolve(success([info]))
    await pending
    expect(first.state.getSnapshot()).toBe(disposed)
    expect(second.state.getSnapshot().info?.id).toBe(info.id)
    expect(h.remote.list).toHaveBeenCalledTimes(2)
  } finally { listed.resolve(success([])); await pending }
})

it('joins a failed reconnect lookup during plugin disposal without publishing another failure', async () => {
  const h = fixture()
  const { service, ctx, dispose } = await h.service(true)
  await service.recover(sessionId)
  const listed = Promise.withResolvers<RemoteResult<WebTerminalInfo[]>>()
  vi.mocked(h.remote.list).mockReturnValueOnce(listed.promise)
  ctx.emit('connection/reset')
  const disposing = dispose()
  listed.reject(new Error('Connection closed during disposal'))
  await disposing
  expect(h.remote.list).toHaveBeenCalledTimes(2)
})

it('starts automatically and deduplicates overlapping mounts and refreshes', async () => {
  const h = fixture()
  const model = h.view()
  const creation = Promise.withResolvers<RemoteResult<WebTerminalInfo>>()
  vi.mocked(h.remote.create).mockReturnValueOnce(creation.promise)
  model.mount()
  const loading = model.refresh()
  expect(model.refresh()).toBe(loading)
  await expect.poll(() => h.remote.create).toHaveBeenCalledOnce()
  const remounting = model.refresh()
  expect(vi.mocked(h.remote.create).mock.calls[0]?.[1]).toEqual({ id: info.id, shellPath: info.shell.path, cols: 80, rows: 24 })
  creation.resolve(success(info))
  await loading
  await remounting
  await expect.poll(() => model.state.getSnapshot().writable).toBe(true)
  expect(h.remote.create).toHaveBeenCalledOnce()
})

it('recovers a listed process without creating another, including its title and screen', async () => {
  const h = fixture()
  vi.mocked(h.remote.list).mockResolvedValue(success([{ ...info, title: 'Build' }]))
  const model = h.view(true)
  model.mount()
  await model.refresh()
  expect(h.remote.create).not.toHaveBeenCalled()
  await expect.poll(() => model.state.getSnapshot().render?.frame).toMatchObject({ type: 'snapshot', writable: true, screen: 'retained' })
  expect(h.remote.attach).toHaveBeenCalledWith(sessionId, info.id, expect.any(AbortSignal))
})

it('does not recreate a recovered terminal that disappeared after the recovery list was shown', async () => {
  const h = fixture()
  const { service } = await h.service()
  vi.mocked(h.remote.list).mockResolvedValueOnce(success([info]))
  expect(await service.recover(sessionId)).toEqual([info])
  vi.mocked(h.remote.retain).mockImplementation(() => { throw new RemoteError('terminal/unavailable', 'gone', {}) })
  const model = service.view(sessionId, 'recovered', 'recovered', info.id)
  await model.refresh()
  await expect.poll(() => model.state.getSnapshot().issue).toBe('missingTerminal')
  expect(model.state.getSnapshot()).toMatchObject({ phase: 'failed', writable: false })
  expect(model.state.getSnapshot().issue).toBe('missingTerminal')
  expect(h.remote.create).not.toHaveBeenCalled()
  model.mount()
  await model.refresh()
  expect(h.remote.create).not.toHaveBeenCalled()
})

it('retries lost create acknowledgements with the saved id and closes after a refused allocation', async () => {
  const h = fixture()
  const model = h.view()
  vi.mocked(h.remote.create).mockResolvedValueOnce(failure('response lost'))
  await model.refresh()
  expect(model.state.getSnapshot().error).toBe('response lost')
  await model.refresh()
  expect(vi.mocked(h.remote.create).mock.calls.map(call => call[1].id)).toEqual([info.id, info.id])
  await model.close()
  expect(h.remote.close).toHaveBeenCalledWith(sessionId, info.id)
})

it('waits for an in-flight creation while close detaches immediately and prevents a late connection', async () => {
  const h = fixture()
  const model = h.view()
  const creation = Promise.withResolvers<RemoteResult<WebTerminalInfo>>()
  vi.mocked(h.remote.create).mockReturnValueOnce(creation.promise)
  const unmount = model.mount()
  const starting = model.refresh()
  await expect.poll(() => vi.mocked(h.remote.create).mock.calls.length).toBe(1)
  const closing = model.close()
  expect(model.close()).toBe(closing)
  unmount()
  expect(h.remote.close).not.toHaveBeenCalled()
  creation.resolve(failure('cancelled allocation'))
  await starting
  await closing
  expect(h.remote.close).toHaveBeenCalledWith(sessionId, info.id)
  expect(h.remote.attach).not.toHaveBeenCalled()
})

it('does not allocate after close or disposal overtakes discovery', async () => {
  for (const action of ['close', 'dispose'] as const) {
    const h = fixture()
    const model = h.view()
    const discovery = Promise.withResolvers<RemoteResult<TerminalEnvironment>>()
    vi.mocked(h.remote.environment).mockReturnValueOnce(discovery.promise)
    const loading = model.refresh()
    await model[action]()
    discovery.resolve(success(environment))
    await loading
    await model.refresh()
    expect(h.remote.create).not.toHaveBeenCalled()
  }
})

it('updates a restored inactive terminal title and ignores late results after disposal', async () => {
  const h = fixture()
  const model = h.view()
  await model.rename('  Build  ')
  expect(h.remote.rename).toHaveBeenCalledWith(sessionId, info.id, '  Build  ')
  expect(model.state.getSnapshot().title).toBe('Build')
  const rename = Promise.withResolvers<RemoteResult<void>>()
  vi.mocked(h.remote.rename).mockReturnValueOnce(rename.promise)
  const pending = model.rename('Late')
  await model.dispose()
  rename.resolve(success(undefined))
  await pending
  expect(model.state.getSnapshot().title).toBe('Build')
})

it('removes a view synchronously, keeps cleanup retryable, and never deletes a replacement view', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  const first = service.view(sessionId, 'tab', 'tab')
  first.mount()
  await first.refresh()
  const closing = Promise.withResolvers<RemoteResult<void>>()
  vi.mocked(h.remote.close).mockReturnValueOnce(closing.promise)
  service.close(sessionId, 'tab', 'tab')
  const replacement = service.view(sessionId, 'tab', 'tab')
  expect(replacement).not.toBe(first)
  expect(service.closeFailures.getSnapshot()).toEqual([])
  closing.resolve(failure('termination refused'))
  await expect.poll(() => service.closeFailures.getSnapshot().length).toBe(1)
  const failed = service.closeFailures.getSnapshot()[0]!
  service.retryClose(failed.id)
  service.retryClose(failed.id)
  await expect.poll(() => service.closeFailures.getSnapshot()).toEqual([])
  expect(service.view(sessionId, 'tab', 'tab')).toBe(replacement)
  await expect.poll(() => new TerminalCloseRequests().pending()).toEqual([])
})

it('closes an inactive restored tab by tab identity and retries saved close requests after reload', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  first.service.close(sessionId, 'inactive', 'inactive', 'inactive' as WebTerminalId)
  await expect.poll(() => vi.mocked(h.remote.close).mock.calls.length).toBe(1)
  expect(h.remote.close).toHaveBeenCalledWith(sessionId, 'inactive')
  await first.dispose()
  const pending = new TerminalCloseRequests()
  pending.save({ sessionId, id: 'second' as WebTerminalId, title: 'Second' })
  await h.service()
  await expect.poll(() => vi.mocked(h.remote.close).mock.calls.length).toBe(2)
  expect(h.remote.close).toHaveBeenCalledWith(sessionId, 'second')
  await expect.poll(() => new TerminalCloseRequests().pending()).toEqual([])
})

it('keeps concurrent windows close requests independent and removes only the settled request', () => {
  storage()
  const a = new TerminalCloseRequests()
  const b = new TerminalCloseRequests()
  a.save({ sessionId, id: 'a' as WebTerminalId, title: 'A' })
  b.save({ sessionId, id: 'b' as WebTerminalId, title: 'B' })
  expect(new TerminalCloseRequests().pending().map(request => request.id)).toEqual(['a', 'b'])
  a.remove('a' as WebTerminalId)
  expect(new TerminalCloseRequests().pending().map(request => request.id)).toEqual(['b'])
})

it('recovers Host terminals by Session while excluding held, pending-close, and already-closed identities', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  const held = service.view(sessionId, 'held', 'held')
  await held.refresh()
  const closing = service.view(sessionId, 'closing', 'closing')
  await closing.refresh()
  const done = service.view(sessionId, 'closed', 'closed')
  await done.refresh()
  const unheld: WebTerminalInfo = { ...info, id: 'unheld' as WebTerminalId }
  const pending = Promise.withResolvers<RemoteResult<void>>()
  vi.mocked(h.remote.close).mockReturnValueOnce(pending.promise)
  service.close(sessionId, 'closing', 'closing')
  service.close(sessionId, 'closed', 'closed')
  await expect.poll(() => new TerminalCloseRequests().pending().length).toBe(1)
  vi.mocked(h.remote.list).mockResolvedValue(success([
    { ...info, id: held.id }, { ...info, id: closing.id }, { ...info, id: done.id }, unheld,
  ]))
  expect(await service.recover(sessionId)).toEqual([unheld])
  expect(h.remote.list).toHaveBeenLastCalledWith(sessionId)
  const otherSession = 'other-session' as SessionId
  vi.mocked(h.remote.list).mockResolvedValueOnce(success([info]))
  expect(await service.recover(otherSession)).toEqual([info])
  pending.resolve(success(undefined))
  await expect.poll(() => new TerminalCloseRequests().pending()).toEqual([])
  expect(await service.recover(sessionId)).toEqual([unheld])
})

it('queries current held views after a slow recovery response and reports discovery errors', async () => {
  const h = fixture()
  const { service } = await h.service()
  const listed = Promise.withResolvers<RemoteResult<WebTerminalInfo[]>>()
  vi.mocked(h.remote.list).mockReturnValueOnce(listed.promise)
  const recovering = service.recover(sessionId)
  const model = service.view(sessionId, 'recovered', 'recovered', info.id)
  const loading = model.refresh()
  try { expect(h.remote.list).toHaveBeenCalledOnce() }
  finally { listed.resolve(success([info])); await loading }
  expect(await recovering).toEqual([])
  expect(service.view(sessionId, 'recovered', 'recovered', info.id)).toBe(model)
  expect(model.id).toBe(info.id)
  vi.mocked(h.remote.list).mockResolvedValueOnce(failure('Session unavailable'))
  await expect(service.recover(sessionId, true)).rejects.toThrow('Session unavailable')
})

it('ignores an unknown tab and retries only saved close requests', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  service.close(sessionId, 'unknown', 'unknown')
  service.retryClose('unknown' as WebTerminalId)
  expect(h.remote.close).not.toHaveBeenCalled()
  expect(new TerminalCloseRequests().pending()).toEqual([])
})

it('retains an inactive close failure with its tab title until retry succeeds', async () => {
  const data = storage()
  const h = fixture()
  const { service } = await h.service()
  vi.mocked(h.remote.close).mockResolvedValueOnce(failure('Host refused cleanup'))
  service.close(sessionId, 'Build', 'Build', info.id)
  expect(data.has(`dsh.terminal.close.v1.${info.id}`)).toBe(true)
  await expect.poll(() => service.closeFailures.getSnapshot()).toEqual([{ id: info.id, title: 'Build', message: 'Host refused cleanup' }])
  vi.mocked(h.remote.list).mockResolvedValueOnce(success([info]))
  expect(await service.recover(sessionId)).toEqual([])
  const pending = Promise.withResolvers<RemoteResult<void>>()
  vi.mocked(h.remote.close).mockReturnValueOnce(pending.promise)
  service.retryClose(info.id)
  service.retryClose(info.id)
  expect(service.closeFailures.getSnapshot()).toEqual([])
  expect(h.remote.close).toHaveBeenCalledTimes(2)
  pending.resolve(success(undefined))
  await expect.poll(() => data.size).toBe(0)
})

it('preserves a close failure from a non-Error rejection', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  vi.mocked(h.remote.close).mockRejectedValueOnce('carrier closed')
  service.close(sessionId, 'Build', 'Build', info.id)
  await expect.poll(() => service.closeFailures.getSnapshot()).toEqual([{ id: info.id, title: 'Build', message: 'carrier closed' }])
})

it('waits for pending cleanup during service disposal without publishing a late failure', async () => {
  storage()
  const h = fixture()
  const { service, dispose } = await h.service()
  const pending = Promise.withResolvers<RemoteResult<void>>()
  vi.mocked(h.remote.close).mockReturnValueOnce(pending.promise)
  service.close(sessionId, 'Build', 'Build', info.id)
  let finished = false
  const disposing = dispose().then(() => { finished = true })
  expect(finished).toBe(false)
  pending.resolve(failure('transport is stopping'))
  await disposing
  expect(service.closeFailures.getSnapshot()).toEqual([])
  expect(new TerminalCloseRequests().pending()).toEqual([{ sessionId, id: info.id, title: 'Build' }])
  service.retryClose(info.id)
  expect(h.remote.close).toHaveBeenCalledOnce()
})

it('persists occurrence identities before allocation and removes them on close without saving process output', async () => {
  const data = storage()
  const h = fixture()
  const { service } = await h.service()
  const model = service.view(sessionId, 'new-tab', 'new-tab')
  const key = 'dsh.terminal.binding.v1.' + JSON.stringify([sessionId, 'new-tab'])
  expect(JSON.parse(data.get(key)!)).toBe(model.id)
  await model.refresh()
  expect(model.id).toMatch(/^[0-9a-f-]{36}$/)
  expect([...data.keys()]).toEqual([key, 'dsh.terminal.shell'])
  const pending = Promise.withResolvers<RemoteResult<void>>()
  vi.mocked(h.remote.close).mockReturnValueOnce(pending.promise)
  service.close(sessionId, 'new-tab', 'new-tab')
  const request = { sessionId, id: model.id, title: info.title }
  expect(data.has(key)).toBe(false)
  expect(data.get(`dsh.terminal.close.v1.${model.id}`)).toBe(JSON.stringify(request))
  pending.resolve(success(undefined))
  await expect.poll(() => [...data.keys()]).toEqual(['dsh.terminal.shell'])
})

it('restores the same terminal in the same occurrence after reload without opening a recovery duplicate', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  const original = first.service.view(sessionId, 'tab', 'tab')
  await original.refresh()
  await first.dispose()
  vi.mocked(h.remote.list).mockResolvedValue(success([{ ...info, id: original.id }]))
  const second = await h.service()
  const restored = second.service.view(sessionId, 'tab', 'tab')
  expect(await second.service.recover(sessionId)).toEqual([])
  restored.mount()
  await restored.refresh()
  expect(restored.id).toBe(original.id)
  expect(h.remote.create).toHaveBeenCalledOnce()
  await expect.poll(() => restored.state.getSnapshot().render?.frame).toMatchObject({ type: 'snapshot', writable: true, screen: 'retained' })
})

it('offers retained processes when their saved occurrence is absent from the restored layout', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  const original = first.service.view(sessionId, 'lost-tab', 'lost-tab')
  await original.refresh()
  await first.dispose()
  const retained = { ...info, id: original.id }
  vi.mocked(h.remote.list).mockResolvedValue(success([retained]))
  const second = await h.service()
  expect(await second.service.recover(sessionId)).toEqual([retained])
})

it('keeps identical occurrence keys in different Sessions independent across reload', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  const a = first.service.view(sessionId, 'tab', 'tab')
  const other = 'other' as SessionId
  const b = first.service.view(other, 'tab', 'tab')
  await Promise.all([a.refresh(), b.refresh()])
  expect(a.id).not.toBe(b.id)
  await first.dispose()
  const second = await h.service()
  expect(second.service.view(sessionId, 'tab', 'tab').id).toBe(a.id)
  expect(second.service.view(other, 'tab', 'tab').id).toBe(b.id)
})

it('closes a saved inactive occurrence without mounting a view after reload', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  const original = first.service.view(sessionId, 'tab', 'tab')
  await original.refresh()
  await first.dispose()
  const second = await h.service()
  second.service.close(sessionId, 'tab', 'tab')
  await expect.poll(() => h.remote.close).toHaveBeenCalledWith(sessionId, original.id)
  expect(h.remote.create).toHaveBeenCalledOnce()
})

it('reports a missing saved terminal after reload and never starts a replacement shell', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  const original = first.service.view(sessionId, 'tab', 'tab')
  await original.refresh()
  await first.dispose()
  const second = await h.service()
  const restored = second.service.view(sessionId, 'tab', 'tab')
  await restored.refresh()
  expect(restored.state.getSnapshot()).toMatchObject({ phase: 'failed', issue: 'missingTerminal' })
  await restored.refresh()
  expect(h.remote.create).toHaveBeenCalledOnce()
})

it.each(['{broken', 'null', '{}', '[{}]', '{"sessionId":"s","id":"bad/id","title":"x"}', '{"sessionId":"s","id":"different","title":"x"}'])('discards malformed saved cleanup: %s', (raw) => {
  const data = storage()
  data.set('dsh.terminal.close.v1.terminal', raw)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(new TerminalCloseRequests().pending()).toEqual([])
  expect(error).toHaveBeenCalledOnce()
})

it('skips unrelated storage and cleanup keys removed during enumeration', () => {
  const getItem = vi.fn(() => null)
  vi.stubGlobal('localStorage', {
    length: 3,
    key: (index: number) => ['unrelated', 'dsh.terminal.close.v1.gone', null][index],
    getItem,
  })
  expect(new TerminalCloseRequests().pending()).toEqual([])
  expect(getItem).toHaveBeenCalledExactlyOnceWith('dsh.terminal.close.v1.gone')
})

it('keeps close requests usable without browser storage', () => {
  vi.stubGlobal('localStorage', undefined)
  const requests = new TerminalCloseRequests()
  requests.save({ sessionId, id: info.id, title: 'Build' })
  expect(requests.pending()).toEqual([{ sessionId, id: info.id, title: 'Build' }])
  requests.remove(info.id)
  expect(requests.pending()).toEqual([])
})

it('keeps cleanup usable in memory when storage access itself is denied', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('localStorage', undefined)
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('storage denied') } })
  const requests = new TerminalCloseRequests()
  requests.save({ sessionId, id: info.id, title: 'Build' })
  expect(requests.pending()).toHaveLength(1)
  requests.remove(info.id)
  expect(requests.pending()).toEqual([])
  expect(error).toHaveBeenCalledTimes(3)
})

it.each(['saved', 'view'] as const)('clears a %s close request after the Host confirms that its Session does not exist', async (source) => {
  const data = storage()
  const h = fixture()
  const requests = new TerminalCloseRequests()
  if (source === 'saved') requests.save({ sessionId, id: info.id, title: 'Build' })
  vi.mocked(h.remote.close).mockResolvedValue({ ok: false, error: new RemoteError('session/not-found', 'Deleted Session', { sessionId }) })
  const { service, dispose } = await h.service()
  if (source === 'view') {
    const view = service.view(sessionId, 'tab', 'tab')
    await view.refresh()
    service.close(sessionId, 'tab', 'tab')
  }
  await expect.poll(() => vi.mocked(h.remote.close).mock.calls.length).toBe(1)
  await dispose()
  expect([...data.entries()]).toEqual(source === 'view'
    ? [['dsh.terminal.shell', info.shell.path]] : [])
  expect(service.closeFailures.getSnapshot()).toEqual([])
  expect(new TerminalCloseRequests().pending()).toEqual([])
  await h.service()
  expect(h.remote.close).toHaveBeenCalledOnce()
})

it('waits for both active and detached stream finalizers during plugin disposal without closing Host processes', async () => {
  const h = fixture()
  const { service, dispose } = await h.service()
  const started = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
  const release = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
  const finished = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
  cleanups.push(() => { for (const barrier of release) barrier.resolve(undefined) })
  let index = 0
  vi.mocked(h.remote.attach).mockImplementation(streamMethod<TerminalRemote['attach']>(async function* (_session, id, signal) {
    const current = index++
    try {
      yield { type: 'snapshot', writable: true, sequence: 0, screen: 'screen', info: { ...info, id } }
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => { resolve() }, { once: true })
      })
    } finally {
      started[current]!.resolve(undefined)
      await release[current]!.promise
      finished[current]!.resolve(undefined)
    }
  }))
  const model = service.view(sessionId, 'tab', 'tab')
  model.mount()
  await model.refresh()
  await expect.poll(() => model.state.getSnapshot().writable).toBe(true)
  model.connect()
  await started[0]!.promise
  await expect.poll(() => model.state.getSnapshot().writable).toBe(true)
  let disposed = false
  const disposing = dispose().then(() => { disposed = true })
  await started[1]!.promise
  release[1]!.resolve(undefined)
  await finished[1]!.promise
  // Drain runnable disposal continuations; only the held old finalizer may keep teardown pending.
  await setImmediate()
  expect(disposed).toBe(false)
  release[0]!.resolve(undefined)
  await disposing
  expect(disposed).toBe(true)
  expect(h.remote.close).not.toHaveBeenCalled()
})

it('discovers menu choices without creating a process and remembers a choice before opening its tab', async () => {
  const data = storage()
  const h = fixture()
  const alternate = { name: 'bash', path: '/bin/bash', args: ['-i'] }
  vi.mocked(h.remote.shells).mockResolvedValue(success([info.shell, alternate]))
  const { service } = await h.service()
  expect(await service.launchShells(sessionId, new AbortController().signal)).toEqual({
    shells: [info.shell, alternate], selectedShell: info.shell.path,
  })
  service.selectShell(alternate.path)
  expect(data.get('dsh.terminal.shell')).toBe(alternate.path)
  expect(h.remote.create).not.toHaveBeenCalled()
  expect((await service.launchShells(sessionId, new AbortController().signal)).selectedShell).toBe(alternate.path)
  const model = service.view(sessionId, 'chosen', 'chosen', undefined, alternate.path)
  await model.refresh()
  expect(h.remote.create).toHaveBeenLastCalledWith(
    sessionId, expect.objectContaining({ shellPath: alternate.path }), expect.any(AbortSignal),
  )
  expect(h.remote.shells).toHaveBeenCalledTimes(2)
  await h.view().refresh()
  expect(h.remote.create).toHaveBeenLastCalledWith(
    sessionId, expect.objectContaining({ shellPath: alternate.path }), expect.any(AbortSignal),
  )
  vi.mocked(h.remote.shells).mockResolvedValue(success([info.shell]))
  await h.view().refresh()
  expect(h.remote.create).toHaveBeenLastCalledWith(
    sessionId, expect.objectContaining({ shellPath: info.shell.path }), expect.any(AbortSignal),
  )
  vi.mocked(h.remote.shells).mockResolvedValueOnce(failure('host offline'))
  await expect(service.launchShells(sessionId, new AbortController().signal)).rejects.toThrow('host offline')
  vi.mocked(h.remote.shells).mockResolvedValue(success([]))
  expect((await service.launchShells(sessionId, new AbortController().signal)).selectedShell).toBeUndefined()
  await h.view().refresh()
  expect(vi.mocked(h.remote.create).mock.calls.at(-1)?.[1]).not.toHaveProperty('shellPath')
})

it('retains the last selection across a failed automatic launch', async () => {
  const data = storage()
  const h = fixture()
  vi.mocked(h.remote.create).mockResolvedValueOnce(failure('shell disappeared'))
  const model = h.view()
  await model.refresh()
  expect(data.get('dsh.terminal.shell')).toBe(info.shell.path)
  expect(model.state.getSnapshot().error).toBe('shell disappeared')
  await model.refresh()
  expect(h.remote.create).toHaveBeenCalledTimes(2)
  await model.close()
  await model.refresh()
  expect(h.remote.create).toHaveBeenCalledTimes(2)
})

it('keeps launch usable when browser storage is denied and stops late shell discovery after close', async () => {
  vi.stubGlobal('localStorage', undefined)
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied') } })
  const h = fixture()
  const model = h.view()
  await model.refresh()
  expect(model.state.getSnapshot().info).toBeDefined()
  const delayed = h.view()
  const shells = Promise.withResolvers<Awaited<ReturnType<TerminalRemote['shells']>>>()
  vi.mocked(h.remote.shells).mockReturnValueOnce(shells.promise)
  const loading = delayed.refresh()
  await expect.poll(() => h.remote.shells).toHaveBeenCalledTimes(2)
  await delayed.close()
  shells.resolve(success([info.shell]))
  await loading
  expect(delayed.state.getSnapshot().phase).toBe('closed')
  expect(h.remote.create).toHaveBeenCalledOnce()
})

it('retains only open saved occurrences across inactive Sessions and deduplicates their Host identities', async () => {
  storage()
  const otherSession = 'dormant-session' as SessionId
  const otherId = 'other-terminal' as WebTerminalId
  const bindings = new TerminalBindings()
  bindings.set(sessionId, 'a', info.id)
  bindings.set(sessionId, 'duplicate', info.id)
  bindings.set(sessionId, 'stale', 'orphan' as WebTerminalId)
  bindings.set(otherSession, 'b', otherId)
  const h = fixture()
  const { service } = await h.service()
  service.retainTabs([{ sessionId, tabId: 'a', contentId: 'a' }, { sessionId, tabId: 'duplicate', contentId: 'duplicate' }, { sessionId: otherSession, tabId: 'b', contentId: 'b' }])
  await expect.poll(() => h.remote.retain).toHaveBeenCalledTimes(2)
  expect(h.remote.environment).not.toHaveBeenCalled()
  expect(h.remote.create).not.toHaveBeenCalled()
  expect(h.remote.list).not.toHaveBeenCalled()
  expect(h.remote.attach).not.toHaveBeenCalled()
  const calls = vi.mocked(h.remote.retain).mock.calls
  service.retainTabs([{ sessionId: otherSession, tabId: 'b', contentId: 'b' }])
  await expect.poll(() => calls.find(call => call[0] === sessionId)?.[2]?.aborted).toBe(true)
  expect(calls.find(call => call[0] === otherSession)?.[2]?.aborted).toBe(false)
  service.retainTabs([])
  await expect.poll(() => calls.every(call => call[2]?.aborted)).toBe(true)
})

it('waits for the window hold acknowledgement before restoring an output attachment', async () => {
  storage()
  new TerminalBindings().set(sessionId, 'restored', info.id)
  const h = fixture()
  vi.mocked(h.remote.list).mockResolvedValue(success([info]))
  const acknowledge = Promise.withResolvers<undefined>()
  vi.mocked(h.remote.retain).mockImplementation(streamMethod<TerminalRemote['retain']>(async function* (_session, _id, signal) {
    await acknowledge.promise
    yield { type: 'retained' }
    await new Promise<void>((resolve) => {
      if (signal?.aborted) resolve()
      else signal?.addEventListener('abort', () => { resolve() }, { once: true })
    })
  }))
  const { service } = await h.service()
  service.retainTabs([{ sessionId, tabId: 'restored', contentId: 'restored' }])
  const model = service.view(sessionId, 'restored', 'restored')
  model.mount()
  await model.refresh()
  expect(h.remote.attach).not.toHaveBeenCalled()
  acknowledge.resolve(undefined)
  await expect.poll(() => model.state.getSnapshot().writable).toBe(true)
  expect(h.remote.retain).toHaveBeenCalledOnce()
  expect(h.remote.create).not.toHaveBeenCalled()
})

it('shows a missing terminal when retention loses the race to Host cleanup, without allocating a replacement', async () => {
  storage()
  new TerminalBindings().set(sessionId, 'restored', info.id)
  const h = fixture()
  vi.mocked(h.remote.list).mockResolvedValue(success([info]))
  vi.mocked(h.remote.retain).mockImplementation(() => { throw new RemoteError('terminal/unavailable', 'gone', {}) })
  const { service } = await h.service()
  service.retainTabs([{ sessionId, tabId: 'restored', contentId: 'restored' }])
  const model = service.view(sessionId, 'restored', 'restored')
  model.mount()
  await expect.poll(() => model.state.getSnapshot().issue).toBe('missingTerminal')
  expect(h.remote.attach).not.toHaveBeenCalled()
  expect(h.remote.create).not.toHaveBeenCalled()
})

it('ignores late inventory after disposal and excludes missing bindings and saved close requests', async () => {
  storage()
  new TerminalBindings().set(sessionId, 'closing', info.id)
  new TerminalCloseRequests().save({ sessionId, id: info.id, title: 'Closing' })
  const h = fixture()
  const { service, dispose } = await h.service()
  service.retainTabs([{ sessionId, tabId: 'missing', contentId: 'missing' }, { sessionId, tabId: 'closing', contentId: 'closing' }])
  expect(h.remote.retain).not.toHaveBeenCalled()
  await dispose()
  service.retainTabs([{ sessionId, tabId: 'closing', contentId: 'closing' }])
  expect(h.remote.retain).not.toHaveBeenCalled()
})

it('keeps other holds usable when releasing one transport fails', async () => {
  storage()
  new TerminalBindings().set(sessionId, 'a', info.id)
  const h = fixture()
  const { service } = await h.service()
  service.retainTabs([{ sessionId, tabId: 'a', contentId: 'a' }])
  await expect.poll(() => h.remote.retain).toHaveBeenCalledOnce()
  const { TerminalWindowHold } = await import('../src/client/retention.ts')
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the real disposer while injecting one failure after it settles.
  const original = TerminalWindowHold.prototype.dispose
  const failure = vi.spyOn(TerminalWindowHold.prototype, 'dispose')
  failure.mockImplementationOnce(async function (this: InstanceType<typeof TerminalWindowHold>) {
    await original.call(this)
    throw new Error('transport close failed')
  })
  service.retainTabs([])
  await expect.poll(() => failure).toHaveBeenCalledOnce()
  await setImmediate()
  failure.mockRestore()
  service.retainTabs([{ sessionId, tabId: 'a', contentId: 'a' }])
  await expect.poll(() => h.remote.retain).toHaveBeenCalledTimes(2)
})

it('ignores a delayed retention failure after the restored view was disposed', async () => {
  const h = fixture()
  vi.mocked(h.remote.list).mockResolvedValue(success([info]))
  const retained = Promise.withResolvers<undefined>()
  const gateway: Pick<ClientRemote, '$stream'> = { $stream: options => new RemoteStream({ generation: createSnapshotStore(undefined) }, options) }
  const inventory = new TerminalInventory(() => h.remote.list(sessionId))
  cleanups.push(() => inventory.dispose())
  const model = new TerminalView(sessionId, h.remote, gateway, inventory, info.id, false, undefined, () => retained.promise)
  cleanups.push(() => model.dispose())
  await model.refresh()
  await model.dispose()
  const snapshot = model.state.getSnapshot()
  retained.reject(new Error('late hold rejection'))
  await setImmediate()
  expect(model.state.getSnapshot()).toBe(snapshot)
})

it('keeps new terminals with colliding layout-local tab ids independent across shared-storage windows', async () => {
  storage()
  const h = fixture()
  const first = await h.service()
  const second = await h.service()
  const a = first.service.view(sessionId, 'tab2', 'sidebar://terminal/a')
  await a.refresh()
  const b = second.service.view(sessionId, 'tab2', 'sidebar://terminal/b')
  await b.refresh()
  expect(a.id).not.toBe(b.id)
  expect(h.remote.create).toHaveBeenCalledTimes(2)
  first.service.close(sessionId, 'tab2', 'sidebar://terminal/a')
  await expect.poll(() => new TerminalCloseRequests().pending()).toEqual([])
  expect(h.remote.close).toHaveBeenCalledWith(sessionId, a.id)
  expect(h.remote.close).not.toHaveBeenCalledWith(sessionId, b.id)
  await second.dispose()
  vi.mocked(h.remote.list).mockResolvedValue(success([{ ...info, id: b.id }]))
  const reloaded = await h.service()
  const restored = reloaded.service.view(sessionId, 'tab2', 'sidebar://terminal/b')
  await restored.refresh()
  expect(restored.id).toBe(b.id)
  expect(h.remote.create).toHaveBeenCalledTimes(2)
})

it('applies each whole roster to a loaded Session list before watchers run, adding and dropping terminals', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  vi.mocked(h.remote.list).mockResolvedValue(success([info]))
  expect(await service.recover(sessionId)).toEqual([info])
  const agentTerminal: WebTerminalInfo = { ...info, id: 'agent-terminal' as WebTerminalId, origin: 'agent', control: 'agent', sandboxMode: 'workspace-write' }
  h.rosterFrames.push([info, agentTerminal])
  const seen = vi.fn()
  const release = service.watch(sessionId, seen)
  await expect.poll(() => seen.mock.calls.length).toBe(1)
  expect(seen).toHaveBeenCalledWith([info, agentTerminal])
  expect(await service.recover(sessionId)).toEqual([info, agentTerminal])
  expect(h.remote.list).toHaveBeenCalledOnce()
  release()
  h.rosterFrames.splice(0, 1, [info])
  const released = service.watch(sessionId, seen)
  await expect.poll(() => seen.mock.calls.length).toBe(2)
  expect(await service.recover(sessionId)).toEqual([info])
  released()
})

it('treats bound, viewed and closing terminals as represented in this window', async () => {
  storage()
  const h = fixture()
  const { service } = await h.service()
  const agentId = 'agent-terminal' as WebTerminalId
  expect(service.isRepresented(sessionId, agentId)).toBe(false)
  expect(service.boundTerminal(sessionId, 'sidebar://terminal/new')).toBeUndefined()
  service.bind(sessionId, 'sidebar://terminal/new', agentId)
  expect(service.isRepresented(sessionId, agentId)).toBe(true)
  expect(service.boundTerminal(sessionId, 'sidebar://terminal/new')).toBe(agentId)
  service.view(sessionId, 'viewed', 'sidebar://terminal/viewed', 'viewed-terminal' as WebTerminalId)
  expect(service.isRepresented(sessionId, 'viewed-terminal' as WebTerminalId)).toBe(true)
  service.retainTabs([{ sessionId, tabId: 'restored', contentId: 'sidebar://terminal/restored' }])
  expect(service.isRepresented(sessionId, 'restored-terminal' as WebTerminalId)).toBe(false)
  service.close(sessionId, 'viewed', 'sidebar://terminal/viewed')
  expect(service.isRepresented(sessionId, 'viewed-terminal' as WebTerminalId)).toBe(true)
})

it('logs a failed roster stream', async () => {
  storage()
  const h = fixture()
  vi.mocked(h.remote.watch).mockImplementationOnce(streamMethod<TerminalRemote['watch']>(async function* () {
    yield* []
    throw new Error('roster unavailable')
  }))
  const { service, ctx } = await h.service()
  const warn = vi.spyOn(ctx.logger, 'warn')
  service.watch(sessionId, vi.fn())
  await expect.poll(() => warn.mock.calls.length).toBe(1)
  expect(warn).toHaveBeenCalledWith('Terminal roster failed', expect.objectContaining({ message: 'roster unavailable' }))
})

it('reopens a failed roster stream when the connection resets', async () => {
  storage()
  const h = fixture()
  vi.mocked(h.remote.watch).mockImplementationOnce(streamMethod<TerminalRemote['watch']>(async function* () {
    yield* []
    throw new Error('roster unavailable')
  }))
  const agentTerminal: WebTerminalInfo = { ...info, id: 'agent-terminal' as WebTerminalId, origin: 'agent', control: 'agent' }
  h.rosterFrames.push([agentTerminal])
  const { service, ctx } = await h.service()
  const warn = vi.spyOn(ctx.logger, 'warn')
  const seen = vi.fn()
  service.watch(sessionId, seen)
  await expect.poll(() => warn.mock.calls.length).toBe(1)
  ctx.emit('connection/reset')
  await expect.poll(() => seen.mock.calls.length).toBe(1)
  expect(seen).toHaveBeenCalledWith([agentTerminal])
  expect(h.remote.watch).toHaveBeenCalledTimes(2)
})
