/** Durable Remote Cookie ownership and revocation through the issuer's credential provider. */
import { randomBytes } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { newDeviceId } from '@deepseek-ai/dsh-device-hub/identity'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { openRemoteCredentials } from '../src/remote-credentials.ts'

const fingerprint = () => randomBytes(32).toString('base64url')

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemoryCredentials)
  const live = new Set<string>()
  const disconnect = vi.fn(async (id: string) => { live.delete(id) })
  const open = async (directory = 'listener', realm = 'remote-key', hasTransport = (id: string) => live.has(id)) => {
    const logins = await openRemoteCredentials(ctx, realm, () => directory, disconnect, hasTransport)
    onTestFinished(() => logins.close())
    return logins
  }
  return { open, ctx, disconnect, live }
}

it('revokes the current device credentials and retries only transports still open after a partial logout', async () => {
  const { open, disconnect, live } = await fixture()
  const logins = await open()
  const device = newDeviceId()
  const other = newDeviceId()
  const [first, second, independent, later] = [fingerprint(), fingerprint(), fingerprint(), fingerprint()] as const
  const expires = Date.now() + 60_000
  for (const id of [first, second]) {
    expect(logins.admit(id, newDeviceId(), expires)).toBeDefined()
    logins.identify(id, device)
  }
  expect(logins.admit(independent, other, expires)).toBe(other)
  await logins.close()
  const next = await open()
  expect(next.ownsDevice(device)).toBe(true)
  live.add(first)
  live.add(second)
  disconnect.mockRejectedValueOnce(new Error('transport still closing'))
  expect(await next.revokeDevice(device)).toEqual({ state: 'partial' })
  expect(next.ownsDevice(device)).toBe(true)
  expect(next.admit(first, newDeviceId(), expires)).toBeUndefined()
  expect(next.admit(second, newDeviceId(), expires)).toBeUndefined()
  expect(next.admit(independent, other, expires)).toBe(other)
  expect(next.admit(later, newDeviceId(), expires)).toBeDefined()
  next.identify(later, device)
  expect(await next.revokeDevice(device)).toEqual({ state: 'revoked' })
  expect(disconnect.mock.calls.flat()).toEqual([first, second, first, later])
  expect(next.admit(later, device, expires)).toBeUndefined()
  const restarted = await open()
  expect(restarted.admit(first, device, expires)).toBeUndefined()
  expect(await restarted.revokeDevice(device)).toEqual({ state: 'revoked' })
  expect(disconnect).toHaveBeenCalledTimes(4)
  expect(next.ownsDevice(device)).toBe(false)
  expect(next.ownsDevice(other)).toBe(true)
})

it('retains revoked cookies from a stored record with an obsolete dispatch receipt', async () => {
  const { open, ctx } = await fixture()
  const logins = await open()
  const device = newDeviceId()
  const id = fingerprint()
  const expiry = Date.now() + 60_000
  logins.admit(id, device, expiry)
  await logins.close()
  const [record] = await ctx.credentials.listRecords()
  await ctx.credentials.modifyRecord(record!.key, () => Promise.resolve({ kind: 'grant', payload: {
    version: 1, cookies: { [id]: { deviceId: device, directory: 'listener', expiresAt: expiry, revoked: true } },
    dispatches: { [JSON.stringify(['listener', device])]: { version: 1, closing: [id] } },
  } }))
  const restarted = await open()
  expect(restarted.admit(id, device, expiry)).toBeUndefined()
  expect(restarted.ownsDevice(device)).toBe(false)
})

it('rejects an unsupported journal on activation and leaves the record intact', async () => {
  const { open, ctx } = await fixture()
  const logins = await open()
  logins.admit(fingerprint(), newDeviceId(), Date.now() + 60_000)
  await logins.close()
  const [entry] = await ctx.credentials.listRecords()
  const unsupported = { kind: 'grant', payload: { version: 2 } } as const
  await ctx.credentials.modifyRecord(entry!.key, async () => unsupported)

  const reopening = open()
  await expect(reopening).rejects.toMatchObject({ code: 'REMOTE_LOGIN_INVALID_RECORD' })
  await expect(reopening).rejects.toThrow(entry!.key)
  expect(await ctx.credentials.readRecord(entry!.key)).toEqual(unsupported)
})

