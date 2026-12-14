/** Scoped subscriptions to individual device rows in the Host directory. */
import { once } from 'node:events'
import type { DeviceInfo, DeviceObservation, DevicePresenceState } from '@deepseek-ai/dsh-device-hub/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { fixture, gateway, reportProfile } from './host-fixture.ts'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceAttributeMap {
    'observation/labels': string[]
  }
}

const admission = (status: 'pending' | 'preparing' | 'unknown'): DevicePresenceState[] => [{ source: 'dsh/admission', status }]
const gatewayState = (status: 'live' | 'disconnected'): DevicePresenceState[] => [{ source: 'dsh/gateway', status }]
const snapshot = (device: DeviceInfo | null): DeviceObservation => ({ type: 'snapshot', device })
const updated = (device: DeviceInfo): DeviceObservation => ({ type: 'updated', device })

function current(event: DeviceObservation): DeviceInfo | null {
  return event.type === 'removed' ? null : event.device
}

it('follows additions, identity changes, retention and eviction for the subscribed ID', async () => {
  const { ctx, hub, device, peer } = await fixture(1)
  const next = { ...device, id: newDeviceId() }
  const seen: DeviceObservation[] = []
  hub.observeDevice(device.id, (event) => { seen.push(event) })
  const withdraw = hub.pending(device)
  const unbind = hub.bind(peer, device)
  withdraw()

  const second = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const insecure = { ...device, kind: 'phone' as const, platform: 'android', secure: false }
  const unbindSecond = hub.bind(second, insecure)
  unbind()
  unbindSecond()

  const replacement = hub.bind(peer, next)
  expect(seen).toEqual([
    snapshot(null),
    updated({ ...device, states: admission('pending') }),
    updated({ ...device, states: admission('preparing') }),
    updated({ ...insecure, states: admission('preparing') }),
    updated({ ...insecure, states: admission('unknown') }),
  ])
  replacement()
  expect(seen).toHaveLength(6)
  expect(seen[5]).toEqual({ type: 'removed', deviceId: device.id })
})

it('publishes attribute changes, deduplicates equal values and withdraws plugin-owned attributes on unload', async () => {
  const { ctx, hub, device, peer } = await fixture()
  const other = { ...device, id: newDeviceId() }
  const otherLabels: Array<DeviceInfo['attributes']> = []
  const observer = vi.fn((_event: DeviceObservation) => {
    otherLabels.push(hub.get(other.id)?.attributes)
  })
  hub.bind(peer, device)
  hub.observeDevice(device.id, observer)
  hub.pending(other)

  const provider = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  await provider.await()
  const scoped = vi.fn<(event: DeviceObservation) => void>()
  provider.ctx.deviceHub.observeDevice(device.id, scoped)
  const labels = provider.ctx.deviceHub.registerAttribute('observation/labels')
  labels.set(device.id, ['home'])
  labels.set(other.id, ['outside'])
  labels.set(device.id, ['home'])
  labels.delete(device.id)
  labels.delete(device.id)
  labels.set(device.id, ['work'])
  await provider.dispose()

  const expected = [
    undefined, { 'observation/labels': ['home'] }, undefined, { 'observation/labels': ['work'] }, undefined,
  ]
  expect(observer.mock.calls.map(([event]) => current(event)?.attributes)).toEqual(expected)
  expect(otherLabels.at(-1)).toBeUndefined()
  expect(scoped.mock.calls.map(([event]) => current(event)?.attributes)).toEqual(expected.slice(0, -1))
})

