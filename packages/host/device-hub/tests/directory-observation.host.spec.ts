/** Host plugins can track the content of the whole device directory with one subscription. */
import type { DeviceDirectoryObservation } from '@deepseek-ai/dsh-device-hub/types'
import { expect, it, vi } from 'vitest'
import { newDeviceId } from '../src/identity.ts'
import { fixture, gateway } from './host-fixture.ts'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceAttributeMap {
    'inventory/tags': string[]
  }
}

it('starts with every existing row, then reports only additions, changed records and removals', async () => {
  const { ctx, hub, peer, device } = await fixture(1)
  const applicant = { ...device, id: newDeviceId() }
  const unbind = hub.bind(peer, device)
  const withdraw = hub.pending(applicant)
  const before = [hub.get(device.id), hub.get(applicant.id)]
  const listener = vi.fn<(event: DeviceDirectoryObservation) => void>()
  hub.observeDirectory(listener)

  const browser = gateway(ctx, peer)
  const second = gateway(ctx, peer)
  await browser.next()
  const live = hub.get(device.id)
  await second.next()
  await browser.return?.()
  await second.return?.()
  const disconnected = hub.get(device.id)
  unbind() // The newly idle device is the oldest row and exceeds the one-row limit.
  withdraw()
  const remove = hub.pending(applicant)
  remove()
  const replacement = { ...device, id: newDeviceId() }
  hub.bind(peer, replacement)

  expect(listener.mock.calls).toEqual([
    [{ type: 'snapshot', devices: before }],
    [{ type: 'updated', device: live }],
    [{ type: 'updated', device: disconnected }],
    [{ type: 'removed', deviceId: device.id }],
    [{ type: 'removed', deviceId: applicant.id }],
    [{ type: 'updated', device: { ...applicant, states: [{ source: 'dsh/admission', status: 'pending' }] } }],
    [{ type: 'removed', deviceId: applicant.id }],
    [{ type: 'updated', device: hub.get(replacement.id) }],
  ])
})

it('queues reentrant subscriptions and mutations after the current change for both kinds of content observer', async () => {
  const { hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const tags = hub.registerAttribute('inventory/tags')
  const later = vi.fn<(event: DeviceDirectoryObservation) => void>()
  const stop = hub.observeDevice(device.id, (event) => {
    if (event.type !== 'updated') return
    const value = event.device.attributes?.['inventory/tags']
    if (Array.isArray(value) && value[0] === 'first') {
      hub.observeDirectory(later)
      tags.set(device.id, ['second'])
      value.pop()
    }
  })
  const listener = vi.fn<(event: DeviceDirectoryObservation) => void>()
  hub.observeDirectory(listener)
  const original = hub.get(device.id)!
  tags.set(device.id, ['first'])
  stop()
  tags.set(device.id, ['second'])
  tags.delete(device.id)

  const first = { ...original, attributes: { 'inventory/tags': ['first'] } }
  const second = { ...original, attributes: { 'inventory/tags': ['second'] } }
  expect(listener.mock.calls).toEqual([
    [{ type: 'snapshot', devices: [original] }],
    [{ type: 'updated', device: first }],
    [{ type: 'updated', device: second }],
    [{ type: 'updated', device: original }],
  ])
  expect(later.mock.calls).toEqual([
    [{ type: 'snapshot', devices: [first] }],
    [{ type: 'updated', device: second }],
    [{ type: 'updated', device: original }],
  ])
})

it('preserves single-device change detection when the last directory subscription stops', async () => {
  const { hub, peer, device } = await fixture()
  hub.bind(peer, device)
  const tags = hub.registerAttribute('inventory/tags')
  tags.set(device.id, ['known'])
  const seen = vi.fn()
  hub.observeDevice(device.id, seen)
  const stop = hub.observeDirectory(() => {})
  stop()
  tags.set(device.id, ['known'])
  expect(seen).toHaveBeenCalledTimes(1)
  tags.delete(device.id)
  expect(seen).toHaveBeenCalledTimes(2)
  expect(seen).toHaveBeenLastCalledWith({ type: 'updated', device: hub.get(device.id) })
})

it('ends directory delivery on explicit disposal, plugin unload and Hub shutdown', async () => {
  const { ctx, hub, fiber, device } = await fixture()
  const plugin = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  await plugin.await()
  const scoped = vi.fn<(event: DeviceDirectoryObservation) => void>()
  plugin.ctx.deviceHub.observeDirectory(scoped)
  const manual = vi.fn<(event: DeviceDirectoryObservation) => void>()
  const stop = hub.observeDirectory(manual)
  const withdraw = hub.pending(device)
  const pending = { type: 'updated', device: hub.get(device.id) }
  stop()
  stop()
  withdraw()
  await plugin.dispose()
  hub.pending(device)
  const last = vi.fn<(event: DeviceDirectoryObservation) => void>()
  hub.observeDirectory(last)
  await fiber.dispose()

  const empty = { type: 'snapshot', devices: [] }
  expect(manual.mock.calls).toEqual([[empty], [pending]])
  expect(scoped.mock.calls).toEqual([[empty], [pending], [{ type: 'removed', deviceId: device.id }]])
  expect(last.mock.calls).toEqual([[{ type: 'snapshot', devices: [pending.device] }]])
})
