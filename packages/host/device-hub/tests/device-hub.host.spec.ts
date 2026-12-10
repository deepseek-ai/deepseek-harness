/** Device lifecycle through real Cordis scopes and invocation-bound service receivers. */
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import type { DeviceIdentity, DeviceInfo } from '@deepseek-ai/dsh-device-hub/types'
import type { PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest'
import DeviceHub from '../src/index.ts'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { reportProfile } from './host-fixture.ts'

declare module '@deepseek-ai/dsh-device-hub/types' {
  interface DeviceKindMap {
    ssh: true
  }

  interface DeviceAttributeMap {
    'inventory/author': 'custom' | 'my' | 'remote'
    'audit/lastAccessAt': string
    'inventory/tags': string[]
    'audit/accessCount': number | null
    'inventory/labels': Record<string, string>[]
    __proto__: string
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Restricted principal used to verify directory access. */
    'device-hub-guest': { readonly kind: 'device-hub-guest' }
  }
}

const admission = (status: 'pending' | 'preparing' | 'unknown') => [{ source: 'dsh/admission', status }]
const gateway = (status: 'live' | 'disconnected') => [{ source: 'dsh/gateway', status }]

const cleanups: Context[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.useRealTimers()
})

async function fixture(maxDevices = 2) {
  const ctx = new Context()
  cleanups.push(ctx)
  await ctx.plugin(Connection).await()
  const config = { maxDevices, pollIntervalMs: 500 }
  const fiber = ctx.plugin(DeviceHub, config)
  await fiber.await()
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const guest = ctx.connection.createPeer({ principal: { kind: 'device-hub-guest' } })
  const caller = (peer: PeerScope) => {
    const invocation: RemoteInvocation = {
      service: 'deviceHub', request: { namespace: 'deviceHub', method: 'list', args: {} }, signal: peer.signal, peer,
      uplink: <In>(): AsyncIterable<In> => ({
        [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true, value: undefined }) }),
      }),
    }
    return ctx.extend({ invocation }).deviceHub
  }
  const list = () => caller(owner).list(owner.signal)
  const phone: DeviceIdentity = { id: newDeviceId(), kind: 'phone', secure: false }
  return { ctx, config, fiber, owner, guest, caller, list, phone, hub: ctx.deviceHub }
}

it('identifies the directory caller only after its device binding is verified', async () => {
  const { ctx, hub, owner, caller, list, phone } = await fixture()
  const local = ctx.connection.browserPeer
  expect(caller(local).list(local.signal).currentDeviceId).toBeNull()
  hub.bindLogin(owner, phone)
  expect(list().currentDeviceId).toBeNull()
  const profile = newDeviceId()
  await reportProfile(ctx, owner, profile)
  expect(list().currentDeviceId).toBe(browserProfileId(profile))
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bind(other, phone)
  expect(caller(other).list(other.signal).currentDeviceId).toBe(phone.id)
})

it('allocates an application UUID across Hub reloads and clears device registrations', async () => {
  const first = await fixture()
  const id = first.hub.hostId
  expect(id).toEqual(first.ctx.connection.browserPeer.id)
  expect(id).toMatch(/^[a-f0-9-]{36}$/)
  first.hub.pending(first.phone)
  await first.fiber.dispose()
  await first.ctx.plugin(DeviceHub, first.config).await()
  expect(first.list()).toEqual({ hostId: id, currentDeviceId: null, devices: [], pollIntervalMs: 500 })
  expect((await fixture()).hub.hostId).not.toBe(id)
})

