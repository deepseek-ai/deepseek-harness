/** Device lifecycle subscriptions through Host plugin scopes. */
import { once } from 'node:events'
import type { DeviceInfo, DeviceLifecycleEvent } from '@deepseek-ai/dsh-device-hub/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { fixture, gateway, reportProfile } from './host-fixture.ts'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceAttributeMap {
    'lifecycle/tags': string[]
  }
}

const empty = { type: 'snapshot', devices: [], bindings: [] }

it('delivers the current devices and all bindings before changes made by a snapshot listener', async () => {
  const { ctx, hub, peer, device } = await fixture()
  const pending = { ...device, id: newDeviceId() }
  const second = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.pending(pending)
  hub.bind(peer, device)
  hub.bind(second, device)
  const writer = hub.registerAttribute('lifecycle/tags')
  const withdrawn = { ...device, id: newDeviceId() }
  const withdraw = hub.pending(withdrawn)
  const seen: DeviceLifecycleEvent[] = []
  hub.observeLifecycle((event) => {
    seen.push(event)
    if (event.type === 'snapshot') {
      writer.set(device.id, ['managed'])
      withdraw()
    }
  })
  const snapshot = seen[0]
  if (snapshot?.type !== 'snapshot') throw new Error('Expected initial directory snapshot')
  expect(snapshot.bindings).toHaveLength(2)
  expect(snapshot.bindings).toContainEqual({ deviceId: device.id, peerId: peer.id })
  expect(snapshot.bindings).toContainEqual({ deviceId: device.id, peerId: second.id })
  expect(new Set(snapshot.devices.map(row => row.id))).toEqual(new Set([pending.id, device.id, withdrawn.id]))
  expect(snapshot.devices.find(row => row.id === device.id)).not.toHaveProperty('attributes')
  expect(seen.slice(1)).toEqual([{ type: 'removed', deviceId: withdrawn.id }])
  const stream = gateway(ctx, peer)
  await stream.next()
  await stream.return?.()
  writer.delete(device.id)
  expect(seen).toHaveLength(2)
})

it('distinguishes creation, each Peer binding, final withdrawal and eviction', async () => {
  const { ctx, hub, peer, device } = await fixture(1)
  const backfill = { ...device, id: newDeviceId() }
  const second = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const events: DeviceLifecycleEvent[] = []
  hub.observeLifecycle((event) => { events.push(event) })
  const firstWithdraw = hub.pending(device)
  const secondWithdraw = hub.pending(device)
  const refused = hub.pending(backfill)
  firstWithdraw()
  refused()
  const release = hub.bind(peer, device)
  secondWithdraw()
  hub.pending(device)()
  const releaseOther = hub.bind(second, device)
  release()
  releaseOther()
  const releaseNext = hub.bind(peer, backfill)
  releaseNext()
  expect(events).toEqual([
    empty,
    { type: 'added', device: { ...device, states: [{ source: 'dsh/admission', status: 'pending' }] } },
    { type: 'bound', deviceId: device.id, peerId: peer.id },
    { type: 'bound', deviceId: device.id, peerId: second.id },
    { type: 'unbound', deviceId: device.id, peerId: peer.id },
    { type: 'unbound', deviceId: device.id, peerId: second.id },
    { type: 'added', device: { ...backfill, states: [{ source: 'dsh/admission', status: 'preparing' }] } },
    { type: 'bound', deviceId: backfill.id, peerId: peer.id },
    { type: 'unbound', deviceId: backfill.id, peerId: peer.id },
    { type: 'removed', deviceId: device.id },
  ])
})

