/** Device recognition from deployment-owned evidence across independent authentication providers. */
import type { Context } from '@deepseek-ai/cordis'
import type { DeviceLogoutProvider, DeviceRecognitionRegistration } from '@deepseek-ai/dsh-device-hub/types'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import { browserProfileId, newDeviceId } from '../src/identity.ts'
import { caller, fixture, gateway, reportProfile } from './host-fixture.ts'

it('lists one device when a known browser login reconnects before reporting its profile', async () => {
  const { ctx, hub, peer, device } = await fixture()
  const key = newDeviceId()
  const id = browserProfileId(key)!
  const createOwner = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const observer = createOwner()
  const list = () => caller(ctx, observer, 'list').list(observer.signal).devices
  hub.bindLogin(peer, device)
  const original = gateway(ctx, peer)
  await original.next()
  await reportProfile(ctx, peer, key)
  await original.return?.()
  await peer.dispose()

  const returning = createOwner()
  hub.bindLogin(returning, { ...device, lastKnownDeviceId: id })
  expect(list()).toMatchObject([{ id, states: [{ source: 'dsh/gateway', status: 'disconnected' }] }])
  expect(caller(ctx, returning, 'list').list(returning.signal).currentDeviceId).toBeNull()
  await expect(caller(ctx, returning, 'requestLogout').requestLogout(id, returning.signal))
    .rejects.toMatchObject({ code: 'device-hub/device-required' })
  const paused = gateway(ctx, returning)
  try {
    await paused.next()
    expect(list().map(row => row.id)).toEqual([id])
  } finally { await paused.return?.() }
  await returning.dispose()
  expect(hub.get(device.id)).toBeUndefined()

  const resumed = createOwner()
  hub.bindLogin(resumed, { ...device, lastKnownDeviceId: id })
  const presence = gateway(ctx, resumed)
  try {
    await presence.next()
    await reportProfile(ctx, resumed, key)
    expect(list()).toMatchObject([{ id, states: [{ source: 'dsh/gateway', status: 'live' }] }])
    expect(caller(ctx, resumed, 'list').list(resumed.signal).currentDeviceId).toBe(id)
  } finally { await presence.return?.() }
})

it('lists a different profile only after the returning login reports it', async () => {
  const { ctx, hub, peer, device } = await fixture()
  const oldKey = newDeviceId()
  const newKey = newDeviceId()
  const oldId = browserProfileId(oldKey)!
  const newId = browserProfileId(newKey)!
  hub.bindLogin(peer, device)
  await reportProfile(ctx, peer, oldKey)
  await peer.dispose()

  const returning = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(returning, { ...device, lastKnownDeviceId: oldId })
  const list = () => caller(ctx, returning, 'list').list(returning.signal)
  expect(list().devices.map(row => row.id)).toEqual([oldId])
  const independent = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const otherId = newDeviceId()
  hub.bindLogin(independent, { ...device, id: otherId })
  expect(list().devices.map(row => row.id)).toEqual([oldId, otherId])
  await independent.dispose()
  await reportProfile(ctx, returning, newKey)
  expect(list().devices.map(row => row.id)).toEqual([oldId, newId])
  expect(list().currentDeviceId).toBe(newId)
})

it('updates the provisional list entry when an issuer refreshes the same login record', async () => {
  const { ctx, hub, peer, device } = await fixture()
  hub.bindLogin(peer, device)
  const key = newDeviceId()
  const id = browserProfileId(key)!
  await reportProfile(ctx, peer, key)
  await peer.dispose()

  const returning = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const list = () => caller(ctx, returning, 'list').list(returning.signal)
  hub.bindLogin(returning, device)
  expect(list().devices.map(row => row.id)).toEqual([id, device.id])
  hub.bindLogin(returning, { ...device, lastKnownDeviceId: id })
  expect(list().devices.map(row => row.id)).toEqual([id])
  expect(list().currentDeviceId).toBeNull()
  expect(hub.lookup(returning)).not.toHaveProperty('lastKnownDeviceId')
  hub.bindLogin(returning, device)
  expect(list().devices.map(row => row.id)).toEqual([id, device.id])
})

it('lists a provisional reconnect if the previous profile is not in the directory', async () => {
  const { ctx, hub, peer, device } = await fixture()
  hub.bindLogin(peer, { ...device, lastKnownDeviceId: newDeviceId() })
  expect(caller(ctx, peer, 'list').list(peer.signal).devices.map(row => row.id)).toEqual([device.id])
})

