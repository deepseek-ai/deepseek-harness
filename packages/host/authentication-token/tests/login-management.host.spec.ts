/** Token admits signed credentials and revokes all credentials bound to the selected device. */
import { createHash } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { newDeviceId } from '@deepseek-ai/dsh-device-hub/identity'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'
import type { BrowserSessionCredential } from '../src/browser-auth.ts'
import { TokenLogins } from '../src/login-management.ts'
import { openLoginStore } from '../src/login-store.ts'
import { RecordCredentials } from './browser-credentials.ts'

class SharedCredentials extends RecordCredentials {
  get scope() { return this.ctx }
}
function cookie(label: string): BrowserSessionCredential {
  const fingerprint = createHash('sha256').update(label).digest('base64url')
  return {
    version: 1, authority: 'localhost:8080', deviceId: newDeviceId(),
    deviceKind: 'browser', fingerprint, issuedAt: Date.now() - 100, expiresAt: Date.now() + 100_000,
  }
}
async function setup(credentials = new SharedCredentials()) {
  const options = {
    hasPeer: vi.fn<(fingerprint: string) => boolean>().mockReturnValue(false),
    disconnect: vi.fn<(fingerprint: string) => Promise<void>>().mockResolvedValue(undefined),
    onBinding: vi.fn<(id: DeviceId) => void>(), onDiagnostic: vi.fn<(code: string) => void>(), onCloseError: vi.fn(),
  }
  const store = await openLoginStore(credentials.scope, 'signer', () => 'listener', options.disconnect)
  const logins = new TokenLogins(store, options)
  onTestFinished(() => logins.close())
  return { credentials, options, store, logins }
}

it('retains the identified device when presence arrives before the initial login write completes', async () => {
  const { logins, store } = await setup()
  const login = cookie('first request')
  const profile = newDeviceId()
  expect(logins.admit(login)).toEqual({ state: 'allowed' })
  logins.identifyDevice(login.fingerprint, profile)
  expect(await logins.issue(login)).toEqual({ state: 'allowed', lastKnownDeviceId: profile })
  expect(store.get(login.fingerprint)?.deviceId).toBe(profile)
  expect(logins.ownsDevice(login.deviceId)).toBe(false)
})

it('revokes both credentials of the browser profile and leaves a different device signed in', async () => {
  const { logins, credentials, options } = await setup()
  const [first, second, survivor] = ['first', 'second', 'other'].map(cookie)
  const profile = newDeviceId()
  for (const credential of [first!, second!, survivor!]) await logins.issue(credential)
  for (const credential of [first!, second!]) logins.identifyDevice(credential.fingerprint, profile)
  expect(logins.ownsDevice(profile)).toBe(true)
  expect(options.onBinding.mock.calls).toEqual([[profile], [profile]])
  expect(await logins.revokeDevice(profile)).toEqual({ state: 'revoked' })
  expect(logins.admit(survivor!)).toEqual({ state: 'allowed' })
  expect(logins.admit(first!)).toEqual({ state: 'revoked' })
  expect(logins.admit(second!)).toEqual({ state: 'revoked' })
  expect(logins.ownsDevice(profile)).toBe(false)
  expect(options.disconnect.mock.calls).toEqual([[first!.fingerprint], [second!.fingerprint]])
  const { logins: restored } = await setup(credentials)
  expect(restored.admit({ ...first!, expiresAt: first!.expiresAt + 100 })).toEqual({ state: 'revoked' })
  expect(await restored.issue({ ...second!, expiresAt: second!.expiresAt + 100 })).toEqual({ state: 'revoked' })
  expect(restored.ownsDevice(survivor!.deviceId)).toBe(true)
  const later = cookie('fresh sign in')
  await restored.issue(later)
  restored.identifyDevice(later.fingerprint, profile)
  expect(restored.admit(later)).toEqual({ state: 'allowed', lastKnownDeviceId: profile })
  await restored.revokeDevice(profile)
  expect(restored.admit(later)).toEqual({ state: 'revoked' })
})

it('holds admission through the revocation write and preserves committed denials when transport cleanup fails', async () => {
  const { logins, store, options } = await setup()
  const target = cookie('target')
  await logins.issue(target)
  const gate = Promise.withResolvers<undefined>()
  const revoke = store.revokeDevice.bind(store)
  vi.spyOn(store, 'revokeDevice').mockImplementationOnce(async (...args) => { await gate.promise; return revoke(...args) })
  options.hasPeer.mockReturnValue(true)
  options.disconnect.mockRejectedValueOnce(new Error('transport cleanup'))
  const first = logins.revokeDevice(target.deviceId)
  expect(logins.admit(target)).toEqual({ state: 'unavailable' })
  gate.resolve(undefined)
  expect(await first).toEqual({ state: 'partial' })
  expect(options.onCloseError).toHaveBeenCalledWith(new Error('transport cleanup'))
  expect(logins.ownsDevice(target.deviceId)).toBe(true)
  expect(logins.admit(target)).toEqual({ state: 'revoked' })
  await logins.revokeDevice(target.deviceId)
  expect(options.disconnect).toHaveBeenCalledTimes(2)
})

it('retries a failed connection close when a later logout also revokes a new login for the same device', async () => {
  const { logins, options } = await setup()
  const first = cookie('first')
  const later = cookie('later')
  const profile = newDeviceId()
  await logins.issue(first)
  logins.identifyDevice(first.fingerprint, profile)
  options.disconnect.mockRejectedValueOnce(new Error('transport cleanup'))
  expect(await logins.revokeDevice(profile)).toEqual({ state: 'partial' })

  await logins.issue(later)
  logins.identifyDevice(later.fingerprint, profile)
  options.disconnect.mockClear()
  await logins.revokeDevice(profile)
  expect(options.disconnect.mock.calls).toEqual([[first.fingerprint], [later.fingerprint]])
  expect(logins.admit(first)).toEqual({ state: 'revoked' })
  expect(logins.admit(later)).toEqual({ state: 'revoked' })
})