it('delivers committed changes in order across reentrant updates and subscriptions', async () => {
  const { hub, peer, device } = await fixture()
  const another = { ...device, id: newDeviceId() }
  const late: DeviceLifecycleEvent[] = []
  const second: DeviceLifecycleEvent[] = []
  hub.observeLifecycle((event) => {
    if (event.type === 'added' && event.device.id === device.id) {
      hub.observeLifecycle((update) => { late.push(update) })
      hub.pending(another)
    }
  })
  hub.observeLifecycle((event) => { second.push(event) })
  hub.bind(peer, device)
  const preparing = { ...device, states: [{ source: 'dsh/admission', status: 'preparing' }] }
  const nested = { type: 'added', device: { ...another, states: [{ source: 'dsh/admission', status: 'pending' }] } }
  expect(second).toEqual([empty, { type: 'added', device: preparing }, { type: 'bound', deviceId: device.id, peerId: peer.id }, nested])
  expect(late).toEqual([{ type: 'snapshot', devices: [preparing], bindings: [{ deviceId: device.id, peerId: peer.id }] }, nested])
})

it.each([false, true])('identifies the same Peer under its profile with a shared provisional row=%s', async (shared) => {
  const { ctx, hub, device } = await fixture()
  const key = newDeviceId()
  const id = browserProfileId(key)!
  const create = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  if (shared) hub.bind(create(), { ...device, id })
  const peer = create()
  hub.bindLogin(peer, device)
  if (shared) hub.bindLogin(create(), device)
  const seen: DeviceLifecycleEvent[] = []
  let current: DeviceInfo | undefined
  hub.observeLifecycle((event) => {
    seen.push(event)
    if (event.type === 'added') current = hub.lookup(peer)
  })
  const browser = gateway(ctx, peer)
  await browser.next()
  await reportProfile(ctx, peer, key)
  const repeated = gateway(ctx, peer)
  await repeated.next()
  await reportProfile(ctx, peer, key)
  await repeated.return?.()
  await browser.return?.()
  const identified = { type: 'identified', previousId: device.id, deviceId: id, peerId: peer.id }
  if (!shared) expect(current).toMatchObject({ id, states: [{ source: 'dsh/gateway', status: 'live' }] })
  expect(seen.slice(1)).toEqual(shared ? [identified] : [
    { type: 'added', device: current },
    identified,
    { type: 'removed', deviceId: device.id },
  ])
  expect(hub.lookup(peer)?.id).toBe(id)
})

it('removes a provisional login when its last Peer leaves before browser presence', async () => {
  const { ctx, hub, device } = await fixture()
  const events: DeviceLifecycleEvent[] = []
  hub.observeLifecycle((event) => { events.push(event) })
  const login = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(login, device)
  await login.dispose()
  expect(events.slice(-2)).toEqual([{ type: 'unbound', deviceId: device.id, peerId: login.id }, { type: 'removed', deviceId: device.id }])
})

it('notifies a repeated browser binding once when its observer registers the same Peer', async () => {
  const { hub, peer, device } = await fixture()
  const seen: DeviceLifecycleEvent[] = []
  hub.observeLifecycle((event) => {
    seen.push(event)
    if (event.type === 'bound') hub.bindLogin(peer, device)
  })
  hub.bindLogin(peer, device)
  expect(seen.map(event => event.type)).toEqual(['snapshot', 'added', 'bound'])
})

it('finishes browser presence when an identification listener disposes its Peer', async () => {
  const { ctx, hub, device } = await fixture()
  const key = newDeviceId()
  const login = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(login, device)
  const seen: DeviceLifecycleEvent[] = []
  hub.observeLifecycle((event) => {
    seen.push(event)
    if (event.type === 'identified') return login.dispose()
  })
  const presence = gateway(ctx, login)
  await presence.next()
  await reportProfile(ctx, login, key)
  expect(await presence.next()).toMatchObject({ done: true })
  expect(seen.at(-1)).toEqual({ type: 'unbound', deviceId: browserProfileId(key), peerId: login.id })
})

it('ends the open presence stream when a lifecycle listener cancels it during identification', async () => {
  const { ctx, hub, device } = await fixture()
  const login = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(login, device)
  const controller = new AbortController()
  const reason = new Error('caller withdrew presence')
  hub.observeLifecycle((event) => { if (event.type === 'identified') controller.abort(reason) })
  const presence = gateway(ctx, login, controller.signal)
  expect((await presence.next()).done).toBe(false)
  await reportProfile(ctx, login, newDeviceId())
  expect(controller.signal.reason).toBe(reason)
  expect(await presence.next()).toMatchObject({ done: true })
})

