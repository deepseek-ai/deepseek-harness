/** Device logout requests through an authenticated manager and independently registered issuers. */
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { expect, it, vi } from 'vitest'
import { newDeviceId } from '../src/identity.ts'
import type { DeviceId, DeviceLogoutProvider, DeviceRevokeResult } from '../src/types.ts'
import { caller, fixture, gateway } from './host-fixture.ts'

async function management(maxDevices?: number) {
  const { ctx, hub, peer, fiber, device } = await fixture(maxDevices)
  hub.bind(peer, device)
  const target = { ...device, id: newDeviceId() }
  const api = caller(ctx, peer, 'requestLogout')
  const list = (viewer = peer) => caller(ctx, viewer, 'list').list(viewer.signal).devices
  const online = async () => {
    const connected = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    hub.bind(connected, target)
    await gateway(ctx, connected).next()
    return connected
  }
  return { ctx, hub, fiber, device, api, list, target: target.id, online, signal: peer.signal }
}

function provider(id: DeviceId, mode: DeviceLogoutProvider['mode'] = 'revoke') {
  return {
    mode,
    ownsDevice: vi.fn<(deviceId: DeviceId) => boolean | Promise<boolean>>(deviceId => deviceId === id),
    revokeDevice: vi.fn<DeviceLogoutProvider['revokeDevice']>().mockReturnValue({ state: 'revoked' }),
    onLogoutFailed: vi.fn(),
  }
}

it('revokes all participating issuers even when the first closes the target’s gateway connection', async () => {
  const { ctx, hub, api, list, device, target, online, signal } = await management()
  const managed = await online()
  const independent = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  hub.bind(independent, { ...device, id: target })
  const headers = new Headers({ authorization: 'Bearer independent' })
  ctx.connection.authentication.register({
    authenticate: request => request.headers instanceof Headers && request.headers.get('authorization') === 'Bearer independent'
      ? independent : undefined,
  })
  const token = provider(target), ssh = provider(target), other = provider(device.id)
  token.revokeDevice.mockImplementation(async () => {
    await managed.dispose()
    return { state: 'revoked' }
  })
  hub.registerLogoutProvider('token', token)
  hub.registerLogoutProvider('ssh', ssh)
  hub.registerLogoutProvider('other', other)
  expect(await api.requestLogout(target, signal)).toEqual({
    deviceId: target, status: 'completed', issuers: [{ issuer: 'token', state: 'revoked' }, { issuer: 'ssh', state: 'revoked' }],
  })
  expect(token.revokeDevice).toHaveBeenCalledExactlyOnceWith(target)
  expect(ssh.revokeDevice).toHaveBeenCalledExactlyOnceWith(target)
  expect(other.revokeDevice).not.toHaveBeenCalled()
  expect(managed.signal.aborted).toBe(true)
  expect(ctx.connection.authentication.authenticate({ headers })).toEqual({ peer: independent })
  expect(hub.lookup(independent)?.id).toBe(target)
  expect(list()).toContainEqual(expect.objectContaining({ id: target }))
  await independent.dispose()
  expect(list()).toContainEqual(expect.objectContaining({ id: target }))
})

it('lists an offline device until logout completes and lists the same ID again after a fresh login', async () => {
  const { ctx, hub, api, list, device, target, online, signal } = await management()
  const viewer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const disconnected = await online()
  await disconnected.dispose()
  expect(list(viewer)).toContainEqual(expect.objectContaining({
    id: target, states: [{ source: 'dsh/gateway', status: 'disconnected' }],
  }))

  const issuer = provider(target)
  issuer.revokeDevice.mockImplementation(() => {
    issuer.ownsDevice.mockReturnValue(false)
    return { state: 'revoked' }
  })
  hub.registerLogoutProvider('issuer', issuer)
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(list(viewer).map(row => row.id)).toEqual([device.id])
  expect(await api.requestLogout(target, signal)).toEqual({ status: 'rejected', reason: 'not-found' })
  expect(hub.get(target)?.id).toBe(target)

  await online()
  expect(list(viewer)).toContainEqual(expect.objectContaining({
    id: target, states: [{ source: 'dsh/gateway', status: 'live' }],
  }))
})

