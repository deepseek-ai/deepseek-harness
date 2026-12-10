/** Token's ownership of header-only logins, directory callbacks and transport shutdown. */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import DeviceHub from '@deepseek-ai/dsh-device-hub'
import { browserProfileId, newDeviceId } from '@deepseek-ai/dsh-device-hub/identity'
import type { DeviceIdentity } from '@deepseek-ai/dsh-device-hub/types'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { BrowserSessionCredential } from '../src/browser-auth.ts'
import { TokenLoginPeers } from '../src/login-peers.ts'

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Connection)
  const peers = new TokenLoginPeers(ctx, 30)
  const identity: DeviceIdentity = { id: newDeviceId(), kind: 'browser', secure: true }
  const credential: BrowserSessionCredential = {
    version: 1, deviceId: identity.id, deviceKind: 'browser', fingerprint: 'login',
    authority: 'example.test', issuedAt: Date.now(), expiresAt: Date.now() + 86_400_000,
  }
  const admit = (expiresAt = credential.expiresAt) => peers.admit({ headers: {} }, { ...credential, expiresAt }, identity)
  return { ctx, peers, identity, credential, admit }
}

it('keeps a header-only login until its renewed expiration and releases it at that deadline', async () => {
  const { peers, admit } = await fixture()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const now = Date.now()
    const peer = admit(now + 50)!
    expect(admit(now + 100)).toBe(peer)
    await vi.advanceTimersByTimeAsync(50)
    expect(peer.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(peer.signal.aborted).toBe(true)
    expect(admit(now + 100)).toBeUndefined()
    expect(peers.hasPeer('login')).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('releases a request-only Peer when its last active request ends', async () => {
  const { peers, credential, identity } = await fixture()
  const first = new AbortController(), second = new AbortController()
  const admit = (signal: AbortSignal) => peers.admit({ headers: {}, signal }, credential, identity)
  const peer = admit(first.signal)!
  expect(admit(first.signal)).toBe(peer)
  expect(admit(second.signal)).toBe(peer)
  first.abort()
  expect(peer.signal.aborted).toBe(false)
  second.abort()
  await vi.waitFor(() => { expect(peer.signal.aborted).toBe(true) })
})

it('keeps a login admitted from bare headers when a short-lived request ends', async () => {
  const { peers, admit, credential, identity } = await fixture()
  const request = new AbortController()
  const peer = peers.admit({ headers: {}, signal: request.signal }, credential, identity)!
  expect(admit()).toBe(peer)
  request.abort()
  expect(admit()).toBe(peer)
})

it('closes a pending browser handshake as soon as Token disconnects the login', async () => {
  const { peers, admit, credential } = await fixture()
  const socket = new PassThrough()
  const peer = admit()!
  await peers.upgrade(socket, peer, () => credential, async () => {
    const closing = peers.disconnect(credential.fingerprint)
    expect(socket.destroyed).toBe(true)
    await closing
  })
})

it('keeps an accepted upgrade revocable after a header-only login expires', async () => {
  const { peers, admit, credential } = await fixture()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const socket = new PassThrough()
  try {
    const expiresAt = Date.now() + 50
    const peer = admit(expiresAt)!
    await peers.upgrade(socket, peer, () => ({ ...credential, expiresAt }), async () => {})
    await vi.advanceTimersByTimeAsync(50)
    expect(admit(expiresAt)).toBeUndefined()
    expect(peers.hasPeer(credential.fingerprint)).toBe(true)
    expect(peer.signal.aborted).toBe(false)
    const closing = peers.disconnect(credential.fingerprint)
    await vi.advanceTimersByTimeAsync(30)
    await closing
    expect(socket.closed).toBe(true)
    expect(peers.hasPeer(credential.fingerprint)).toBe(false)
  } finally {
    socket.destroy()
    vi.useRealTimers()
  }
})

it('recovers a profile already identified when Token begins observing Hub', async () => {
  const { ctx, peers, admit, credential } = await fixture()
  await ctx.plugin(DeviceHub)
  const peer = admit()!
  const invocation: RemoteInvocation = {
    service: 'deviceHub', request: { namespace: 'deviceHub', method: 'reportRecognition', args: {} }, peer, signal: peer.signal,
    uplink() { throw new Error('Device recognition has no uplink') },
  }
  const profile = randomUUID()
  await ctx.extend({ invocation }).deviceHub.reportRecognition('browser-profile', profile, peer.signal)
  const identified = vi.fn()
  peers.attachHub(ctx, identified)
  expect(identified).toHaveBeenCalledExactlyOnceWith(credential.fingerprint, browserProfileId(profile))
  await peer.dispose()
  const next = admit()
  expect(next).toBeDefined()
  expect(next).not.toBe(peer)
})

it('retains a synchronous recognition during a display update for the next Hub registration', async () => {
  const { ctx, peers, credential, identity, admit } = await fixture()
  const hub = ctx.plugin(DeviceHub, { browserProfileRecognition: false })
  await hub
  peers.attachHub(ctx, vi.fn())
  const peer = admit()!
  const inventory = ctx.deviceHub.registerRecognition('test/inventory')
  const stop = ctx.deviceHub.observeDevice(identity.id, (event) => {
    if (event.type === 'updated') inventory.identify(peer, 'asset-1')
  })
  const device = { ...identity, platform: 'linux' }
  expect(peers.admit({ headers: {} }, credential, device)).toBe(peer)
  stop()
  const recognized = ctx.deviceHub.lookup(peer)!.id
  expect(recognized).not.toBe(identity.id)

  await hub.restart()
  const bind = vi.spyOn(DeviceHub.prototype, 'bindLogin')
  try {
    peers.attachHub(ctx, vi.fn())
    expect(bind).toHaveBeenCalledExactlyOnceWith(peer, { ...device, lastKnownDeviceId: recognized })
  } finally { bind.mockRestore() }
})

it('refuses an admission withdrawn by a directory observer during the initial binding', async () => {
  const { ctx, peers, credential, admit } = await fixture()
  await ctx.plugin(DeviceHub)
  let closing: Promise<void> | undefined
  const unobserve = ctx.deviceHub.observeLifecycle((event) => {
    if (event.type === 'bound') closing = peers.disconnect(credential.fingerprint)
  })
  expect(admit()).toBeUndefined()
  expect(closing).toBeDefined()
  unobserve()
  await closing
  expect(admit()).toBeDefined()
})

it('skips a closing Peer on Hub mount and retries unconfirmed transport shutdown', async () => {
  const { ctx, peers, credential, admit } = await fixture()
  const peer = admit()!
  const release = Promise.withResolvers<undefined>()
  const transport = new PassThrough({
    destroy(error, callback) { void release.promise.then(() => { callback(error) }) },
  })
  const closed = once(transport, 'close')
  await peers.upgrade(transport, peer, () => credential, async () => {})
  try {
    await peer.dispose()
    expect(admit()).toBeUndefined()
    await ctx.plugin(DeviceHub)
    peers.attachHub(ctx, vi.fn())
    expect(ctx.deviceHub.lookup(peer)).toBeUndefined()
    await expect.poll(() => ctx.logger.buffer).toContainEqual(expect.objectContaining({
      type: 'warn', args: ['Token browser transport shutdown failed', expect.objectContaining({ code: 'TOKEN_LOGIN_CLOSE_FAILED' })],
    }))
    expect(peers.hasPeer(credential.fingerprint)).toBe(true)
  } finally {
    transport.destroy()
    release.resolve(undefined)
    await closed
  }
  await peers.disconnect(credential.fingerprint)
  expect(peers.hasPeer(credential.fingerprint)).toBe(false)
})

it('reports a Peer teardown failure on last carrier closure, and propagates one during an explicit logout', async () => {
  const { ctx, peers, credential, identity, admit } = await fixture()
  const socket = new Socket()
  const first = peers.admit({ headers: {}, socket }, credential, identity)!
  const error = new Error('Peer teardown failed')
  const dispose = vi.spyOn(first, 'dispose').mockRejectedValueOnce(error)
  try {
    const closed = once(socket, 'close')
    socket.destroy()
    await closed
    await expect.poll(() => ctx.logger.buffer).toContainEqual(expect.objectContaining({
      type: 'warn', args: ['Token browser Peer disposal failed', error],
    }))
  } finally {
    dispose.mockRestore()
    await first.dispose()
  }
  const next = admit()!
  vi.spyOn(next, 'dispose').mockRejectedValueOnce(error)
  await expect(peers.disconnect(credential.fingerprint)).rejects.toBe(error)
  await peers.disconnect(credential.fingerprint)
  expect(next.signal.aborted).toBe(true)
})