it('promotes an applicant and tracks each tab until the last stream leaves', async () => {
  const { hub, phone, list, owner, caller } = await fixture()
  const loginAt = Date.UTC(2026, 10, 26, 2)
  const withdraw = hub.pending(phone)
  expect(list().devices).toEqual([{ ...phone, states: admission('pending') }])
  expect(hub.get(phone.id)).toEqual({ ...phone, states: admission('pending') })
  const unbind = hub.bind(owner, { ...phone, loginAt })
  withdraw()
  expect(hub.lookup(owner)).toEqual({ ...phone, lastLoginAt: loginAt, states: admission('preparing') })
  const one = new AbortController()
  const stream = caller(owner).presence(one.signal)[Symbol.asyncIterator]()
  const tab = caller(owner).presence(owner.signal)[Symbol.asyncIterator]()
  expect(await stream.next()).toEqual({ value: { hostId: hub.hostId, recognition: null }, done: false })
  await tab.next()
  one.abort()
  expect((await stream.next()).done).toBe(true)
  expect(hub.hasPresence(owner)).toBe(true)
  expect(hub.lookup(owner)).toEqual({ ...phone, lastLoginAt: loginAt, states: gateway('live') })
  await tab.return?.()
  expect(hub.hasPresence(owner)).toBe(false)
  expect(hub.lookup(owner)?.states).toEqual(gateway('disconnected'))
  const reopened = caller(owner).presence(owner.signal)[Symbol.asyncIterator]()
  await reopened.next()
  const end = reopened.next()
  await owner.dispose()
  expect((await end).done).toBe(true)
  expect(hub.lookup(owner)).toBeUndefined()
  expect(hub.get(phone.id)).toEqual({ ...phone, lastLoginAt: loginAt, states: gateway('disconnected') })
  unbind()
})

it('retains the latest known login across older and undated bindings', async () => {
  const { hub, owner, guest, phone, list } = await fixture()
  const latest = Date.UTC(2026, 10, 26, 2)
  const releaseLatest = hub.bind(owner, { ...phone, loginAt: latest })
  const releaseOlder = hub.bind(guest, { ...phone, loginAt: latest - 1000 })
  releaseLatest()
  expect(hub.lookup(guest)?.lastLoginAt).toBe(latest)
  releaseOlder()
  expect(() => hub.bind(owner, { ...phone, loginAt: NaN }))
    .toThrow(expect.objectContaining({ code: 'DEVICE_HUB_INVALID_LOGIN_TIME' }))
  hub.bind(owner, phone)
  expect(list().devices).toEqual([{ ...phone, lastLoginAt: latest, states: admission('preparing') }])
})

it('preserves a provider-defined kind when an applicant becomes a bound device', async () => {
  expectTypeOf<string>().not.toExtend<DeviceIdentity['kind']>()
  expectTypeOf<DeviceInfo['kind']>().toEqualTypeOf<string>()
  const { hub, guest, list } = await fixture()
  const device: DeviceIdentity = { id: newDeviceId(), kind: 'ssh', platform: 'freebsd', secure: true }
  const withdraw = hub.pending(device)
  expect(list().devices).toEqual([{ ...device, states: admission('pending') }])
  hub.bind(guest, device)
  withdraw()
  expect(list().devices).toEqual([{ ...device, states: admission('preparing') }])
})

it('reports the device family and browser when the provider has no model or version', async () => {
  const { hub, owner, phone } = await fixture()
  const metadata = { platform: 'ios', browser: { name: 'Firefox' } }
  hub.bind(owner, { ...phone, ...metadata })
  expect(hub.lookup(owner)).toEqual({ ...phone, ...metadata, states: admission('preparing') })
})

it('preserves compatible display details and clears old versions when their names change', async () => {
  const { hub, owner, phone } = await fixture()
  const loginAt = Date.UTC(2026, 10, 26, 2)
  const android = { platform: 'android', platformVersion: '15', model: 'Pixel 9', browser: { name: 'Chrome', version: '130' } }
  hub.bindLogin(owner, { ...phone, ...android, loginAt })
  hub.bindLogin(owner, { ...phone, platform: 'android', browser: { name: 'Chrome' } })
  expect(hub.lookup(owner)).toEqual({
    ...phone, ...android, lastLoginAt: loginAt, states: admission('preparing'),
  })

  const ios = { platform: 'ios', model: 'iPhone 16', browser: { name: 'Safari' } }
  hub.bindLogin(owner, { ...phone, ...ios, kind: 'desktop', secure: true, loginAt: loginAt + 1000 })
  expect(hub.lookup(owner)).toEqual({
    ...phone, ...ios, lastLoginAt: loginAt, states: admission('preparing'),
  })
})