it('keeps an offline login established while the previous login’s revocation was in flight', async () => {
  const { hub, api, list, target, online, signal } = await management()
  const previous = await online()
  const issuer = provider(target)
  issuer.revokeDevice.mockImplementationOnce(async () => {
    await previous.dispose()
    const fresh = await online()
    await fresh.dispose()
    return { state: 'revoked' }
  })
  hub.registerLogoutProvider('issuer', issuer)
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(list()).toContainEqual(expect.objectContaining({
    id: target, states: [{ source: 'dsh/gateway', status: 'disconnected' }],
  }))
})

it('rejects a self logout and requests from Peers with no identified device', async () => {
  const { ctx, hub, api, device, target, signal } = await management()
  const plugin = provider(target)
  hub.registerLogoutProvider('test', plugin)
  await expect(api.requestLogout(device.id, signal)).rejects.toMatchObject({ code: 'device-hub/current-device' })
  const unknown = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const manage = (peer: PeerScope) => caller(ctx, peer, 'requestLogout').requestLogout(target, peer.signal)
  await expect(manage(unknown)).rejects.toMatchObject({ code: 'device-hub/device-required' })
  hub.bindLogin(unknown, { ...device, id: newDeviceId() })
  await expect(manage(unknown)).rejects.toMatchObject({ code: 'device-hub/device-required' })
  expect(plugin.ownsDevice).not.toHaveBeenCalled()
})

it('revokes credentials known to an issuer when the directory has no row for the device', async () => {
  const { hub, api, target, signal } = await management()
  const plugin = provider(target)
  hub.registerLogoutProvider('test', plugin)
  expect(await api.requestLogout(newDeviceId(), signal)).toEqual({ status: 'rejected', reason: 'not-found' })
  expect(hub.get(target)).toBeUndefined()
  expect(await api.requestLogout(target, signal)).toEqual({ deviceId: target, status: 'completed', issuers: [{ issuer: 'test', state: 'revoked' }] })
  expect(plugin.revokeDevice).toHaveBeenCalledExactlyOnceWith(target)
  expect(hub.get(target)).toBeUndefined()
})

it('removes a login whose issuer closed all its Peers before any Gateway connected', async () => {
  const { ctx, hub, api, list, device, target, signal } = await management()
  const peers = Array.from({ length: 2 }, () => ctx.connection.createPeer({ principal: { kind: 'owner' } }))
  for (const peer of peers) hub.bind(peer, { ...device, id: target })
  expect(list()).toContainEqual(expect.objectContaining({ id: target, states: [{ source: 'dsh/admission', status: 'preparing' }] }))
  const issuer = provider(target)
  issuer.revokeDevice.mockImplementation(async () => {
    await Promise.all(peers.map(peer => peer.dispose()))
    return { state: 'revoked' }
  })
  hub.registerLogoutProvider('issuer', issuer)
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(list().map(row => row.id)).toEqual([device.id])
})

it('reports an online device with no registered issuer or only disabled issuers', async () => {
  const { hub, api, target, online, signal } = await management()
  await online()
  expect(await api.requestLogout(target, signal)).toEqual({ status: 'rejected', reason: 'no-known-issuer' })
  const disabled = provider(target, 'none')
  hub.registerLogoutProvider('disabled', disabled)
  expect(await api.requestLogout(target, signal)).toEqual({ status: 'rejected', reason: 'unsupported' })
  hub.registerLogoutProvider('enabled', provider(target))
  expect(await api.requestLogout(target, signal)).toEqual({
    deviceId: target, status: 'failed', issuers: [{ issuer: 'disabled', state: 'unsupported' }, { issuer: 'enabled', state: 'revoked' }],
  })
  expect(disabled.revokeDevice).not.toHaveBeenCalled()
})