it('groups independent login Peers by a Host-verified asset while preserving their live connections', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const latest = Date.UTC(2026, 10, 26, 2)
  hub.bindLogin(peer, { ...device, loginAt: latest })
  hub.bindLogin(other, { ...device, id: newDeviceId(), loginAt: latest - 1000 })
  const first = caller(ctx, peer, 'presence').presence(peer.signal)[Symbol.asyncIterator]()
  const second = caller(ctx, other, 'presence').presence(other.signal)[Symbol.asyncIterator]()
  try {
    for (const stream of [first, second]) {
      expect((await stream.next()).value).toEqual({ hostId: hub.hostId, recognition: null })
    }
    expect(hub.lookup(peer)?.id).not.toBe(hub.lookup(other)?.id)
    const recognition = hub.registerRecognition('company/asset-inventory')
    recognition.identify(peer, 'laptop-712')
    recognition.identify(other, 'laptop-712')
    const [row] = caller(ctx, peer, 'list').list(peer.signal).devices
    expect(row).toMatchObject({ lastLoginAt: latest, states: [{ source: 'dsh/gateway', status: 'live' }] })
    expect(hub.lookup(other)?.id).toBe(row?.id)
    expect(hub.lookup(peer)?.id).toBe(row?.id)
    expect(row?.id).not.toBe(device.id)
    expect(row?.id).not.toBe('laptop-712')
    await first.return?.()
    expect(hub.hasPresence(other)).toBe(true)
    expect(hub.lookup(peer)?.states).toEqual([{ source: 'dsh/gateway', status: 'live' }])
  } finally {
    await first.return?.()
    await second.return?.()
  }
})

it('recognizes a login with its own timestamp when it shares a provisional row with another login', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const loginAt = Date.UTC(2026, 10, 26, 2)
  const later = loginAt + 1000
  hub.bindLogin(peer, { ...device, loginAt })
  hub.bindLogin(other, { ...device, loginAt: later })
  expect(hub.get(device.id)?.lastLoginAt).toBe(later)

  const policy = hub.registerRecognition('company/asset-inventory')
  policy.identify(peer, 'laptop-712')
  hub.bindLogin(peer, { ...device, platform: 'linux', loginAt: later + 1000 })
  expect(hub.lookup(peer)).toMatchObject({ platform: 'linux', lastLoginAt: loginAt })
  expect(hub.lookup(other)?.lastLoginAt).toBe(later)
})

it('uses the verifier for the active source and confines an untrusted report to the invoking Peer', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  hub.bindLogin(peer, device)
  const known = new Map([[peer, 'proof-issued-for-this-peer']])
  const verify = vi.fn((subject: PeerScope, evidence: unknown) =>
    known.get(subject) === evidence ? 'workstation-14' : undefined)
  const api = caller(ctx, peer, 'reportRecognition')
  const stream = api.presence(peer.signal)[Symbol.asyncIterator]()
  try {
    expect((await stream.next()).value).toEqual({ hostId: hub.hostId, recognition: null })
    const policy = hub.registerRecognition('company/agent', verify)
    expect((await stream.next()).value).toEqual({ hostId: hub.hostId, recognition: 'company/agent' })
    await expect(api.reportRecognition('browser-profile', 'wrong-source', peer.signal))
      .rejects.toMatchObject({ code: 'device-hub/recognition-unavailable' })
    expect(verify).not.toHaveBeenCalled()
    await api.reportRecognition('company/agent', { id: device.id }, peer.signal)
    expect(hub.lookup(peer)?.id).toBe(device.id)
    await api.reportRecognition('company/agent', 'proof-issued-for-this-peer', peer.signal)
    expect(verify).toHaveBeenLastCalledWith(peer, 'proof-issued-for-this-peer', expect.any(AbortSignal))
    const id = hub.lookup(peer)?.id
    expect(id).not.toBe(device.id)
    expect(() => { policy.identify(peer, 'different-asset') }).toThrow(expect.objectContaining({ code: 'device-hub/recognition-conflict' }))
    policy.dispose()
    await expect(api.reportRecognition('company/agent', 'proof-issued-for-this-peer', peer.signal))
      .rejects.toMatchObject({ code: 'device-hub/recognition-unavailable' })
    expect(hub.lookup(peer)?.id).toBe(id)
  } finally {
    await stream.return?.()
  }
})

it('discards verification completed after the source was replaced', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  hub.bindLogin(peer, device)
  const checked = Promise.withResolvers<string>()
  const source = hub.registerRecognition('company/inventory', () => checked.promise)
  const report = caller(ctx, peer, 'reportRecognition').reportRecognition('company/inventory', 'attestation', peer.signal)
  source.dispose()
  hub.registerRecognition('company/inventory', () => 'replacement')
  checked.resolve('outdated-asset')
  await expect(report).rejects.toThrow()
  expect(hub.lookup(peer)?.id).toBe(device.id)
})