it('renews the signed login without losing its recognized device or revocation', async () => {
  const { open } = await fixture()
  const first = await open()
  const id = fingerprint()
  const provisional = newDeviceId()
  const device = newDeviceId()
  const oldExpiry = Date.now() + 60_000
  const newExpiry = oldExpiry + 60_000
  expect(first.admit(id, provisional, oldExpiry)).toBe(provisional)
  first.identify(id, device)
  await first.close()

  const updated = await open('other listener')
  expect(updated.admit(id, provisional, newExpiry, true)).toBeUndefined()
  await expect(updated.renew(id, provisional, newExpiry, newExpiry + 60_000, true)).resolves.toBe(false)
  await expect(updated.renew(id, provisional, oldExpiry, newExpiry)).resolves.toBe(true)
  await expect(updated.renew(id, provisional, newExpiry, newExpiry - 1, true)).resolves.toBe(true)
  expect(updated.ownsDevice(device)).toBe(false)
  await updated.close()

  const prior = await open()
  expect(prior.admit(id, provisional, newExpiry, true)).toBe(device)
  expect(prior.ownsDevice(device)).toBe(true)
  expect(prior.ownsDevice(provisional)).toBe(false)
  expect(await prior.revokeDevice(device)).toEqual({ state: 'revoked' })
  await expect(prior.renew(id, provisional, oldExpiry, newExpiry + 60_000)).resolves.toBe(false)
  expect(prior.admit(id, provisional, newExpiry, true)).toBeUndefined()
})

it('records a still-valid legacy login before accepting its renewed Cookie', async () => {
  const { open } = await fixture()
  const prior = await open()
  const device = newDeviceId()
  const id = fingerprint()
  const expired = Date.now() - 10
  const oldExpiry = Date.now() + 60_000
  const newExpiry = oldExpiry + 60_000
  expect(prior.admit(id, device, newExpiry, true)).toBeUndefined()
  await expect(prior.renew(id, device, expired, newExpiry)).resolves.toBe(false)
  await expect(prior.renew(id, device, oldExpiry, newExpiry, true)).resolves.toBe(false)
  await expect(prior.renew(id, device, oldExpiry, newExpiry)).resolves.toBe(true)
  expect(prior.admit(id, device, newExpiry, true)).toBe(device)
})

it('includes expired logins with live transports and excludes expired offline credentials', async () => {
  const { open, live, disconnect } = await fixture()
  const logins = await open()
  const device = newDeviceId()
  const unused = newDeviceId()
  const expired = fingerprint()
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  onTestFinished(() => { clock.mockRestore() })
  logins.admit(expired, device, now + 1)
  logins.admit(fingerprint(), unused, now + 1)
  live.add(expired)
  clock.mockReturnValue(now + 2)
  expect(logins.ownsDevice(unused)).toBe(false)
  expect(logins.ownsDevice(device)).toBe(true)
  await logins.revokeDevice(device)
  expect(disconnect.mock.calls).toEqual([[expired]])
})

it('retries a local Peer after another instance prunes its expired, revoked Cookie', async () => {
  const { open, live, disconnect } = await fixture()
  const issuer = await open()
  const sibling = await open('listener', 'remote-key', () => false)
  const device = newDeviceId(), other = newDeviceId()
  const id = fingerprint(), now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  onTestFinished(() => { clock.mockRestore() })
  issuer.admit(id, device, now + 1000)
  await vi.waitFor(() => { expect(sibling.ownsDevice(device)).toBe(true) })
  live.add(id)
  disconnect.mockRejectedValueOnce(new Error('Peer still closing'))
  expect(await issuer.revokeDevice(device)).toEqual({ state: 'partial' })
  clock.mockReturnValue(now + 1000)
  sibling.admit(fingerprint(), other, now + 60_000)
  await vi.waitFor(() => { expect(issuer.ownsDevice(other)).toBe(true) })
  issuer.identify(id, other)
  expect(issuer.admit(id, device, now + 1000)).toBeUndefined()
  expect(issuer.ownsDevice(device)).toBe(true)
  expect(await issuer.revokeDevice(device)).toEqual({ state: 'revoked' })
  expect(disconnect.mock.calls).toEqual([[id], [id]])
  expect(issuer.ownsDevice(device)).toBe(false)
})