it.each(['partial', 'failed'] as const)('returns a reported %s outcome with each issuer’s own details', async (state) => {
  const { hub, api, list, target, online, signal } = await management()
  const connected = await online()
  const cookie = provider(target), ssh = provider(target)
  const cookieDetails = { revokedCookies: 2, retryable: true }
  const sshDetails = state === 'partial' ? ['agent-disconnected', 1] : null
  cookie.revokeDevice.mockReturnValue({ state, details: cookieDetails })
  ssh.revokeDevice.mockImplementation(async () => {
    await connected.dispose()
    return { state: 'revoked', details: sshDetails }
  })
  hub.registerLogoutProvider('cookie', cookie)
  hub.registerLogoutProvider('ssh', ssh)
  expect(await api.requestLogout(target, signal)).toEqual({
    deviceId: target, status: 'failed', issuers: [
      { issuer: 'cookie', state, details: cookieDetails },
      { issuer: 'ssh', state: 'revoked', details: sshDetails },
    ],
  })
  expect(cookie.onLogoutFailed).not.toHaveBeenCalled()
  expect(ssh.onLogoutFailed).not.toHaveBeenCalled()
  expect(list()).toContainEqual(expect.objectContaining({
    id: target, states: [{ source: 'dsh/gateway', status: 'disconnected' }],
  }))
})

function nestedArray(depth: number): JsonValue {
  let value: JsonValue = null
  for (let level = 0; level < depth; level++) value = [value]
  return value
}

it.each([
  { input: 'a non-finite number', details: Number.NaN },
  { input: 'a nested __proto__ key', details: [Object.fromEntries([['__proto__', 'label']])] },
  { input: 'a 5000-level array the wire decoder cannot read', details: nestedArray(5_000) },
])('isolates $input in issuer details and snapshots the other issuer’s result', async ({ details }) => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const invalid = provider(target), valid = provider(target)
  const counts = { revoked: 3 }
  invalid.revokeDevice.mockReturnValue({ state: 'revoked', details })
  valid.revokeDevice.mockReturnValue({ state: 'revoked', details: { counts } })
  hub.registerLogoutProvider('invalid', invalid)
  hub.registerLogoutProvider('valid', valid)
  const result = await api.requestLogout(target, signal)
  counts.revoked = 4
  expect(result).toEqual({
    deviceId: target, status: 'failed', issuers: [
      { issuer: 'invalid', state: 'failed' },
      { issuer: 'valid', state: 'revoked', details: { counts: { revoked: 3 } } },
    ],
  })
  expect(invalid.onLogoutFailed).toHaveBeenCalledExactlyOnceWith({
    deviceId: target, issuer: 'invalid', code: 'DEVICE_HUB_REVOKE_FAILED',
  }, expect.any(Error))
  expect(valid.onLogoutFailed).not.toHaveBeenCalled()
})

it.each(['ownership', 'revocation'] as const)('returns a private %s failure to its issuer and a final result to the caller', async (failure) => {
  const { hub, api, target, online, signal } = await management()
  const peer = await online()
  const successful = provider(target), unsuccessful = provider(target)
  const cause = new Error('private issuer detail')
  const method = failure === 'ownership' ? unsuccessful.ownsDevice : unsuccessful.revokeDevice
  method.mockRejectedValueOnce(cause)
  hub.registerLogoutProvider('successful', successful)
  hub.registerLogoutProvider('unsuccessful', unsuccessful)
  const result = await api.requestLogout(target, signal)
  expect(result).toEqual({
    status: 'failed', deviceId: target, issuers: [{ issuer: 'successful', state: 'revoked' }, { issuer: 'unsuccessful', state: 'failed' }],
  })
  expect(unsuccessful.onLogoutFailed).toHaveBeenCalledWith({
    deviceId: target, issuer: 'unsuccessful', code: failure === 'ownership' ? 'DEVICE_HUB_OWNERSHIP_FAILED' : 'DEVICE_HUB_REVOKE_FAILED',
  }, cause)
  expect(successful.onLogoutFailed).not.toHaveBeenCalled()
  await peer.dispose()
  await online()
  expect(unsuccessful.ownsDevice).toHaveBeenCalledOnce()
  expect(unsuccessful.revokeDevice).toHaveBeenCalledTimes(failure === 'ownership' ? 0 : 1)

  successful.ownsDevice.mockReturnValue(false)
  expect(await api.requestLogout(target, signal)).toEqual({
    deviceId: target, status: 'completed', issuers: [{ issuer: 'unsuccessful', state: 'revoked' }],
  })
  expect(successful.revokeDevice).toHaveBeenCalledOnce()
})

