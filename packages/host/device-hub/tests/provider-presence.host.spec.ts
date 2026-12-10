/** Independent provider streams on real device bindings and Cordis scopes. */
import { once } from 'node:events'
import type { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { fixture, gateway, reportProfile } from './host-fixture.ts'

function frame(status: string) {
  const observed = Promise.withResolvers<undefined>()
  const advance = new AbortController()
  async function* open(signal: AbortSignal) {
    yield status
    observed.resolve(undefined)
    const end = AbortSignal.any([signal, advance.signal])
    if (!end.aborted) await once(end, 'abort')
  }
  return {
    observed: observed.promise,
    advance: () => { advance.abort() },
    open,
  }
}

it('reports independent SSH sessions beside Gateway presence and retains a stream ID across updates', async () => {
  const { ctx, hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const browser = gateway(ctx, peer)
  await browser.next()
  const first = frame('authenticating')
  const next = frame('reconnecting')
  const other = frame('ready')
  const close = hub.registerPresence(peer, 'example/ssh', async function* (signal) {
    yield* first.open(signal)
    if (!signal.aborted) yield* next.open(signal)
  })
  const closeOther = hub.registerPresence(peer, 'example/ssh', other.open)
  await Promise.all([first.observed, other.observed])
  const before = hub.lookup(peer)!.states
  const ssh = before.filter(state => 'streamId' in state)
  const firstId = ssh.find(state => state.status === 'authenticating')?.streamId
  const otherId = ssh.find(state => state.status === 'ready')?.streamId
  expect(typeof firstId).toBe('string')
  expect(typeof otherId).toBe('string')
  expect(firstId).not.toEqual(otherId)
  expect(before).toContainEqual({ source: 'dsh/gateway', status: 'live' })
  first.advance()
  await next.observed
  expect(hub.lookup(peer)!.states).toContainEqual({ source: 'example/ssh', status: 'reconnecting', streamId: firstId })
  expect(before).toContainEqual({ source: 'example/ssh', status: 'authenticating', streamId: firstId })
  await browser.return?.()
  await closeOther()
  expect(hub.lookup(peer)!.states).toHaveLength(2)
  expect(hub.lookup(peer)!.states).toContainEqual({ source: 'dsh/gateway', status: 'disconnected' })
  await close()
  expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/gateway', status: 'disconnected' }])
})

it('rejects unbound and built-in sources before invoking a provider', async () => {
  const { hub, peer, device } = await fixture()
  const open = vi.fn(frame('ready').open)
  expect(() => hub.registerPresence(peer, 'example/ssh', open)).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_UNBOUND' }))
  hub.bind(peer, device)
  for (const source of ['dsh/gateway', 'dsh/admission']) {
    expect(() => hub.registerPresence(peer, source, open)).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_RESERVED_SOURCE' }))
  }
  expect(open).not.toHaveBeenCalled()
})

it('observes an SSH connection closing immediately after registration returns', async () => {
  const { hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const connection = new EventTarget()
  const reconnecting = frame('reconnecting')
  const open = vi.fn(async function* (signal: AbortSignal) {
    await once(connection, 'close', { signal })
    yield* reconnecting.open(signal)
  })
  const stop = hub.registerPresence(peer, 'example/ssh', open)
  connection.dispatchEvent(new Event('close'))
  await vi.waitFor(() => {
    expect(hub.lookup(peer)!.states).toMatchObject([{ source: 'example/ssh', status: 'reconnecting' }])
  })
  expect(open).toHaveBeenCalledOnce()
  await stop()
  expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/admission', status: 'preparing' }])
})

it.each(['end', 'throw'] as const)('withdraws a provider state on stream %s', async (ending) => {
  const { ctx, hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warning.mockRestore() })
  const ready = frame('ready')
  const failure = new Error('SSH session lost')
  hub.registerPresence(peer, 'example/ssh', async function* (signal) {
    yield* ready.open(signal)
    if (ending === 'throw') throw failure
  })
  await ready.observed
  expect(hub.lookup(peer)!.states).toMatchObject([{ source: 'example/ssh', status: 'ready' }])
  ready.advance()
  await vi.waitFor(() => { expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/admission', status: 'preparing' }]) })
  if (ending === 'throw') expect(warning.mock.calls.flat()).toContain(failure)
  else expect(warning).not.toHaveBeenCalled()
})

it('keeps an unpublished source off the row and ignores late frames after rebind', async () => {
  const { hub, peer, device } = await fixture()
  const unbind = hub.bind(peer, device)
  const source = Promise.withResolvers<AbortSignal>()
  const resume = Promise.withResolvers<undefined>()
  const stop = hub.registerPresence(peer, 'example/ssh', async function* (signal) {
    source.resolve(signal)
    await resume.promise
    yield 'late'
  })
  try {
    const signal = await source.promise
    expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/admission', status: 'preparing' }])
    unbind()
    expect(signal.aborted).toBe(true)
    hub.bind(peer, { ...device, id: newDeviceId() })
    const current = frame('reconnecting')
    hub.registerPresence(peer, 'example/ssh', current.open)
    await current.observed
    resume.resolve(undefined)
    await stop()
    expect(hub.lookup(peer)!.states).toMatchObject([{ source: 'example/ssh', status: 'reconnecting' }])
  } finally { resume.resolve(undefined) }
})

it('withdraws immediately and lets repeated disposal wait for asynchronous provider cleanup', async () => {
  const { ctx, hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warning.mockRestore() })
  const ready = frame('ready')
  const closing = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const stop = hub.registerPresence(peer, 'example/ssh', async function* (signal) {
    yield* ready.open(signal)
    closing.resolve(undefined)
    await finish.promise
    signal.throwIfAborted()
  })
  await ready.observed
  const disposed = stop()
  const settled = vi.fn()
  const disposing = Promise.resolve(stop()).then(settled)
  try {
    await closing.promise
    expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/admission', status: 'preparing' }])
    expect(settled).not.toHaveBeenCalled()
  } finally { finish.resolve(undefined) }
  await Promise.all([disposed, disposing])
  expect(warning).not.toHaveBeenCalled()

  const immediate = hub.registerPresence(peer, 'example/ssh', frame('ready').open)
  await immediate()
  expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/admission', status: 'preparing' }])
})

it.each(['provider', 'peer', 'hub'] as const)('aborts a provider stream on %s disposal', async (owner) => {
  const { ctx, hub, peer, device, fiber } = await fixture()
  hub.bind(peer, device)
  const ready = frame('ready')
  const closed = Promise.withResolvers<boolean>()
  const provider = ctx.plugin({
    inject: ['deviceHub'],
    apply(scope: Context) {
      scope.deviceHub.registerPresence(peer, 'example/ssh', async function* (signal) {
        try { yield* ready.open(signal) } finally { closed.resolve(signal.aborted) }
      })
    },
  })
  await provider.await()
  await ready.observed
  if (owner === 'provider') await provider.dispose()
  if (owner === 'peer') await peer.dispose()
  if (owner === 'hub') await fiber.dispose()
  expect(await closed.promise).toBe(true)
  if (owner === 'provider') expect(hub.lookup(peer)!.states).toEqual([{ source: 'dsh/admission', status: 'preparing' }])
})

it('moves the provider stream with its Peer when the browser reports its profile', async () => {
  const { ctx, hub, device } = await fixture()
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(peer, device)
  const active = frame('ready')
  hub.registerPresence(peer, 'example/ssh', active.open)
  await active.observed
  const before = hub.lookup(peer)!
  expect(before.id).toBe(device.id)
  const key = newDeviceId()
  const browser = gateway(ctx, peer)
  await browser.next()
  await reportProfile(ctx, peer, key)
  const after = hub.lookup(peer)!
  expect(after.id).toBe(browserProfileId(key))
  expect(after.states).toContainEqual(before.states[0])
  expect(after.states).toContainEqual({ source: 'dsh/gateway', status: 'live' })
  await browser.return?.()
})