it('propagates a committed revocation to other active instances of the signer and isolates independent signers', async () => {
  const { open, disconnect, live } = await fixture()
  const a = await open()
  const b = await open()
  const c = await open('other listener', 'independent signer')
  const id = fingerprint()
  const device = newDeviceId()
  const expiry = Date.now() + 60_000
  a.admit(id, device, expiry)
  c.admit(id, device, expiry)
  await vi.waitFor(() => { expect(b.ownsDevice(device)).toBe(true) })
  b.admit(id, device, expiry)
  live.add(id)
  const release = Promise.withResolvers<undefined>()
  disconnect.mockImplementation(() => release.promise)
  const revoking = a.revokeDevice(device)
  try {
    await vi.waitFor(() => { expect(disconnect.mock.calls).toEqual([[id], [id]]) })
    expect(b.admit(id, device, expiry)).toBeUndefined()
    expect(c.admit(id, device, expiry)).toBe(device)
    let closed = false
    const closing = b.close().then(() => { closed = true })
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(closed).toBe(false)
    release.resolve(undefined)
    await closing
  } finally {
    release.resolve(undefined)
    await revoking
  }
})

it('withholds admission on an uncertain commit and recovers the persisted outcome before the next admission', async () => {
  const { ctx, open } = await fixture()
  const logins = await open()
  const id = fingerprint()
  const device = newDeviceId()
  const expires = Date.now() + 60_000
  const read = vi.spyOn(ctx.credentials, 'modifyRecord')
  logins.admit(id, device, expires)
  await logins.close()
  const next = await open()
  const write = ctx.credentials.modifyRecord.bind(ctx.credentials)
  read.mockImplementationOnce(async (key, mutate) => {
    await write(key, mutate)
    throw new Error('confirmation lost')
  })
  await expect(next.revokeDevice(device)).rejects.toMatchObject({ code: 'REMOTE_LOGIN_UNAVAILABLE' })
  await vi.waitFor(() => { expect(next.admit(id, device, expires)).toBeUndefined() })
  read.mockRejectedValueOnce(new Error('offline'))
  const offline = await open()
  expect(() => offline.ownsDevice(device)).toThrow(expect.objectContaining({ code: 'REMOTE_LOGIN_UNAVAILABLE' }))
  await vi.waitFor(() => { expect(offline.admit(id, device, expires)).toBeUndefined() })
  await offline.close()
  expect(() => offline.admit(id, device, expires)).toThrow(expect.objectContaining({ code: 'REMOTE_LOGIN_UNAVAILABLE' }))
})

it('retains an identified device across a failed binding write and saves it after storage recovers', async () => {
  const { ctx, open } = await fixture()
  const logins = await open()
  const id = fingerprint()
  const provisional = newDeviceId()
  const profile = newDeviceId()
  const expires = Date.now() + 60_000
  logins.admit(id, provisional, expires)
  const reader = await open()
  await vi.waitFor(() => { expect(reader.ownsDevice(provisional)).toBe(true) })
  const warn = vi.spyOn(ctx.logger, 'warn')
  vi.spyOn(ctx.credentials, 'modifyRecord').mockResolvedValueOnce(undefined)
  logins.identify(id, profile)
  expect(logins.ownsDevice(profile)).toBe(true)
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Remote could not save a browser device binding', expect.any(Error)) })
  expect(() => logins.admit(id, provisional, expires)).toThrow(expect.objectContaining({ code: 'REMOTE_LOGIN_UNAVAILABLE' }))
  await vi.waitFor(() => {
    expect(reader.ownsDevice(profile)).toBe(true)
    expect(reader.ownsDevice(provisional)).toBe(false)
  })
  expect(logins.admit(id, provisional, expires)).toBe(profile)
  logins.identify(id, profile)
  logins.identify(fingerprint(), profile)
  await logins.close()
  const restarted = await open()
  expect(restarted.ownsDevice(profile)).toBe(true)
})