it('refuses an overlapping request until the active logout finishes', async () => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const plugin = provider(target)
  const entered = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<DeviceRevokeResult>()
  plugin.revokeDevice.mockImplementationOnce(() => { entered.resolve(undefined); return finish.promise })
  hub.registerLogoutProvider('token', plugin)
  const first = api.requestLogout(target, signal)
  await entered.promise
  try {
    expect(await api.requestLogout(target, signal)).toEqual({ status: 'rejected', reason: 'in-progress' })
  } finally { finish.resolve({ state: 'revoked' }) }
  expect(await first).toMatchObject({ status: 'completed' })
  expect(plugin.revokeDevice).toHaveBeenCalledOnce()
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(plugin.revokeDevice).toHaveBeenCalledTimes(2)
})

it('rejects a new request immediately while the disconnected device’s earlier revocation finishes', async () => {
  const { hub, api, target, online, signal } = await management()
  const peer = await online()
  const plugin = provider(target)
  const disconnected = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<undefined>()
  plugin.revokeDevice.mockImplementationOnce(async () => {
    await peer.dispose()
    disconnected.resolve(undefined)
    await finish.promise
    return { state: 'revoked' }
  })
  hub.registerLogoutProvider('issuer', plugin)
  const first = api.requestLogout(target, signal)
  try {
    await disconnected.promise
    expect(await api.requestLogout(target, signal)).toEqual({ status: 'rejected', reason: 'in-progress' })
  } finally { finish.resolve(undefined) }
  expect(await first).toMatchObject({ status: 'completed' })
  expect(plugin.revokeDevice).toHaveBeenCalledOnce()
})

it.each([
  { mode: 'revoke', owns: true, evict: false, outcome: 'completed' },
  { mode: 'revoke', owns: true, evict: true, outcome: 'completed' },
  { mode: 'revoke', owns: false, evict: false, outcome: 'no-known-issuer' },
  { mode: 'none', owns: true, evict: false, outcome: 'unsupported' },
  { mode: 'revoke', owns: false, evict: true, outcome: 'not-found' },
] as const)('returns $outcome when the device disconnects during discovery (eviction=$evict)', async ({ mode, owns, evict, outcome }) => {
  const { ctx, hub, api, device, target, online, signal } = await management(1)
  const peer = await online()
  const plugin = provider(target, mode)
  plugin.ownsDevice.mockImplementationOnce(async () => {
    await peer.dispose()
    if (evict) {
      const newer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      hub.bind(newer, { ...device, id: newDeviceId() })
      await newer.dispose()
    }
    return owns
  })
  hub.registerLogoutProvider('issuer', plugin)
  const result = await api.requestLogout(target, signal)
  if (evict) expect(hub.get(target)).toBeUndefined()
  if (outcome === 'completed') {
    expect(result).toEqual({ deviceId: target, status: 'completed', issuers: [{ issuer: 'issuer', state: 'revoked' }] })
    expect(plugin.revokeDevice).toHaveBeenCalledExactlyOnceWith(target)
  } else {
    expect(result).toEqual({ status: 'rejected', reason: outcome })
    expect(plugin.revokeDevice).not.toHaveBeenCalled()
  }
})

it.each([true, false])('revokes credentials identified during discovery when the earlier ownership result was %s', async (ownedBefore) => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const newlyIdentified = provider(target), other = provider(target)
  const discovering = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<boolean>()
  newlyIdentified.ownsDevice.mockReturnValue(ownedBefore)
  other.ownsDevice.mockImplementationOnce(() => { discovering.resolve(undefined); return finish.promise })
  hub.registerLogoutProvider('newly-identified', newlyIdentified)
  hub.registerLogoutProvider('other', other)
  const request = api.requestLogout(target, signal)
  try {
    await discovering.promise
    expect(newlyIdentified.ownsDevice).toHaveBeenCalledOnce()
    newlyIdentified.ownsDevice.mockReturnValue(true)
    hub.notifyDeviceCredentialsChanged('newly-identified', target)
  } finally { finish.resolve(true) }
  const result = await request
  if (result.status !== 'completed') throw new Error('Expected both issuers to revoke their credentials')
  expect(result.issuers).toContainEqual({ issuer: 'newly-identified', state: 'revoked' })
  expect(newlyIdentified.revokeDevice).toHaveBeenCalledExactlyOnceWith(target)
})