it('lets separate plugins update their fields across Peer bindings and retained device rows', async () => {
  const { ctx, hub, phone, owner, guest, list } = await fixture()
  const inventory = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  const audit = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  await Promise.all([inventory.await(), audit.await()])
  const author = inventory.ctx.deviceHub.registerAttribute('inventory/author')
  const accessed = audit.ctx.deviceHub.registerAttribute('audit/lastAccessAt')
  expectTypeOf<typeof author.set>().parameter(1).toEqualTypeOf<'custom' | 'my' | 'remote'>()
  expectTypeOf<typeof accessed.set>().parameter(1).toEqualTypeOf<string>()
  expectTypeOf<typeof hub.registerAttribute>().parameter(0).not.toEqualTypeOf<string>()

  const withdraw = hub.pending(phone)
  author.set(phone.id, 'custom')
  const unbind = hub.bind(owner, phone)
  withdraw()
  accessed.set(phone.id, '2026-11-24T10:00:00Z')
  const snapshot = list().devices[0]!
  expect(snapshot.attributes).toEqual({ 'inventory/author': 'custom', 'audit/lastAccessAt': '2026-11-24T10:00:00Z' })
  const unbindGuest = hub.bind(guest, phone)
  accessed.set(phone.id, '2026-11-25T10:00:00Z')
  expect(snapshot.attributes?.['audit/lastAccessAt']).toBe('2026-11-24T10:00:00Z')
  expect(hub.lookup(guest)?.attributes).toEqual({ 'inventory/author': 'custom', 'audit/lastAccessAt': '2026-11-25T10:00:00Z' })
  expect(hub.lookup(owner)?.attributes).toEqual(hub.lookup(guest)?.attributes)
  expect(hub.get(phone.id)).toEqual(hub.lookup(owner))
  unbindGuest()
  unbind()
  author.set(phone.id, 'remote')
  hub.bind(owner, phone)
  expect(hub.lookup(owner)?.attributes).toEqual({ 'inventory/author': 'remote', 'audit/lastAccessAt': '2026-11-25T10:00:00Z' })

  await audit.dispose()
  expect(hub.lookup(owner)?.attributes).toEqual({ 'inventory/author': 'remote' })
  expect(author.delete(phone.id)).toBe(true)
  expect(author.delete(phone.id)).toBe(false)
  expect(hub.lookup(owner)).not.toHaveProperty('attributes')
})