it('ends a listener on disposal without publishing directory teardown as device removal', async () => {
  const { ctx, hub, fiber, device, peer } = await fixture()
  const observer = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  await observer.await()
  const scoped = vi.fn()
  observer.ctx.deviceHub.observeLifecycle(scoped)
  const manual = vi.fn()
  const stop = hub.observeLifecycle(manual)
  stop()
  stop()
  hub.bind(peer, device)
  expect(manual.mock.calls).toEqual([[empty]])
  expect(scoped).toHaveBeenCalledTimes(3)
  await observer.dispose()
  const passive = vi.fn()
  hub.observeLifecycle(passive)
  const withdraw = hub.pending({ ...device, id: newDeviceId() })
  expect(scoped).toHaveBeenCalledTimes(3)
  await fiber.dispose()
  withdraw()
  expect(passive).toHaveBeenCalledTimes(2)
  expect(() => hub.observeLifecycle(scoped)).toThrow(expect.objectContaining({ code: 'device-hub/disposed' }))
})

it('skips a listener withdrawn while another observer is receiving the same batch', async () => {
  const { hub, device, peer } = await fixture()
  hub.observeLifecycle((event) => { if (event.type === 'added') stop() })
  const seen = vi.fn()
  const stop = hub.observeLifecycle(seen)
  hub.bind(peer, device)
  expect(seen.mock.calls).toEqual([[empty]])
})

it('isolates observer payloads from other observers and from provider presence state', async () => {
  const { hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const tags = hub.registerAttribute('lifecycle/tags')
  tags.set(device.id, ['retained'])
  const ready = Promise.withResolvers<undefined>()
  const close = hub.registerPresence(peer, 'inventory/heartbeat', async function* (signal) {
    yield 'ready'
    ready.resolve(undefined)
    if (!signal.aborted) await once(signal, 'abort')
  })
  await ready.promise
  try {
    hub.observeLifecycle((event) => {
      if (event.type === 'snapshot') {
        const row = event.devices[0]!
        const labels = row.attributes?.['lifecycle/tags']
        if (Array.isArray(labels)) Reflect.set(labels, '0', 'changed')
        Reflect.set(row.states[0]!, 'status', 'changed')
      } else if (event.type === 'added') {
        Reflect.set(event.device, 'kind', 'changed')
      }
    })
    const seen: DeviceLifecycleEvent[] = []
    hub.observeLifecycle((event) => { seen.push(event) })
    const added = { ...device, id: newDeviceId() }
    hub.pending(added)
    expect(seen).toMatchObject([
      { type: 'snapshot', devices: [{ states: [{ status: 'ready' }], attributes: { 'lifecycle/tags': ['retained'] } }] },
      { type: 'added', device: { id: added.id, kind: added.kind } },
    ])
    expect(hub.lookup(peer)).toMatchObject({ states: [{ status: 'ready' }], attributes: { 'lifecycle/tags': ['retained'] } })
  } finally {
    await close()
  }
})

it('contains both synchronous and asynchronous listener failures and still delivers to healthy listeners', async () => {
  const { ctx, hub, device, peer } = await fixture()
  const failure = new Error('inventory failed')
  const rejected = new Error('async inventory failed')
  const reported = Promise.withResolvers<undefined>()
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation((...args) => {
    if (args.includes(rejected)) reported.resolve(undefined)
  })
  onTestFinished(() => { warning.mockRestore() })
  hub.observeLifecycle((event) => { if (event.type === 'added') throw failure })
  hub.observeLifecycle((event) => { if (event.type === 'bound') return Promise.reject(rejected) })
  const healthy = vi.fn<(event: DeviceLifecycleEvent) => void>()
  hub.observeLifecycle(healthy)
  hub.bind(peer, device)
  await reported.promise
  expect(warning.mock.calls.some(args => args.includes(failure))).toBe(true)
  expect(healthy.mock.calls.map(([event]) => event.type)).toEqual(['snapshot', 'added', 'bound'])
})