it('requires a fresh request for an existing credential identified after its issuer revoked the known ones', async () => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const credentials = new Set(['known', 'unidentified'])
  const identified = new Set(['known'])
  const first = provider(target), second = provider(target)
  const firstRevoked = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<DeviceRevokeResult>()
  first.revokeDevice.mockImplementation(() => {
    const countBefore = credentials.size
    for (const credential of identified) credentials.delete(credential)
    firstRevoked.resolve(undefined)
    return { state: 'revoked', details: { revokedCount: countBefore - credentials.size } }
  })
  second.revokeDevice.mockImplementationOnce(() => finish.promise)
  hub.registerLogoutProvider('first', first)
  hub.registerLogoutProvider('second', second)
  const request = api.requestLogout(target, signal)
  try {
    await firstRevoked.promise
    identified.add('unidentified')
    hub.notifyDeviceCredentialsChanged('first', target)
  } finally { finish.resolve({ state: 'revoked' }) }
  expect(await request).toEqual({
    deviceId: target, status: 'failed', issuers: [
      { issuer: 'first', state: 'failed', details: { revokedCount: 1 } },
      { issuer: 'second', state: 'revoked' },
    ],
  })
  expect(credentials).toEqual(new Set(['unidentified']))
  expect(first.revokeDevice).toHaveBeenCalledOnce()
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(credentials.size).toBe(0)
})

it.each([
  { mode: 'revoke', state: 'failed' },
  { mode: 'none', state: 'unsupported' },
] as const)('includes a new $mode issuer that identifies a credential during revocation', async ({ mode, state }) => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const initial = provider(target), added = provider(target, mode)
  const revoking = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<DeviceRevokeResult>()
  initial.revokeDevice.mockImplementationOnce(() => { revoking.resolve(undefined); return finish.promise })
  hub.registerLogoutProvider('initial', initial)
  const request = api.requestLogout(target, signal)
  try {
    await revoking.promise
    hub.notifyDeviceCredentialsChanged('unregistered', target)
    hub.registerLogoutProvider('added', added)
    hub.notifyDeviceCredentialsChanged('added', target)
  } finally { finish.resolve({ state: 'revoked' }) }
  expect(await request).toEqual({
    deviceId: target, status: 'failed', issuers: [{ issuer: 'initial', state: 'revoked' }, { issuer: 'added', state }],
  })
  expect(added.revokeDevice).not.toHaveBeenCalled()
})

it('requires a fresh request when an enabled issuer identifies credentials after replacing one that declined logout', async () => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const disabled = provider(target, 'none'), replacement = provider(target), other = provider(target)
  const discovering = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<boolean>()
  other.ownsDevice.mockReturnValue(false).mockImplementationOnce(() => { discovering.resolve(undefined); return finish.promise })
  const release = hub.registerLogoutProvider('issuer', disabled)
  hub.registerLogoutProvider('other', other)
  const request = api.requestLogout(target, signal)
  try {
    await discovering.promise
    expect(disabled.ownsDevice).toHaveBeenCalledExactlyOnceWith(target)
    release()
    hub.registerLogoutProvider('issuer', replacement)
    hub.notifyDeviceCredentialsChanged('issuer', target)
  } finally { finish.resolve(false) }
  expect(await request).toEqual({ deviceId: target, status: 'failed', issuers: [{ issuer: 'issuer', state: 'failed' }] })
  expect(replacement.revokeDevice).not.toHaveBeenCalled()
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(replacement.revokeDevice).toHaveBeenCalledExactlyOnceWith(target)
})

it.each([true, false])('discards a withdrawn registration’s ownership report (%s) and requires a new request for its replacement', async (owns) => {
  const { ctx, hub, api, target, online, signal } = await management()
  await online()
  const old = provider(target), replacement = provider(target)
  const entered = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<boolean>()
  old.ownsDevice.mockImplementationOnce(() => { entered.resolve(undefined); return finish.promise })
  const plugin = ctx.plugin({ inject: ['deviceHub'], apply(scope: Context) { scope.deviceHub.registerLogoutProvider('issuer', old) } })
  await plugin.await()
  expect(() => hub.registerLogoutProvider('issuer', replacement)).toThrow('Duplicate')
  const request = api.requestLogout(target, signal)
  try {
    await entered.promise
    await plugin.dispose()
    hub.registerLogoutProvider('issuer', replacement)
  } finally { finish.resolve(owns) }
  expect(await request).toEqual({ deviceId: target, status: 'failed', issuers: [{ issuer: 'issuer', state: 'failed' }] })
  expect(old.revokeDevice).not.toHaveBeenCalled()
  expect(replacement.revokeDevice).not.toHaveBeenCalled()
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'completed' })
  expect(replacement.revokeDevice).toHaveBeenCalledOnce()
})

