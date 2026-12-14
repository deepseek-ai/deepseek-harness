/** Token credential revocations survive writer restarts. */
import { randomBytes, randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { DeviceId } from '@deepseek-ai/dsh-device-hub/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { openLoginStore } from '../src/login-store.ts'
import { RecordCredentials } from './browser-credentials.ts'

class SharedCredentials extends RecordCredentials {
  get scope() { return this.ctx }
}

const fingerprint = () => randomBytes(32).toString('base64url')
const device = () => brandString<DeviceId>(randomUUID())
const expiresAt = Date.now() + 86400_000

async function open(credentials: SharedCredentials, directory = 'listener', realm = 'signer') {
  const restricted = vi.fn<(fingerprint: string) => Promise<void>>().mockResolvedValue(undefined)
  const store = await openLoginStore(credentials.scope, realm, () => directory, restricted)
  onTestFinished(() => store.close())
  return { store, restricted }
}

it('atomically revokes this listener’s bindings and includes new logins in the next request after restart', async () => {
  const provider = new SharedCredentials()
  const { store } = await open(provider)
  const otherListener = await open(provider, 'other')
  const anotherSigner = await open(provider, 'listener', 'other signer')
  const [first, second, other, later] = [fingerprint(), fingerprint(), fingerprint(), fingerprint()] as const
  const deviceId = device()
  const binding = { deviceId, expiresAt }
  await store.bind(first, binding)
  await otherListener.store.bind(other, binding)
  expect(await store.revokeDevice(deviceId, new Map([[second, binding]]))).toEqual([first, second])
  expect(store.get(other)?.revoked).toBe(false)
  expect(store.get(second)?.revoked).toBe(true)
  expect(anotherSigner.store.get(first)).toBeUndefined()
  await vi.waitFor(() => { expect(otherListener.restricted.mock.calls).toEqual([[first], [second]]) })

  const restarted = (await open(provider)).store
  await restarted.bind(later, binding)
  expect(restarted.get(later)?.revoked).toBe(false)
  expect(await restarted.revokeDevice(deviceId, new Map())).toEqual([first, second, later])
  expect(restarted.get(later)?.revoked).toBe(true)
  await restarted.bind(first, { deviceId: device(), expiresAt })
  expect(restarted.get(first)?.revoked).toBe(true)
})

it('preserves unchanged credentials after an unconfirmed write and never accepts malformed durable state', async () => {
  const credentials = new SharedCredentials()
  const { store } = await open(credentials)
  const id = fingerprint()
  const deviceId = device()
  await store.bind(id, { deviceId, expiresAt })
  credentials.discardWrites = true
  await expect(store.revokeDevice(deviceId, new Map())).rejects.toMatchObject({ code: 'TOKEN_LOGIN_WRITE_FAILED' })
  expect(store.get(id)?.revoked).toBe(false)
  credentials.discardWrites = false
  const [entry] = await credentials.listRecords()
  await credentials.modifyRecord(entry!.key, async () => ({ kind: 'grant', payload: { version: 1 } }))
  await vi.waitFor(() => { expect(store.available()).toBe(false) })
  expect(() => store.get(id)).toThrow(expect.objectContaining({ code: 'TOKEN_LOGIN_UNAVAILABLE' }))
  await expect(store.reopen()).rejects.toMatchObject({ code: 'TOKEN_LOGIN_INVALID_RECORD' })
  await credentials.modifyRecord(entry!.key, async () => ({ kind: 'grant', payload: { version: 1, maxLifetimeMs: 0, credentials: {}, receipts: {} } }))
  await store.reopen()
  expect(store.get(id)).toBeUndefined()
})

it('rejects an unsupported journal on activation and leaves the record intact', async () => {
  const credentials = new SharedCredentials()
  const { store } = await open(credentials)
  await store.ensureLifetime(1_000)
  const [entry] = await credentials.listRecords()
  await store.close()
  const unsupported = { kind: 'grant', payload: { version: 2 } } as const
  await credentials.modifyRecord(entry!.key, async () => unsupported)

  const reopening = open(credentials)
  await expect(reopening).rejects.toMatchObject({ code: 'TOKEN_LOGIN_INVALID_RECORD' })
  await expect(reopening).rejects.toThrow(entry!.key)
  expect(await credentials.readRecord(entry!.key)).toEqual(unsupported)
})

it('rejects a stored binding that contains a device ID in place of the login fingerprint', async () => {
  const credentials = new SharedCredentials()
  const { store } = await open(credentials)
  await store.ensureLifetime(1_000)
  const [entry] = await credentials.listRecords()
  const deviceId = device()
  const binding = { deviceId, expiresAt, directory: 'listener', revoked: false }
  await credentials.modifyRecord(entry!.key, async () => ({
    kind: 'grant',
    payload: {
      version: 1, maxLifetimeMs: 1_000,
      credentials: { [deviceId]: binding },
    },
  }))
  await expect(store.reopen()).rejects.toMatchObject({ code: 'TOKEN_LOGIN_INVALID_RECORD' })
})

it('keeps earlier cookie revocations when a signer record still contains dispatch receipts', async () => {
  const credentials = new SharedCredentials()
  const { store } = await open(credentials)
  const deviceId = device(), revoked = fingerprint(), current = fingerprint()
  await store.ensureLifetime(1_000)
  const [entry] = await credentials.listRecords()
  await credentials.modifyRecord(entry!.key, async () => ({
    kind: 'grant', payload: {
      version: 1, maxLifetimeMs: 1_000,
      credentials: { [revoked]: { deviceId, expiresAt, directory: 'listener', revoked: true } },
      receipts: { [JSON.stringify(['listener', deviceId])]: { version: 99, credentials: [revoked] } },
    },
  }))
  const { store: reopened } = await open(credentials)
  await reopened.bind(revoked, { deviceId, expiresAt })
  await reopened.bind(current, { deviceId, expiresAt })
  expect(reopened.get(revoked)?.revoked).toBe(true)
  expect(reopened.get(current)?.revoked).toBe(false)
  await reopened.revokeDevice(deviceId, new Map())
  expect(reopened.get(current)?.revoked).toBe(true)
})

it('closes admissions on an unreadable write outcome and joins local notifications on shutdown', async () => {
  const credentials = new SharedCredentials()
  const { store } = await open(credentials)
  const other = await open(credentials, 'other')
  const id = fingerprint()
  const deviceId = device()
  await other.store.bind(fingerprint(), { deviceId, expiresAt })
  await store.bind(id, { deviceId, expiresAt })
  expect([...store.entries()]).toHaveLength(1)
  other.restricted.mockRejectedValueOnce(new Error('transport failure'))
  const warning = vi.spyOn(credentials.scope.logger, 'warn').mockImplementation(() => {})
  await store.revokeDevice(deviceId, new Map())
  await vi.waitFor(() => { expect(warning).toHaveBeenCalledWith('Token could not close a revoked browser transport', expect.any(Error)) })
  const modify = vi.spyOn(credentials, 'modifyRecord').mockRejectedValue(new Error('store is unavailable'))
  await expect(store.bind(fingerprint(), { deviceId, expiresAt })).rejects.toThrow()
  expect(store.available()).toBe(false)
  modify.mockRestore()
  await store.reopen()
  await store.close()
  expect(store.available()).toBe(false)
  await expect(store.reopen()).rejects.toMatchObject({ code: 'TOKEN_LOGIN_UNAVAILABLE' })
})

it('rejects an unchanged grant returned by the credential backend as unconfirmed', async () => {
  const credentials = new SharedCredentials()
  const { store } = await open(credentials)
  const id = fingerprint()
  const deviceId = device()
  await store.bind(id, { deviceId, expiresAt })
  const [entry] = await credentials.listRecords()
  const unchanged = await credentials.readRecord(entry!.key)
  vi.spyOn(credentials, 'modifyRecord').mockResolvedValueOnce(unchanged)
  await expect(store.revokeDevice(deviceId, new Map())).rejects.toMatchObject({ code: 'TOKEN_LOGIN_WRITE_FAILED' })
  expect(store.get(id)?.revoked).toBe(false)
})

it('retires revoked credentials only after the longest allowed renewal', async () => {
  const { store } = await open(new SharedCredentials())
  const deviceId = device()
  const old = fingerprint()
  const later = fingerprint()
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  onTestFinished(() => { clock.mockRestore() })
  await store.ensureLifetime(1_000)
  await store.ensureLifetime(100)
  await store.bind(old, { deviceId, expiresAt: now + 200 })
  expect(await store.revokeDevice(deviceId, new Map())).toEqual([old])
  clock.mockReturnValue(now + 999)
  await store.bind(later, { deviceId, expiresAt: now + 2000 })
  expect(store.get(old)?.revoked).toBe(true)
  clock.mockReturnValue(now + 1_000)
  expect(store.get(later)?.revoked).toBe(false)
  expect(await store.revokeDevice(deviceId, new Map())).toEqual([later])
  expect(store.get(old)).toBeUndefined()
})