it('rejects admission during revocation and waits for each in-flight disconnect before closing the issuer', async () => {
  const { open, disconnect, live } = await fixture()
  const logins = await open()
  const device = newDeviceId()
  const other = newDeviceId()
  const id = fingerprint()
  const expires = Date.now() + 60_000
  const first = Promise.withResolvers<undefined>()
  const second = Promise.withResolvers<undefined>()
  disconnect.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  live.add(id)
  logins.admit(id, device, expires)
  const renewal = logins.renew(id, device, expires, expires + 60_000)
  const initial = logins.revokeDevice(device)
  expect(() => logins.admit(id, device, expires)).toThrow(expect.objectContaining({ code: 'REMOTE_LOGIN_UNAVAILABLE' }))
  await expect(renewal).resolves.toBe(false)
  expect(logins.admit(fingerprint(), other, expires)).toBe(other)
  await vi.waitFor(() => { expect(disconnect.mock.calls).toEqual([[id]]) })
  const newer = logins.revokeDevice(device)
  let closed = false
  const closing = logins.close().then(() => { closed = true })
  try {
    await vi.waitFor(() => { expect(disconnect.mock.calls).toEqual([[id], [id]]) })
    first.resolve(undefined)
    await initial
    expect(closed).toBe(false)
  } finally {
    first.resolve(undefined)
    second.resolve(undefined)
    await Promise.all([initial, newer, closing])
  }
  expect(closed).toBe(true)
})

it('rejects malformed or unreadable journal changes and closes externally revoked connections', async () => {
  const { ctx, open, disconnect, live } = await fixture()
  const writer = await open()
  const listener = await open()
  const id = fingerprint()
  const device = newDeviceId()
  writer.admit(id, device, Date.now() + 60_000)
  await vi.waitFor(() => { expect(listener.ownsDevice(device)).toBe(true) })
  const key = (await ctx.credentials.listRecords())[0]!.key
  const journal = await ctx.credentials.readRecord(key)
  const warn = vi.spyOn(ctx.logger, 'warn')
  await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: { version: 99 } }))
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Remote could not refresh browser credential revocations', expect.any(Error)) })
  expect(() => listener.ownsDevice(device)).toThrow()
  await ctx.credentials.modifyRecord(key, () => Promise.resolve(journal))
  await vi.waitFor(() => { expect(listener.ownsDevice(device)).toBe(true) })
  disconnect.mockRejectedValue(new Error('close unavailable'))
  live.add(id)
  expect(await writer.revokeDevice(device)).toEqual({ state: 'partial' })
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Remote could not close a revoked connection', expect.any(Error)) })
})

it('reports unsaved bindings during shutdown and flushes them after storage becomes writable', async () => {
  const { ctx, open } = await fixture()
  const logins = await open()
  const device = newDeviceId()
  const store = vi.spyOn(ctx.credentials, 'modifyRecord').mockRejectedValue(new Error('read only'))
  logins.admit(fingerprint(), device, Date.now() + 60_000)
  await expect(logins.close()).rejects.toMatchObject({ code: 'REMOTE_LOGIN_UNAVAILABLE' })
  store.mockRestore()
  await logins.close()
  const restarted = await open()
  expect(restarted.ownsDevice(device)).toBe(true)
})

it('preserves a revocation that another instance commits while a device association is waiting to write', async () => {
  const { ctx, open } = await fixture()
  const issuer = await open()
  const id = fingerprint()
  const device = newDeviceId()
  const expires = Date.now() + 60_000
  issuer.admit(id, device, expires)
  const sibling = await open()
  await vi.waitFor(() => { expect(sibling.ownsDevice(device)).toBe(true) })
  const modify = ctx.credentials.modifyRecord.bind(ctx.credentials)
  const writing = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  vi.spyOn(ctx.credentials, 'modifyRecord').mockImplementationOnce(async (key, mutate) => {
    writing.resolve(undefined)
    await release.promise
    return modify(key, mutate)
  })
  issuer.identify(id, newDeviceId())
  await writing.promise
  await sibling.revokeDevice(device)
  release.resolve(undefined)
  await vi.waitFor(() => { expect(issuer.admit(id, device, expires)).toBeUndefined() })
})