it('withdraws a recognizer with its Cordis scope and separates identical keys from different sources', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  hub.bindLogin(peer, device)
  let retired!: DeviceRecognitionRegistration
  const plugin = ctx.plugin({
    inject: ['deviceHub'],
    apply(scope: Context) { retired = scope.deviceHub.registerRecognition('company/old-inventory') },
  })
  await plugin.await()
  retired.identify(peer, '42')
  const previous = hub.lookup(peer)?.id
  expect(() => hub.registerRecognition('company/new-inventory')).toThrow()
  await plugin.dispose()
  const second = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bindLogin(second, { ...device, id: newDeviceId() })
  const verify = vi.fn(() => '42')
  const active = hub.registerRecognition('company/new-inventory', verify)
  await expect(caller(ctx, peer, 'reportRecognition').reportRecognition('company/new-inventory', 'attempt', peer.signal))
    .rejects.toMatchObject({ code: 'device-hub/recognition-unavailable' })
  expect(verify).not.toHaveBeenCalled()
  expect(() => { retired.identify(second, '42') }).toThrow()
  active.identify(second, '42')
  expect(hub.lookup(second)?.id).not.toBe(previous)
  expect(hub.lookup(peer)?.id).toBe(previous)
})

it('preserves the public ID of an existing browser profile and rejects invalid keys', () => {
  expect(browserProfileId('f97ff18e-3076-4629-8768-7972bf420123')).toBe('53a9955f-6589-8fcc-ad09-52beb86f4c40')
  expect(browserProfileId('53a9955f-6589-8fcc-ad09-52beb86f4c40')).toBeUndefined()
})

it('accepts recognition only for bound logins with a nonempty source and key', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  const verify = vi.fn(() => 'office')
  expect(() => hub.registerRecognition('')).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_INVALID_RECOGNITION' }))
  const policy = hub.registerRecognition('inventory', verify)
  expect(() => { policy.identify(peer, 'office') }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_UNBOUND' }))
  const api = caller(ctx, peer, 'reportRecognition')
  await expect(api.reportRecognition('inventory', 'proof', peer.signal)).rejects.toMatchObject({ code: 'device-hub/unbound' })
  const release = hub.bind(peer, device)
  policy.identify(peer, 'office')
  await api.reportRecognition('inventory', 'proof', peer.signal)
  expect(verify).not.toHaveBeenCalled()
  expect(hub.lookup(peer)?.id).toBe(device.id)
  release()
  hub.bindLogin(peer, device)
  expect(() => { policy.identify(peer, '') }).toThrow(expect.objectContaining({ code: 'DEVICE_HUB_INVALID_RECOGNITION' }))
  expect(hub.lookup(peer)?.id).toBe(device.id)
})

it('cancels evidence collection when the login binding ends during verification', async () => {
  const { ctx, hub, peer, device } = await fixture(5, false)
  const issuer = ctx.plugin({ inject: ['deviceHub'], apply(scope: Context) { scope.deviceHub.bindLogin(peer, device) } })
  await issuer.await()
  const checked = Promise.withResolvers<string>()
  const cancelled = Promise.withResolvers<Event>()
  hub.registerRecognition('inventory', (_peer, _evidence, signal) => {
    signal.addEventListener('abort', cancelled.resolve, { once: true })
    return checked.promise
  })
  const report = caller(ctx, peer, 'reportRecognition').reportRecognition('inventory', 'proof', peer.signal)
  await issuer.dispose()
  await cancelled.promise
  const next = { ...device, id: newDeviceId() }
  hub.bindLogin(peer, next)
  checked.resolve('former-device')
  await expect(report).rejects.toMatchObject({ code: 'device-hub/recognition-unavailable' })
  expect(hub.lookup(peer)?.id).toBe(next.id)
})

it('revokes known credentials while another login is pending and accepts a fresh logout after recognition', async () => {
  const { ctx, hub, peer, device } = await fixture()
  const key = newDeviceId()
  const id = browserProfileId(key)!
  hub.pending({ ...device, id })
  const revokeDevice = vi.fn<DeviceLogoutProvider['revokeDevice']>().mockReturnValue({ state: 'revoked' })
  hub.registerLogoutProvider('issuer', {
    mode: 'revoke', ownsDevice: subject => subject === id, revokeDevice, onLogoutFailed: vi.fn(),
  })
  const manager = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bind(manager, { ...device, id: newDeviceId() })
  const management = caller(ctx, manager, 'requestLogout')
  expect(await management.requestLogout(id, manager.signal)).toMatchObject({ status: 'completed' })
  expect(revokeDevice).toHaveBeenCalledExactlyOnceWith(id)
  expect(caller(ctx, manager, 'list').list(manager.signal).devices).toContainEqual(expect.objectContaining({
    id, states: [{ source: 'dsh/admission', status: 'pending' }],
  }))
  hub.bindLogin(peer, device)
  const api = caller(ctx, peer, 'reportRecognition')
  const stream = api.presence(peer.signal)[Symbol.asyncIterator]()
  try {
    await stream.next()
    await api.reportRecognition('browser-profile', key, peer.signal)
    expect(revokeDevice).toHaveBeenCalledOnce()
    expect(await management.requestLogout(id, manager.signal)).toMatchObject({ status: 'completed' })
    expect(revokeDevice).toHaveBeenCalledTimes(2)
  } finally {
    await stream.return?.()
  }
})