it.each(['ownership', 'revocation'] as const)('skips an issuer withdrawn before its %s callback begins', async (stage) => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const first = provider(target), later = provider(target)
  hub.registerLogoutProvider('first', first)
  const off = hub.registerLogoutProvider('later', later)
  if (stage === 'ownership') first.ownsDevice.mockImplementationOnce(() => { off(); return true })
  else first.revokeDevice.mockImplementationOnce(() => { off(); return { state: 'revoked' } })
  expect(await api.requestLogout(target, signal)).toEqual({
    deviceId: target, status: 'failed', issuers: [{ issuer: 'first', state: 'revoked' }, { issuer: 'later', state: 'failed' }],
  })
  expect(later.ownsDevice).toHaveBeenCalledTimes(stage === 'ownership' ? 0 : 1)
  expect(later.revokeDevice).not.toHaveBeenCalled()
})

it('keeps a withdrawn issuer’s private failure out of its replacement', async () => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const former = provider(target), replacement = provider(target)
  const off = hub.registerLogoutProvider('issuer', former)
  former.revokeDevice.mockImplementationOnce(() => {
    off()
    hub.registerLogoutProvider('issuer', replacement)
    return Promise.reject(new Error('former issuer private failure'))
  })
  expect(await api.requestLogout(target, signal)).toMatchObject({ status: 'failed' })
  expect(former.onLogoutFailed).not.toHaveBeenCalled()
  expect(replacement.onLogoutFailed).not.toHaveBeenCalled()
  expect(replacement.revokeDevice).not.toHaveBeenCalled()
})

it('omits the former issuer’s details when its replacement identifies credentials during revocation', async () => {
  const { hub, api, target, online, signal } = await management()
  await online()
  const former = provider(target), replacement = provider(target)
  const off = hub.registerLogoutProvider('issuer', former)
  former.revokeDevice.mockImplementationOnce(() => {
    off()
    hub.registerLogoutProvider('issuer', replacement)
    hub.notifyDeviceCredentialsChanged('issuer', target)
    return { state: 'revoked', details: { retiredGrants: 3 } }
  })
  expect(await api.requestLogout(target, signal)).toEqual({
    deviceId: target, status: 'failed', issuers: [{ issuer: 'issuer', state: 'failed' }],
  })
  expect(replacement.revokeDevice).not.toHaveBeenCalled()
})

it('delivers a failure during Hub unload and finishes unloading after the issuer handles it', async () => {
  const { ctx, hub, api, fiber, target, online, signal } = await management()
  const peer = await online()
  const stream = gateway(ctx, peer)
  await stream.next()
  const issuer = provider(target)
  const started = Promise.withResolvers<undefined>(), revocation = Promise.withResolvers<DeviceRevokeResult>()
  issuer.revokeDevice.mockImplementationOnce(() => { started.resolve(undefined); return revocation.promise })
  const finish = Promise.withResolvers<undefined>()
  const reportError = new Error('issuer report failed')
  issuer.onLogoutFailed.mockImplementation(async () => { await finish.promise; throw reportError })
  hub.registerLogoutProvider('token', issuer)
  const warn = vi.spyOn(ctx.logger, 'warn')
  const request = api.requestLogout(target, signal)
  await started.promise
  const ended = expect(stream.next()).rejects.toMatchObject({ code: 'device-hub/disposed' })
  const unloaded = vi.fn()
  const disposing = fiber.dispose().then(unloaded)
  const cause = new Error('revocation failed')
  try { await ended } finally { revocation.reject(cause) }
  try {
    expect(await request).toMatchObject({ status: 'failed' })
    expect(issuer.onLogoutFailed).toHaveBeenCalledExactlyOnceWith({
      deviceId: target, issuer: 'token', code: 'DEVICE_HUB_REVOKE_FAILED',
    }, cause)
    await setImmediate()
    expect(unloaded).not.toHaveBeenCalled()
  } finally {
    finish.resolve(undefined)
    await disposing
  }
  expect(unloaded).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalledWith('Device logout failure report failed', reportError)
})