it('keeps an authenticated browser usable after an advisory binding fails and retries on its next admission', async () => {
  const { logins, options, store } = await setup()
  const target = cookie('target')
  vi.spyOn(store, 'bind').mockRejectedValueOnce(new Error('disk busy'))
  expect(await logins.issue(target)).toEqual({ state: 'allowed' })
  expect(options.onDiagnostic).toHaveBeenCalledWith('TOKEN_LOGIN_WRITE_UNAVAILABLE')
  expect(logins.admit(target)).toEqual({ state: 'allowed' })
  await vi.waitFor(() => { expect(store.get(target.fingerprint)?.deviceId).toBe(target.deviceId) })
})

it('recovers the credential store when a device logout is retried without another Cookie request', async () => {
  const { credentials, logins } = await setup()
  const target = cookie('target')
  await logins.issue(target)
  const [entry] = await credentials.listRecords()
  const record = await credentials.readRecord(entry!.key)
  const warning = vi.spyOn(credentials.scope.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(credentials, 'readRecord').mockRejectedValueOnce(new Error('store is unavailable'))
  await credentials.modifyRecord(entry!.key, async () => record)
  await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('Token could not refresh browser logout decisions', expect.any(Error)) })

  const refresh = vi.spyOn(credentials, 'modifyRecord')
  await expect(logins.revokeDevice(target.deviceId)).rejects.toMatchObject({ code: 'TOKEN_LOGIN_UNAVAILABLE' })
  await vi.waitFor(() => { expect(refresh).toHaveBeenCalledExactlyOnceWith(entry!.key, expect.any(Function)) })
  await vi.waitFor(() => { expect(logins.ownsDevice(target.deviceId)).toBe(true) })
  await expect(logins.revokeDevice(target.deviceId)).resolves.toEqual({ state: 'revoked' })
  expect(logins.admit(target)).toEqual({ state: 'revoked' })
})

it('retains an expired credential while its admitted transport is live', async () => {
  const { logins, options } = await setup()
  const expired = cookie('still connected')
  await logins.issue(expired)
  options.hasPeer.mockReturnValue(true)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expired.expiresAt + 1)
  onTestFinished(() => { clock.mockRestore() })
  expect(logins.ownsDevice(expired.deviceId)).toBe(true)
  await logins.revokeDevice(expired.deviceId)
  expect(options.disconnect).toHaveBeenCalledWith(expired.fingerprint)
})

it('persists an identified browser profile when credential storage becomes available again', async () => {
  const { logins, store } = await setup()
  const target = cookie('target')
  logins.identifyDevice(target.fingerprint, target.deviceId)
  await logins.issue(target)
  vi.spyOn(store, 'available').mockReturnValueOnce(false)
  const device = newDeviceId()
  logins.identifyDevice(target.fingerprint, device)
  expect(store.get(target.fingerprint)?.deviceId).toBe(target.deviceId)
  await logins.issue(target)
  expect(store.get(target.fingerprint)?.deviceId).toBe(device)
})

it('forgets idle expired credentials while still recognizing another expired credential with an active transport', async () => {
  const { logins, options, credentials } = await setup()
  const used = cookie('open')
  const idle = cookie('offline')
  await logins.issue(used)
  await logins.issue(idle)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Math.max(used.expiresAt, idle.expiresAt) + 1)
  onTestFinished(() => { clock.mockRestore() })
  options.hasPeer.mockImplementation(fingerprint => fingerprint === used.fingerprint)
  expect(logins.ownsDevice(idle.deviceId)).toBe(false)
  options.hasPeer.mockReturnValue(false)
  expect(logins.ownsDevice(used.deviceId)).toBe(false)
  const restored = await setup(credentials)
  restored.options.hasPeer.mockImplementation(fingerprint => fingerprint === used.fingerprint)
  expect(restored.logins.ownsDevice(used.deviceId)).toBe(true)
  expect(restored.logins.ownsDevice(idle.deviceId)).toBe(false)
})

it('keeps admission blocked while a second revocation is awaiting confirmation', async () => {
  const { logins, store } = await setup()
  const target = cookie('concurrent')
  await logins.issue(target)
  const first = Promise.withResolvers<readonly string[]>()
  const second = Promise.withResolvers<readonly string[]>()
  vi.spyOn(store, 'revokeDevice').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const begin = logins.revokeDevice(target.deviceId)
  const next = logins.revokeDevice(target.deviceId)
  first.resolve([])
  await begin
  expect(logins.admit(target)).toEqual({ state: 'unavailable' })
  second.resolve([])
  await next
  expect(logins.admit(target)).toEqual({ state: 'allowed' })
})

it('withholds a longer-lived cookie if the signer cannot confirm its revocation horizon', async () => {
  const { logins, options, store } = await setup()
  const target = cookie('longer lifetime')
  vi.spyOn(store, 'ensureLifetime').mockRejectedValueOnce(new Error('cannot confirm lifetime'))
  expect(await logins.issue(target)).toEqual({ state: 'unavailable' })
  expect(options.onDiagnostic).toHaveBeenCalledWith('TOKEN_LOGIN_LIFETIME_UNAVAILABLE')
  expect(await logins.issue(target)).toEqual({ state: 'allowed' })
})