it('releases field ownership on plugin unload and blocks stale writers after re-registration', async () => {
  const { ctx, hub, owner, phone, fiber } = await fixture()
  const provider = ctx.plugin({ inject: ['deviceHub'], apply() {} })
  await provider.await()
  const writer = provider.ctx.deviceHub.registerAttribute('inventory/author')
  expect(() => hub.registerAttribute('inventory/author')).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_DUPLICATE' }))
  expect(() => { writer.set(phone.id, 'my') }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_UNKNOWN_DEVICE' }))
  expect(writer.delete(phone.id)).toBe(false)
  hub.bind(owner, phone)
  writer.set(phone.id, 'my')
  await provider.dispose()
  expect(hub.lookup(owner)).not.toHaveProperty('attributes')
  const next = hub.registerAttribute('inventory/author')
  next.set(phone.id, 'remote')
  expect(() => { writer.set(phone.id, 'custom') }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_ATTRIBUTE_DISPOSED' }))
  expect(() => writer.delete(phone.id)).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_ATTRIBUTE_DISPOSED' }))
  writer.dispose()
  expect(hub.lookup(owner)?.attributes).toEqual({ 'inventory/author': 'remote' })
  next.dispose()
  expect(() => { next.set(phone.id, 'my') }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_ATTRIBUTE_DISPOSED' }))
  expect(hub.lookup(owner)).not.toHaveProperty('attributes')
  const active = hub.registerAttribute('inventory/author')
  await fiber.dispose()
  expect(() => { active.set(phone.id, 'remote') }).toThrow(expect.objectContaining({ code: 'device-hub/disposed' }))
  expect(() => active.delete(phone.id)).toThrow(expect.objectContaining({ code: 'device-hub/disposed' }))
})

it('owns nested attribute values separately from callers, directory snapshots and discarded rows', async () => {
  const { hub, phone, list } = await fixture()
  const tags = hub.registerAttribute('inventory/tags')
  const withdraw = hub.pending(phone)
  const values = ['work']
  tags.set(phone.id, values)
  values.push('home')
  const fromDirectory = list().devices[0]!.attributes?.['inventory/tags']
  expect(fromDirectory).toEqual(['work'])
  if (!Array.isArray(fromDirectory)) throw new Error('Expected device tags')
  fromDirectory.push('lab')
  expect(list().devices[0]?.attributes).toEqual({ 'inventory/tags': ['work'] })
  withdraw()
  hub.pending(phone)
  expect(list().devices[0]).not.toHaveProperty('attributes')
})

it('retains a JSON null until its owner supplies a losslessly transferable replacement', async () => {
  const { hub, phone, owner } = await fixture()
  const count = hub.registerAttribute('audit/accessCount')
  hub.bind(owner, phone)
  count.set(phone.id, null)
  expect(() => { count.set(phone.id, Number.NaN) }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_INVALID_ATTRIBUTE' }))
  expect(hub.lookup(owner)?.attributes).toEqual({ 'audit/accessCount': null })
  count.set(phone.id, 0)
  expect(hub.lookup(owner)?.attributes).toEqual({ 'audit/accessCount': 0 })
})

it('rejects the field name omitted by the directory codec at registration', async () => {
  const { hub } = await fixture()
  expect(() => hub.registerAttribute('__proto__')).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_INVALID_ATTRIBUTE' }))
})

it('retains the published labels when a replacement contains a key omitted by the directory codec', async () => {
  const { hub, phone, owner } = await fixture()
  hub.bind(owner, phone)
  const labels = hub.registerAttribute('inventory/labels')
  const transferable = [{ constructor: '__proto__' }]
  labels.set(phone.id, transferable)
  expect(hub.lookup(owner)?.attributes).toEqual({ 'inventory/labels': transferable })
  const omitted = Object.fromEntries([['__proto__', 'label']])
  expect(() => { labels.set(phone.id, [omitted]) }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_INVALID_ATTRIBUTE' }))
  expect(hub.lookup(owner)?.attributes).toEqual({ 'inventory/labels': transferable })
})

it('reads attributes from their current registrations when a provider reuses an earlier directory row', async () => {
  const { hub, phone, owner } = await fixture()
  const release = hub.bind(owner, phone)
  const author = hub.registerAttribute('inventory/author')
  author.set(phone.id, 'remote')
  const earlier = hub.lookup(owner)!
  author.dispose()
  release()
  hub.bind(owner, { ...earlier, kind: phone.kind })
  expect(hub.lookup(owner)).not.toHaveProperty('attributes')
})

it('moves missing fields from a retired provisional login and keeps existing browser profile values', async () => {
  const { ctx, hub, phone, guest, caller, list } = await fixture()
  const author = hub.registerAttribute('inventory/author')
  const accessed = hub.registerAttribute('audit/lastAccessAt')
  const key = newDeviceId()
  const id = browserProfileId(key)!
  hub.bind(guest, { ...phone, id })
  author.set(id, 'my')
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(peer, phone)
  author.set(phone.id, 'remote')
  accessed.set(phone.id, '2026-11-25T10:00:00Z')
  const browser = caller(peer).presence(peer.signal)[Symbol.asyncIterator]()
  await browser.next()
  await reportProfile(ctx, peer, key)
  expect(list().devices).toHaveLength(1)
  expect(hub.get(id)).toEqual(hub.lookup(peer))
  expect(hub.get(id)).toMatchObject({ id, attributes: { 'inventory/author': 'my', 'audit/lastAccessAt': '2026-11-25T10:00:00Z' } })
  expect(hub.get(phone.id)).toBeUndefined()
  expect(() => { accessed.set(phone.id, 'later') }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_UNKNOWN_DEVICE' }))
  await browser.return?.()
})

it('leaves attributes with a shared login while one Peer moves to another device', async () => {
  const { ctx, hub, phone, caller } = await fixture()
  const author = hub.registerAttribute('inventory/author')
  const create = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const first = create()
  hub.bindLogin(first, phone)
  const second = create()
  hub.bindLogin(second, phone)
  author.set(phone.id, 'custom')
  const browser = caller(first).presence(first.signal)[Symbol.asyncIterator]()
  await browser.next()
  await reportProfile(ctx, first, newDeviceId())
  expect(hub.lookup(first)).not.toHaveProperty('attributes')
  expect(hub.lookup(second)?.attributes).toEqual({ 'inventory/author': 'custom' })
  await browser.return?.()
})

it('opens waiting tabs only after their own Peer has a device binding', async () => {
  const { ctx, hub, owner, guest, caller, phone, list } = await fixture()
  const tab = caller(owner).presence(owner.signal)[Symbol.asyncIterator]()
  const first = tab.next()
  const cancelled = new AbortController()
  const otherTab = caller(owner).presence(cancelled.signal)[Symbol.asyncIterator]().next()
  const unrelated = caller(guest).presence(guest.signal)[Symbol.asyncIterator]().next()
  expect(list().devices).toEqual([])
  expect(hub.hasPresence(owner)).toBe(false)
  await expect(reportProfile(ctx, owner, newDeviceId())).rejects.toMatchObject({ code: 'device-hub/unbound' })
  expect(() => { caller(owner).reportBrowserDetails({ platform: 'Linux' }, owner.signal) })
    .toThrow(expect.objectContaining({ code: 'device-hub/unbound' }))
  cancelled.abort()
  expect((await otherTab).done).toBe(true)
  hub.bindLogin(owner, phone)
  expect(await first).toEqual({ done: false, value: { hostId: hub.hostId, recognition: 'browser-profile' } })
  expect(hub.hasPresence(owner)).toBe(true)
  expect(hub.hasPresence(guest)).toBe(false)
  await guest.dispose()
  expect((await unrelated).done).toBe(true)
  await tab.return?.()
  expect(hub.hasPresence(owner)).toBe(false)
})

it('wakes pending presence streams on Hub unload so the page can reopen on the replacement', async () => {
  const { fiber, owner, caller } = await fixture()
  const pending = caller(owner).presence(owner.signal)[Symbol.asyncIterator]().next()
  const refused = expect(pending).rejects.toMatchObject({ code: 'device-hub/disposed', details: { retryAfterMs: 500 } })
  await fiber.dispose()
  await refused
})

it('keeps repeated approval requests on one row and rejects a Peer rebinding to another device', async () => {
  const { hub, phone, list, owner, guest, caller } = await fixture()
  expect(() => caller(guest).list(guest.signal)).toThrow(expect.objectContaining({ code: 'device-hub/owner-required' }))
  expect(() => hub.list(owner.signal)).toThrow(expect.objectContaining({ code: 'device-hub/owner-required' }))
  await expect(hub.presence(guest.signal)[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'device-hub/unbound' })
  const withdrawFirst = hub.pending(phone)
  const withdrawSecond = hub.pending(phone)
  expect(list().devices).toEqual([{ ...phone, states: admission('pending') }])
  withdrawFirst()
  expect(list().devices).toEqual([{ ...phone, states: admission('pending') }])
  hub.bind(owner, phone)
  withdrawSecond()
  const withdrawWhileBound = hub.pending(phone)
  withdrawWhileBound()
  expect(list().devices).toEqual([{ ...phone, states: admission('preparing') }])
  expect(() => hub.bind(owner, { ...phone, id: newDeviceId() }))
    .toThrow(expect.objectContaining({ code: 'DEVICE_HUB_DUPLICATE' }))
})

it('keeps a shared device online when only one of its Peers is released', async () => {
  const { ctx, hub, phone, owner, guest, caller, list } = await fixture()
  hub.bind(owner, { ...phone, secure: true })
  const detachGuest = hub.bind(guest, phone)
  const ownerPresence = caller(owner).presence(owner.signal)[Symbol.asyncIterator]()
  const guestPresence = caller(guest).presence(guest.signal)[Symbol.asyncIterator]()
  await ownerPresence.next()
  await guestPresence.next()
  expect(list().devices).toEqual([{ ...phone, states: gateway('live') }])
  const endGuestPresence = guestPresence.next()
  detachGuest()
  expect((await endGuestPresence).done).toBe(true)
  expect(hub.lookup(guest)).toBeUndefined()
  expect(list().devices).toEqual([{ ...phone, secure: true, states: gateway('live') }])
  const endOwnerPresence = ownerPresence.next()
  await owner.dispose()
  expect((await endOwnerPresence).done).toBe(true)
  const viewer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  expect(caller(viewer).list(viewer.signal).devices).toEqual([{ ...phone, states: gateway('disconnected') }])
})

it('groups active and renewed browser logins by the same origin-local key', async () => {
  const { ctx, hub, phone, list, caller } = await fixture(1)
  const create = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const first = create()
  hub.bindLogin(first, phone)
  const secondLogin = { ...phone, id: newDeviceId(), secure: true }
  const second = create()
  hub.bindLogin(second, secondLogin)
  const key = newDeviceId()
  const id = browserProfileId(key)!
  expect(id).not.toBe(key)
  const live = (peer: PeerScope) => caller(peer).presence(peer.signal)[Symbol.asyncIterator]()
  const provisional = live(first)
  expect(await provisional.next()).toEqual({ value: { hostId: hub.hostId, recognition: 'browser-profile' }, done: false })
  expect(hub.lookup(first)?.id).toBe(phone.id)
  expect(hub.lookup(first)).not.toHaveProperty('platform')
  const recognized = { ...phone, platform: 'ios' }
  hub.bindLogin(first, recognized)
  expect(hub.lookup(first)?.platform).toBe('ios')
  const identified = live(first)
  const renewed = live(second)
  await Promise.all([identified.next(), renewed.next()])
  await reportProfile(ctx, first, key)
  await reportProfile(ctx, second, key)
  expect(list().devices).toEqual([{ ...recognized, id, states: gateway('live') }])
  hub.bindLogin(first, phone)
  expect(hub.lookup(second)?.id).toBe(id)
  const again = live(first)
  await again.next()
  await reportProfile(ctx, first, key)
  await again.return?.()
  await expect(reportProfile(ctx, first, newDeviceId())).rejects.toMatchObject({ code: 'device-hub/recognition-conflict' })
  await expect(reportProfile(ctx, second, id)).rejects.toMatchObject({ code: 'device-hub/invalid-profile' })
  expect(hub.lookup(first)?.id).toBe(id)
  await identified.return?.()
  await renewed.return?.()
  expect(hub.hasPresence(first)).toBe(true)
  expect(hub.hasPresence(second)).toBe(false)
  expect(hub.lookup(second)?.states).toEqual(gateway('live'))
  const reopened = live(second)
  await reopened.next()
  await reportProfile(ctx, second, key)
  await first.dispose()
  expect(hub.hasPresence(first)).toBe(false)
  expect((await provisional.next()).done).toBe(true)
  expect(list().devices).toEqual([{ ...secondLogin, id, platform: 'ios', states: gateway('live') }])
  await reopened.return?.()
  await second.dispose()
  expect(list().devices).toEqual([{ ...secondLogin, id, platform: 'ios', states: gateway('disconnected') }])
})

it('keeps provider-owned devices on their assigned row, when another login shares the initial row', async () => {
  const { ctx, hub, phone, owner, list, caller } = await fixture()
  const create = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const key = newDeviceId()
  const id = browserProfileId(key)!
  const release = hub.bind(owner, phone)
  const desktop = caller(owner).presence(owner.signal)[Symbol.asyncIterator]()
  expect(await desktop.next()).toEqual({ value: { hostId: hub.hostId, recognition: null }, done: false })
  expect(hub.lookup(owner)?.id).toBe(phone.id)
  const first = create()
  hub.bindLogin(first, phone)
  release()
  const browser = caller(first).presence(first.signal)[Symbol.asyncIterator]()
  await browser.next()
  await reportProfile(ctx, first, key)
  expect(list().devices.map(row => row.id)).toEqual([phone.id, id])
  expect((await desktop.next()).done).toBe(true)
  await browser.return?.()
})

it('drops an unused browser admission and accepts an already identified login only for its own profile', async () => {
  const { ctx, hub, phone, list, caller } = await fixture()
  const create = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const key = newDeviceId()
  const id = browserProfileId(key)!
  const unused = create()
  hub.bindLogin(unused, phone)
  await unused.dispose()
  expect(list().devices).toEqual([])
  const already = create()
  hub.bindLogin(already, { ...phone, id })
  const presence = caller(already).presence(already.signal)[Symbol.asyncIterator]()
  await presence.next()
  await reportProfile(ctx, already, key)
  await expect(reportProfile(ctx, already, newDeviceId()))
    .rejects.toMatchObject({ code: 'device-hub/recognition-conflict' })
  expect(hub.lookup(already)?.id).toBe(id)
  await presence.return?.()
})

it('preserves the provider Peer when its Hub binding ends and rejects conflicting registrations', async () => {
  const { hub, phone, owner, guest, fiber } = await fixture()
  hub.bindLogin(owner, phone)
  hub.bind(guest, phone)
  const different = { ...phone, id: newDeviceId() }
  expect(() => { hub.bindLogin(owner, different) }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_DUPLICATE' }))
  expect(() => { hub.bindLogin(guest, phone) }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_DUPLICATE' }))
  expect(hub.lookup(owner)?.id).toBe(phone.id)
  await fiber.dispose()
  expect(owner.signal.aborted).toBe(false)
})

it('limits saved idle rows while accepting every active binding', async () => {
  const { hub, list, owner, guest, phone, caller } = await fixture(1)
  const applicant = { ...phone, id: newDeviceId() }
  const different = { ...phone, id: newDeviceId() }
  const withdraw = hub.pending(applicant)
  const skip = hub.pending(phone)
  expect(list().devices).toEqual([{ ...applicant, states: admission('pending') }])
  skip()
  const detach = hub.bind(owner, phone)
  const detachGuest = hub.bind(guest, different)
  expect(list().devices).toEqual([
    { ...applicant, states: admission('pending') }, { ...phone, states: admission('preparing') }, { ...different, states: admission('preparing') },
  ])
  const stream = caller(owner).presence(owner.signal)[Symbol.asyncIterator]()
  await stream.next()
  await stream.return?.()
  expect(hub.lookup(owner)?.states).toEqual(gateway('disconnected'))
  expect(hub.lookup(guest)?.states).toEqual(admission('preparing'))

  detach()
  withdraw()
  expect(hub.get(applicant.id)).toBeUndefined()
  expect(list().devices).toEqual([{ ...phone, states: gateway('disconnected') }, { ...different, states: admission('preparing') }])
  detachGuest()
  expect(hub.get(phone.id)).toBeUndefined()
  expect(list().devices).toEqual([{ ...different, states: admission('unknown') }])

  const again = hub.bind(owner, phone)
  detach()
  expect(hub.lookup(owner)?.id).toBe(phone.id)
  again()
  expect(list().devices).toEqual([{ ...phone, states: admission('unknown') }])
})

it('ends live calls on Hub unload and rejects already-cancelled reads and presence', async () => {
  const { hub, phone, owner, fiber, caller } = await fixture()
  hub.bind(owner, phone)
  const ownerHub = caller(owner)
  const cancel = AbortSignal.abort()
  expect(() => ownerHub.list(cancel)).toThrow()
  await expect(ownerHub.presence(cancel)[Symbol.asyncIterator]().next()).rejects.toThrow()
  const stream = ownerHub.presence(owner.signal)[Symbol.asyncIterator]()
  await stream.next()
  const end = stream.next()
  const ended = expect(end).rejects.toMatchObject({ code: 'device-hub/disposed', details: { retryAfterMs: 500 } })
  await fiber.dispose()
  await ended
  expect(() => hub.pending(phone)).toThrow(expect.objectContaining({ code: 'device-hub/disposed' }))
  expect(() => hub.get(phone.id)).toThrow(expect.objectContaining({ code: 'device-hub/disposed' }))
})