it('reports Gateway presence only when the projected state changes', async () => {
  const { ctx, hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const observer = vi.fn<(event: DeviceObservation) => void>()
  hub.observeDevice(device.id, observer)
  const first = gateway(ctx, peer)
  const second = gateway(ctx, peer)

  await first.next()
  await second.next()
  await first.return?.()
  expect(observer.mock.calls.map(([event]) => current(event)?.states)).toEqual([admission('preparing'), gatewayState('live')])

  await second.return?.()
  expect(observer.mock.calls.map(([event]) => current(event)?.states)).toEqual([
    admission('preparing'), gatewayState('live'), gatewayState('disconnected'),
  ])
})

it('publishes provider stream changes and removes its state when the registration ends', async () => {
  const { hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const observer = vi.fn<(event: DeviceObservation) => void>()
  hub.observeDevice(device.id, observer)
  const yielded = Promise.withResolvers<undefined>()
  const stop = hub.registerPresence(peer, 'example/ssh', async function* (signal) {
    yield 'ready'
    yield 'ready'
    yield 'reconnecting'
    yielded.resolve(undefined)
    if (!signal.aborted) await once(signal, 'abort')
  })
  await yielded.promise
  await stop()

  const updates = observer.mock.calls.map(([event]) => current(event)?.states)
  const ready = updates[1]?.[0]
  if (!ready || !('streamId' in ready)) throw new Error('Expected the first provider state')
  expect(updates).toEqual([
    admission('preparing'),
    [{ source: 'example/ssh', status: 'ready', streamId: ready.streamId }],
    [{ source: 'example/ssh', status: 'reconnecting', streamId: ready.streamId }],
    admission('preparing'),
  ])
})

it('publishes a browser profile and withdraws the provisional row after identification', async () => {
  const { ctx, hub, device } = await fixture()
  const key = newDeviceId()
  const id = browserProfileId(key)!
  const create = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const peer = create()
  hub.bindLogin(peer, device)
  const previous = vi.fn<(event: DeviceObservation) => void>()
  const profile = vi.fn<(event: DeviceObservation) => void>()
  hub.observeDevice(device.id, previous)
  hub.observeDevice(id, profile)
  const described = { ...device, platform: 'linux' }
  hub.bindLogin(peer, described)
  const browser = gateway(ctx, peer)

  await browser.next()
  await reportProfile(ctx, peer, key)
  expect(previous.mock.calls).toEqual([
    [snapshot({ ...device, states: admission('preparing') })],
    [updated({ ...described, states: admission('preparing') })],
    [updated({ ...described, states: gatewayState('live') })],
    [{ type: 'removed', deviceId: device.id }],
  ])
  expect(profile.mock.calls).toEqual([[snapshot(null)], [updated({ ...described, id, states: gatewayState('live') })]])
  await browser.return?.()
  expect(profile).toHaveBeenLastCalledWith(updated({ ...described, id, states: gatewayState('disconnected') }))
})

it('delivers lifecycle events before committed snapshots and preserves reentrant update order', async () => {
  const { hub, peer, device } = await fixture()
  const labels = hub.registerAttribute('observation/labels')
  const delivery: string[] = []
  const late = vi.fn<(event: DeviceObservation) => void>()
  hub.observeLifecycle((event) => {
    delivery.push(event.type)
    if (event.type === 'added') {
      hub.observeDevice(device.id, late)
      labels.set(device.id, ['first'])
    }
  })
  hub.observeDevice(device.id, (event) => {
    const value = current(event)?.attributes?.['observation/labels']
    if (!Array.isArray(value) || value[0] !== 'first') return
    labels.set(device.id, ['second'])
    Reflect.set(value, '0', 'modified by a subscriber')
  })
  const observer = vi.fn((event: DeviceObservation) => {
    const record = current(event)
    const value = record?.attributes?.['observation/labels']
    delivery.push(Array.isArray(value) && typeof value[0] === 'string' ? value[0] : record?.states[0]?.status ?? 'missing')
  })
  hub.observeDevice(device.id, observer)
  hub.bind(peer, device)
  expect(delivery).toEqual(['snapshot', 'missing', 'added', 'bound', 'preparing', 'first', 'second'])
  expect(observer.mock.calls.map(([event]) => current(event)?.attributes)).toEqual([
    undefined, undefined, { 'observation/labels': ['first'] }, { 'observation/labels': ['second'] },
  ])
  expect(late.mock.calls.map(([event]) => current(event)?.attributes)).toEqual([
    undefined, { 'observation/labels': ['first'] }, { 'observation/labels': ['second'] },
  ])
  expect(late.mock.calls[0]).toEqual([snapshot({ ...device, states: admission('preparing') })])
  expect(hub.get(device.id)?.attributes).toEqual({ 'observation/labels': ['second'] })
})

it('isolates thrown errors and promise rejections from other subscribers', async () => {
  const { ctx, hub, device } = await fixture()
  const failure = new Error('subscriber failed')
  const rejected = new Error('async subscriber failed')
  const reported = Promise.withResolvers<undefined>()
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation((...args) => {
    if (args.includes(rejected)) reported.resolve(undefined)
  })
  onTestFinished(() => { warning.mockRestore() })
  hub.observeDevice(device.id, (event) => { if (event.type === 'updated') throw failure })
  hub.observeDevice(device.id, (event) => { if (event.type === 'updated') return Promise.reject(rejected) })
  const observer = vi.fn<(event: DeviceObservation) => void>()
  hub.observeDevice(device.id, observer)
  hub.pending(device)

  await reported.promise
  expect(warning.mock.calls.some(args => args.includes(failure))).toBe(true)
  expect(observer.mock.calls).toEqual([[snapshot(null)], [updated({ ...device, states: admission('pending') })]])
})

it('ends delivery on explicit unsubscribe, plugin unload and Hub shutdown', async () => {
  const { ctx, hub, fiber, device } = await fixture()
  const plugin = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  await plugin.await()
  const scoped = vi.fn<(event: DeviceObservation) => void>()
  plugin.ctx.deviceHub.observeDevice(device.id, scoped)
  const manual = vi.fn<(event: DeviceObservation) => void>()
  const stop = hub.observeDevice(device.id, manual)
  stop()
  stop()
  const passive = vi.fn<(event: DeviceObservation) => void>()
  hub.observeDevice(device.id, passive)

  const withdraw = hub.pending(device)
  await plugin.dispose()
  withdraw()
  hub.pending(device)
  await fiber.dispose()

  const pending = updated({ ...device, states: admission('pending') })
  expect(manual.mock.calls).toEqual([[snapshot(null)]])
  expect(scoped.mock.calls).toEqual([[snapshot(null)], [pending]])
  expect(passive.mock.calls).toEqual([[snapshot(null)], [pending], [{ type: 'removed', deviceId: device.id }], [pending]])
})
