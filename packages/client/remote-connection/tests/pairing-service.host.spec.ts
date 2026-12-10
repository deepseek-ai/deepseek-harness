/** Anonymous HTTP requests, owner-only approval, and independent Remote browser authentication. */

import { randomBytes, randomUUID } from 'node:crypto'
import { request as httpRequest, IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Socket } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { CredentialKey, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import DeviceHub from '@deepseek-ai/dsh-device-hub'
import { newDeviceId } from '@deepseek-ai/dsh-device-hub/identity'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import WebServer, { type WebEntryUrl, type WebResourceRoute, type WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { materializeTlsFixture } from '../../../host/webserver/tests/tls-fixture.ts'
import RemoteConnection from '../src/index.ts'
import type { Config } from '../src/index.ts'
import type { PairingTicket } from '../src/types.ts'
import { renderPairingScript } from '../src/anonymous/index.ts'
import { RemoteBrowserAuth } from '../src/remote-auth.ts'
import { PairingRequests } from '../src/pairing-requests.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Non-owner used to check approval independently of Gateway grants. */
    'pairing-test-guest': { readonly kind: 'pairing-test-guest' }
  }
}

const config: Config = {
  cookieMaxAgeDays: 30, ticketLifetimeMs: 120_000, pollIntervalMs: 1000,
  pairing: {
    requestTtlMs: 10_000, maxRequests: 2, requestIntervalMs: 100, pollIntervalMs: 200,
    requestTimeoutMs: 1000, maxRetries: 3, retryMaxDelayMs: 1000,
  },
}
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function mounted(
  protocol: 'http:' | 'https:' = 'http:',
  storage = new Map<CredentialKey, CredentialRecord>(),
  withToken = false,
  advertisedUrl = `${protocol}//localhost/`,
) {
  const ctx = new Context()
  const root = protocol === 'https:' ? await mkdtemp(join(tmpdir(), 'dsh-pairing-tls-')) : undefined
  cleanups.push(async () => {
    await ctx.fiber.dispose()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  })
  class SharedCredentials extends MemoryCredentials {
    override readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> { return Promise.resolve(storage.get(key)) }
    override async modifyRecord(
      key: CredentialKey,
      mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
    ): Promise<CredentialRecord | undefined> {
      const current = storage.get(key)
      const next = await mutate(current)
      if (next !== undefined) storage.set(key, next)
      return next ?? current
    }
  }
  await ctx.plugin(SharedCredentials)
  const tls = root === undefined ? undefined : await materializeTlsFixture(root)
  await ctx.plugin(WebServer, {
    host: '127.0.0.1', port: 0,
    ...tls === undefined ? {} : { tls: { certFile: tls.certFile, keyFile: tls.keyFile } },
  })
  ctx.provide('webApp', { getAdvertisedUrl: () => advertisedUrl })
  await ctx.plugin(Connection, { trustedHosts: ['pair.test', 'other.test', '192.0.2.40'] })
  const token = withToken ? ctx.plugin(Token, { cookieMaxAgeDays: 30 }) : undefined
  await token?.await()
  const routes: (WebRoute | WebResourceRoute)[] = []
  const register = ctx.webServer.register.bind(ctx.webServer)
  vi.spyOn(ctx.webServer, 'register').mockImplementation((route) => {
    const dispose = register(route)
    routes.push(route)
    return () => { routes.splice(routes.indexOf(route), 1); dispose() }
  })
  const fiber = ctx.plugin(RemoteConnection, config)
  await fiber.await()
  const service = ctx.remoteConnection
  const url = ctx.webServer.getOrigin()
  const headers = { host: 'pair.test', origin: `${protocol}//pair.test`, 'content-type': 'application/json' }
  const transport = protocol === 'https:' ? httpsRequest : httpRequest
  const open = (path: string, method: string, additional: Record<string, string> = {}) => {
    const result = Promise.withResolvers<Response>()
    const request = transport(`${url}${path}`, {
      method, headers: { ...headers, ...additional }, ...tls === undefined ? {} : { ca: tls.ca, servername: 'localhost' },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.once('error', result.reject)
      response.once('end', () => {
        const responseHeaders = new Headers()
        for (const [key, value] of Object.entries(response.headers)) {
          if (typeof value === 'string') responseHeaders.set(key, value)
          else for (const item of value ?? []) responseHeaders.append(key, item)
        }
        const body = method === 'HEAD' || response.statusCode === 204 ? null : Buffer.concat(chunks)
        result.resolve(new Response(body, { status: response.statusCode!, headers: responseHeaders }))
      })
    })
    request.once('error', result.reject)
    const closed = new Promise<void>((resolve) => { request.once('close', resolve) })
    const settled = result.promise.then(() => undefined, () => undefined)
    cleanups.push(async () => { request.destroy(); await Promise.all([closed, settled]) })
    return { request, response: result.promise }
  }
  const send = (path: string, method = 'GET', additional: Record<string, string> = {}, body?: string) => {
    const pending = open(path, method, additional)
    pending.request.end(body)
    return pending.response
  }
  const openExchange = (operation: string, method: string, additional: Record<string, string> = {}) => open(`/pairing/${operation}`, method, additional)
  const exchange = (operation: string, method: string, body?: string, additional: Record<string, string> = {}) =>
    send(`/pairing/${operation}`, method, additional, body)
  const post = (operation: 'request' | 'status' | 'cancel', body?: object, additional: Record<string, string> = {}) =>
    exchange(operation, 'POST', JSON.stringify(body ?? (operation === 'request' ? { id: randomUUID(), secret: randomBytes(32).toString('base64url') } : undefined)), additional)
  const asPeer = (peer: RemoteInvocation['peer']) => {
    const invocation: RemoteInvocation = {
      service: 'remoteConnection', request: { namespace: 'remoteConnection', method: 'pairingRequests', args: {} }, signal: peer.signal, peer,
      uplink: <In>(): AsyncIterable<In> => ({
        [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true, value: undefined }) }),
      }),
    }
    const scope = ctx.extend({ invocation })
    return {
      service: scope.remoteConnection, hub: () => scope.deviceHub,
      devices: () => scope.deviceHub.list(peer.signal).devices, signal: peer.signal,
    }
  }
  const caller = (principal: Principal = { kind: 'owner' }) => asPeer(ctx.connection.createPeer({ principal }))
  const create = async () => {
    const response = await post('request')
    expect(response.status).toBe(200)
    return await response.json() as PairingTicket
  }
  const onceRequest = (callback: (request: IncomingMessage, response: ServerResponse) => void, before = false) => {
    const dispose = ctx.on('webserver/request', async (request, response, next) => {
      dispose()
      if (before) callback(request, response)
      const task = next()
      if (!before) callback(request, response)
      await task
    })
    cleanups.push(() => { dispose(); return Promise.resolve() })
  }
  const holdPost = async (operation: 'request' | 'status' | 'cancel', ticket: Pick<PairingTicket, 'id' | 'secret'>) => {
    const received = Promise.withResolvers<undefined>()
    onceRequest(() => { received.resolve(undefined) })
    const body = JSON.stringify({ id: ticket.id, secret: ticket.secret })
    const pending = openExchange(operation, 'POST')
    pending.request.write(body.slice(0, -1))
    await received.promise
    return { response: pending.response, finish: () => { pending.request.end(body.slice(-1)) } }
  }
  return { ctx, service, fiber, token, routes, post, exchange, send, holdPost, create, caller, asPeer, url, headers, onceRequest }
}

it.each(['http:', 'https:'] as const)('delivers a valid Remote Cookie without Token only to the approved applicant over %s', async (protocol) => {
  const fixture = await mounted(protocol)
  vi.useFakeTimers({ toFake: ['Date'] })
  const { ctx, create, post, caller } = fixture
  const ticket = await create()
  const owner = caller()
  expect(owner.service.status(null).availability).toBe('unreachable-host')
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([{
    id: ticket.id, code: ticket.code, authority: `${protocol}//pair.test`, sourceIp: '127.0.0.1', expiresInMs: 10_000,
  }])
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  vi.setSystemTime(Date.now() + 200)
  const stolen = await post('status', { id: ticket.id, secret: 'A'.repeat(43) })
  expect(await stolen.json()).toEqual({ status: 'expired' })
  expect(stolen.headers.get('set-cookie')).toBeNull()
  const response = await post('status', { id: ticket.id, secret: ticket.secret })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'completed' })
  const cookie = response.headers.get('set-cookie')!
  expect(cookie).toContain('HttpOnly')
  expect(cookie.includes('; Secure')).toBe(protocol === 'https:')
  expect(response.headers.get('cache-control')).toBe('no-store')
  const admitted = ctx.connection.admit({ headers: { host: 'pair.test', cookie: cookie.split(';', 1)[0]! } })
  if ('rejection' in admitted) throw new Error('Remote pairing Cookie was rejected')
  expect(admitted.peer).not.toBe(ctx.connection.browserPeer)
  expect(admitted.peer.principal).toEqual({ kind: 'owner' })
  vi.setSystemTime(Date.now() + 200)
  const retry = await post('status', { id: ticket.id, secret: ticket.secret })
  expect(retry.headers.get('set-cookie')).toBe(cookie)
  expect(await retry.json()).toEqual({ status: 'completed' })
})

it('renews the same Remote Peer on approved pairing when the browser still holds its Cookie', async () => {
  const { ctx, caller, post } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const owner = caller()
  async function collect(cookie?: string): Promise<string> {
    const headers = cookie === undefined ? undefined : { cookie }
    const created = await post('request', undefined, headers)
    expect(created.status).toBe(200)
    const { id, secret } = await created.json() as PairingTicket
    expect(owner.service.decidePairing(id, 'allow', owner.signal)).toBe('approved')
    vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
    const response = await post('status', { id, secret }, headers)
    expect(await response.json()).toEqual({ status: 'completed' })
    return response.headers.getSetCookie()[0]!.split(';', 1)[0]!
  }
  const first = await collect()
  const admit = (cookie: string) => ctx.connection.admit({ headers: { host: 'pair.test', cookie } })
  const original = admit(first)
  expect(original).toHaveProperty('peer')
  const renewed = await collect(first)
  expect(renewed).toMatch(/^dsh-remote-.*=v3\./u)
  expect(admit(renewed)).toEqual(original)
})

it('keeps anonymous polls pending until approval and validates their authority', async () => {
  const { create, post, caller } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const body = { id: ticket.id, secret: ticket.secret }
  expect((await post('status', body)).status).toBe(429)
  vi.setSystemTime(Date.now() + 200)
  const pending = await post('status', body)
  expect(await pending.json()).toEqual({ status: 'pending' })
  expect(pending.headers.get('set-cookie')).toBeNull()
  const wrongHost = await post('status', body, { host: 'other.test', origin: 'http://other.test' })
  expect(await wrongHost.json()).toEqual({ status: 'expired' })
  const owner = caller()
  owner.service.decidePairing(ticket.id, 'deny', owner.signal)
  vi.setSystemTime(Date.now() + 200)
  const denied = await post('status', body)
  expect(await denied.json()).toEqual({ status: 'denied' })
  expect(denied.headers.get('set-cookie')).toBeNull()
})

it('assigns a separate Peer to each approval collected in the same millisecond and reuses it on retry', async () => {
  const { ctx, create, post, caller } = await mounted()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  vi.useFakeTimers({ toFake: ['Date'] })
  const owner = caller()
  const first = await create()
  vi.setSystemTime(Date.now() + config.pairing.requestIntervalMs)
  const second = await create()
  for (const ticket of [first, second]) owner.service.decidePairing(ticket.id, 'allow', owner.signal)
  const collect = async ({ id, secret }: PairingTicket) => {
    const delivered = await post('status', { id, secret })
    const cookie = delivered.headers.getSetCookie()[0]!.split(';', 1)[0]!
    const admission = ctx.connection.admit({ headers: { host: 'pair.test', cookie } })
    if ('rejection' in admission) throw new Error('Approved login was rejected')
    return admission.peer
  }
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const [one, two] = await Promise.all([collect(first), collect(second)])
  expect(one).not.toBe(two)
  const directory = owner.devices().map(device => device.id)
  expect(directory).toHaveLength(2)
  expect(directory).toContain(ctx.deviceHub.lookup(one)?.id)
  expect(directory).toContain(ctx.deviceHub.lookup(two)?.id)
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  expect(await collect(first)).toBe(one)
  expect(await collect(second)).toBe(two)
})

it('restores an uncollected applicant across Hub reload and binds its original phone identity on delivery', async () => {
  const { ctx, caller, post, send } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const applied = await post('request', undefined, { 'user-agent': 'Mozilla/5.0 (iPhone)' })
  const ticket = await applied.json() as PairingTicket
  const owner = caller()
  const hub = ctx.plugin(DeviceHub, DeviceHub.Config({}))
  await hub.await()
  const [applicant] = owner.devices()
  expect(applicant).toMatchObject({
    kind: 'phone', platform: 'ios', secure: false, states: [{ source: 'dsh/admission', status: 'pending' }],
  })
  expect(applicant!.id).not.toBe(ticket.id)
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  await hub.dispose()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  expect(owner.devices()).toEqual([applicant])

  const held = { id: ticket.id, secret: ticket.secret }
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const issuedAt = Date.now()
  const collected = await post('status', held, { 'user-agent': 'Mozilla/5.0 (Macintosh)' })
  expect(await collected.json()).toEqual({ status: 'completed' })
  expect(owner.devices()).toEqual([])
  const [login] = collected.headers.getSetCookie()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/paired-device',
    handler(_request, response, peer) {
      response.end(JSON.stringify(peer && ctx.deviceHub.lookup(peer)))
    },
  }))
  const admitted = await send('/paired-device', 'GET', { cookie: login!.split(';', 1)[0]!, 'user-agent': 'Mozilla/5.0 (Macintosh)' })
  expect(await admitted.json()).toMatchObject({
    id: applicant!.id, kind: 'phone', platform: 'ios', secure: false, lastLoginAt: issuedAt,
  })

  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const retry = await post('status', held, { cookie: 'another=present' })
  expect(retry.headers.getSetCookie()).toEqual([login])
})

it('displays available browser hints for a pending applicant and records login at cookie delivery', async () => {
  const { ctx, caller, post } = await mounted('https:')
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  vi.useFakeTimers({ toFake: ['Date'] })
  const hinted = {
    'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36',
    'sec-ch-ua-model': '"Pixel 9 Pro"', 'sec-ch-ua-platform': '"Android"', 'sec-ch-ua-platform-version': '"16.0.0"',
    'sec-ch-ua-full-version-list': '"Google Chrome";v="145.0.7212.18"',
  }
  const applied = await post('request', undefined, hinted)
  const ticket = await applied.json() as PairingTicket
  const owner = caller()
  const [pending] = owner.devices()
  const display = {
    model: 'Pixel 9 Pro', platform: 'android', platformVersion: '16.0.0',
    browser: { name: 'Chrome', version: '145.0.7212.18' },
  }
  expect(pending).toMatchObject(display)
  expect(pending).not.toHaveProperty('lastLoginAt')
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  const deliveredAt = Date.now() + config.pairing.pollIntervalMs
  vi.setSystemTime(deliveredAt)
  const collected = await post('status', { id: ticket.id, secret: ticket.secret }, hinted)
  expect(await collected.json()).toEqual({ status: 'completed' })
  vi.setSystemTime(deliveredAt + 1_000)
  const cookie = collected.headers.getSetCookie()[0]!.split(';', 1)[0]!
  const admission = ctx.connection.admit({ headers: { ...hinted, host: 'pair.test', cookie } })
  if ('rejection' in admission) throw new Error('Remote pairing credential was rejected')
  expect(ctx.deviceHub.lookup(admission.peer)).toMatchObject({ ...display, id: pending!.id, lastLoginAt: deliveredAt })
})

it('revokes a disconnected paired login after Remote and Hub reload', async () => {
  const { ctx, fiber, caller, asPeer, create, post, send } = await mounted()
  const hub = ctx.plugin(DeviceHub, DeviceHub.Config({}))
  await hub
  vi.useFakeTimers({ toFake: ['Date'] })
  const owner = caller()
  async function pair() {
    const ticket = await create()
    owner.service.decidePairing(ticket.id, 'allow', owner.signal)
    vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
    const delivery = await post('status', { id: ticket.id, secret: ticket.secret })
    expect(delivery.status).toBe(200)
    return delivery.headers.getSetCookie()[0]!.split(';', 1)[0]!
  }
  const actorCookie = await pair()
  const targetCookie = await pair()
  const actorProfile = randomUUID()
  const targetProfile = randomUUID()
  async function connect(cookie: string, profile: string) {
    const socket = new Socket()
    cleanups.push(async () => { socket.destroy() })
    const admission = ctx.connection.admit({ headers: { host: 'pair.test', cookie }, socket })
    if ('rejection' in admission) throw new Error('Paired browser could not reconnect')
    const api = asPeer(admission.peer)
    const presence = api.hub().presence(api.signal)[Symbol.asyncIterator]()
    expect((await presence.next()).value).toMatchObject({ recognition: 'browser-profile' })
    await api.hub().reportRecognition('browser-profile', profile, api.signal)
    return { api, presence, id: ctx.deviceHub.lookup(admission.peer)!.id }
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/paired-session', handler(_request, response) { response.end() },
  }))
  const access = (cookie: string) => send('/paired-session', 'GET', { cookie, connection: 'close' })
  const target = await connect(targetCookie, targetProfile)
  await target.presence.return?.()
  await connect(actorCookie, actorProfile)
  await fiber.dispose()
  await hub.dispose()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  await ctx.plugin(RemoteConnection, config)
  const { api: resumed } = await connect(actorCookie, actorProfile)
  expect(ctx.deviceHub.get(target.id)).toBeUndefined()
  const warn = vi.spyOn(ctx.logger, 'warn')
  const write = vi.spyOn(ctx.credentials, 'modifyRecord').mockRejectedValueOnce(new Error('private storage error'))
  try {
    expect(await resumed.hub().requestLogout(target.id, resumed.signal)).toEqual({
      status: 'failed', deviceId: target.id, issuers: [{ issuer: 'client-remote-connection', state: 'failed' }],
    })
    expect(warn).toHaveBeenCalledWith('Remote device logout failed', expect.objectContaining({ code: 'DEVICE_HUB_REVOKE_FAILED' }))
  } finally { write.mockRestore() }
  await expect.poll(async () => (await access(actorCookie)).status).toBe(200)
  expect(await resumed.hub().requestLogout(target.id, resumed.signal)).toEqual({
    status: 'completed', deviceId: target.id, issuers: [{ issuer: 'client-remote-connection', state: 'revoked' }],
  })
  expect((await access(targetCookie)).status).toBe(401)
})

it('reports failed Remote transport cleanup and stops a pending mux upgrade after device logout', async () => {
  const { ctx, caller, asPeer, create, post } = await mounted()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  vi.useFakeTimers({ toFake: ['Date'] })
  const owner = caller()
  const ticket = await create()
  owner.service.decidePairing(ticket.id, 'allow', owner.signal)
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const delivery = await post('status', { id: ticket.id, secret: ticket.secret })
  const cookie = delivery.headers.getSetCookie()[0]!.split(';', 1)[0]!
  const manager = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  ctx.deviceHub.bind(manager, { id: newDeviceId(), kind: 'browser', secure: false })
  const actor = asPeer(manager)

  function upgradeRequest() {
    const request = new IncomingMessage(new Socket())
    request.headers = { host: 'pair.test', cookie, upgrade: 'websocket' }
    request.url = '/api/remote.mux'
    cleanups.push(async () => { request.socket.destroy() })
    return request
  }
  const open = upgradeRequest()
  const pending = upgradeRequest()
  const paused = upgradeRequest()
  const admitUpgrade = (request: IncomingMessage) => ctx.connection.admit(request)
  const admitted = admitUpgrade(open)
  if ('rejection' in admitted) throw new Error('Paired browser was not admitted')
  const peer = admitted.peer
  expect(admitUpgrade(pending)).toEqual({ peer })
  expect(admitUpgrade(paused)).toEqual({ peer })
  const target = asPeer(peer)
  const presence = target.hub().presence(peer.signal)[Symbol.asyncIterator]()
  expect((await presence.next()).value).toMatchObject({ recognition: 'browser-profile' })
  await target.hub().reportRecognition('browser-profile', randomUUID(), peer.signal)
  cleanups.push(async () => { await presence.return?.() })
  const deviceId = ctx.deviceHub.lookup(peer)!.id
  const delegate = vi.fn(async () => {})
  await ctx.waterfall(ctx.webServer, 'webserver/upgrade', open, open.socket, Buffer.alloc(0), peer, delegate)
  expect(delegate).toHaveBeenCalledOnce()
  expect(open.socket.destroyed).toBe(false)

  const entered = Promise.withResolvers<undefined>()
  const resume = Promise.withResolvers<undefined>()
  ctx.on('webserver/upgrade', async (_request, _socket, _head, _peer, next) => {
    entered.resolve(undefined)
    await resume.promise
    await next()
  })
  const handshake = vi.fn()
  const upgrading = ctx.waterfall(ctx.webServer, 'webserver/upgrade', paused, paused.socket, Buffer.alloc(0), peer, async () => {
    if (!paused.socket.destroyed) handshake()
  })
  await entered.promise

  // The signed Cookie expires while the original mux is still serving this device.
  vi.setSystemTime(Date.now() + config.cookieMaxAgeDays * 86_400_000)
  expect(ctx.connection.admit({ headers: { host: 'pair.test', cookie } })).toEqual({ rejection: 401 })
  expect(open.socket.destroyed).toBe(false)
  const cleanupError = new Error('Peer cleanup failed')
  vi.spyOn(peer, 'dispose').mockRejectedValueOnce(cleanupError)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  expect(await actor.hub().requestLogout(deviceId, actor.signal)).toMatchObject({
    status: 'failed', issuers: [{ issuer: 'client-remote-connection', state: 'partial' }],
  })
  expect(warn).toHaveBeenCalledWith('Remote could not close a revoked connection', cleanupError)
  expect(open.socket.destroyed).toBe(true)
  expect(paused.socket.destroyed).toBe(true)
  resume.resolve(undefined)
  await upgrading
  expect(handshake).not.toHaveBeenCalled()
  await ctx.waterfall(ctx.webServer, 'webserver/upgrade', pending, pending.socket, Buffer.alloc(0), peer, delegate)
  expect(pending.socket.destroyed).toBe(true)
  expect(delegate).toHaveBeenCalledOnce()

  const unrelated = new IncomingMessage(new Socket())
  delete unrelated.url
  cleanups.push(async () => { unrelated.socket.destroy() })
  await ctx.waterfall(ctx.webServer, 'webserver/upgrade', unrelated, unrelated.socket, Buffer.alloc(0), manager, delegate)
  expect(unrelated.socket.destroyed).toBe(false)
  expect(delegate).toHaveBeenCalledTimes(2)
})

it('keeps one device while a QR login reconnects and when active logins rejoin a reloaded Hub', async () => {
  const { ctx, caller, asPeer, send } = await mounted('http:', new Map(), false, 'https://pair.test/')
  const config = DeviceHub.Config({ browserProfileRecognition: false })
  const firstHub = ctx.plugin(DeviceHub, config)
  await firstHub
  const inventory = ctx.deviceHub.registerRecognition('test/inventory')
  const owner = caller()
  async function qrCookie() {
    const ticket = owner.service.create()
    const response = await send('/?login=qr', 'POST', { 'content-type': 'text/plain' }, new URL(ticket.url).hash.slice(1))
    expect(response.status).toBe(204)
    return response.headers.get('set-cookie')!.split(';', 1)[0]!
  }
  function admit(cookie: string, signal?: AbortSignal) {
    const result = ctx.connection.admit({ headers: { host: 'pair.test', cookie }, signal })
    if ('rejection' in result) throw new Error('QR credential was rejected')
    return result.peer
  }

  const firstCookie = await qrCookie()
  const carrier = new AbortController()
  const first = admit(firstCookie, carrier.signal)
  const sibling = admit(await qrCookie())
  inventory.identify(first, 'asset-19')
  inventory.identify(sibling, 'asset-19')
  const [device] = owner.devices()
  expect(device).toBeDefined()
  carrier.abort()
  const returning = admit(firstCookie)
  expect(returning).not.toBe(first)
  expect(asPeer(returning).hub().list(returning.signal)).toMatchObject({ currentDeviceId: null, devices: [{ id: device!.id }] })
  inventory.identify(returning, 'asset-19')

  await firstHub.dispose()
  await ctx.plugin(DeviceHub, config)
  const restored = ctx.deviceHub.registerRecognition('test/inventory')
  restored.identify(returning, 'asset-19')
  const directory = asPeer(sibling).hub()
  expect(directory.list(sibling.signal)).toMatchObject({ currentDeviceId: null, devices: [{ id: device!.id }] })
  restored.identify(sibling, 'asset-19')
  expect(directory.list(sibling.signal)).toMatchObject({ currentDeviceId: device!.id, devices: [{ id: device!.id }] })
})

it('revokes distinct QR and pairing logins for one Host-recognized device behind an HTTPS proxy', async () => {
  const { ctx, create, asPeer, post, send } = await mounted('http:', new Map(), false, 'https://pair.test/')
  await ctx.plugin(DeviceHub, DeviceHub.Config({ browserProfileRecognition: false }))
  const inventory = ctx.deviceHub.registerRecognition('test/inventory')
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  expect(ticket.authority).toBe('http://pair.test')
  const manager = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  ctx.deviceHub.bind(manager, { id: newDeviceId(), kind: 'desktop', secure: true })
  const owner = asPeer(manager)
  owner.service.decidePairing(ticket.id, 'allow', owner.signal)
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const response = await post('status', { id: ticket.id, secret: ticket.secret }, { origin: 'https://pair.test' })
  expect(await response.json()).toEqual({ status: 'completed' })
  const cookie = response.headers.get('set-cookie')!
  expect(cookie).toContain('; Secure')
  const pairedCookie = cookie.split(';', 1)[0]!
  const qr = owner.service.create()
  const exchanged = await send('/?login=qr', 'POST', { 'content-type': 'text/plain' }, new URL(qr.url).hash.slice(1))
  expect(exchanged.status).toBe(204)
  const qrCookie = exchanged.headers.get('set-cookie')!.split(';', 1)[0]!
  const admit = (credential: string, socket?: Socket) => {
    const headers = { host: 'pair.test', cookie: credential }
    const admitted = ctx.connection.admit(socket ? { headers, socket } : { headers })
    if ('rejection' in admitted) throw new Error('Remote Cookie was rejected at the listener authority')
    return admitted.peer
  }
  const paired = admit(pairedCookie)
  const scanned = admit(qrCookie)
  expect(scanned).not.toBe(paired)
  const pairedDevice = ctx.deviceHub.lookup(paired)
  const scannedDevice = ctx.deviceHub.lookup(scanned)
  expect(pairedDevice).toBeDefined()
  expect(scannedDevice).toBeDefined()
  expect(scannedDevice?.id).not.toBe(pairedDevice?.id)

  const socket = new Socket()
  cleanups.push(async () => { socket.destroy() })
  expect(admit(pairedCookie, socket)).toBe(paired)
  expect(admit(qrCookie, socket)).toBe(scanned)
  expect(admit(pairedCookie)).toBe(paired)
  expect(admit(qrCookie)).toBe(scanned)
  expect(() => owner.service.loginUrl()).toThrow(expect.objectContaining({ code: 'remote-connection/token-unavailable' }))

  const presence = asPeer(paired).hub().presence(paired.signal)[Symbol.asyncIterator]()
  try {
    expect((await presence.next()).value).toMatchObject({ recognition: null })
    inventory.identify(paired, 'asset-19')
    inventory.identify(scanned, 'asset-19')
    const device = ctx.deviceHub.lookup(paired)!
    expect(ctx.deviceHub.lookup(scanned)?.id).toBe(device.id)
    expect(await owner.hub().requestLogout(device.id, owner.signal)).toMatchObject({
      status: 'completed', issuers: [{ issuer: 'client-remote-connection', state: 'revoked' }],
    })
    expect(paired.signal.aborted).toBe(true)
    expect(scanned.signal.aborted).toBe(true)
    for (const credential of [pairedCookie, qrCookie]) {
      expect(ctx.connection.admit({ headers: { host: 'pair.test', cookie: credential } })).toEqual({ rejection: 401 })
    }
  } finally { await presence.return?.() }
})

it.each(['allow', 'deny'] as const)('delivers the first owner decision %s when opposite decisions precede an in-flight poll body', async (first) => {
  const { ctx, create, caller, holdPost } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const owner = caller()
  const other = caller()
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const pending = await holdPost('status', ticket)
  const decision = first === 'allow' ? 'approved' : 'denied'
  expect(owner.service.decidePairing(ticket.id, first, owner.signal)).toBe(decision)
  expect(other.service.decidePairing(ticket.id, first === 'allow' ? 'deny' : 'allow', other.signal)).toBe(decision)
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
  pending.finish()
  const response = await pending.response
  expect(await response.json()).toEqual({ status: first === 'allow' ? 'completed' : 'denied' })
  const cookie = response.headers.get('set-cookie')
  if (first === 'allow') {
    expect(cookie).not.toBeNull()
    expect(ctx.connection.admit({ headers: { host: 'pair.test', cookie: cookie!.split(';', 1)[0]! } })).toHaveProperty('peer')
  } else {
    expect(cookie).toBeNull()
    expect(ctx.connection.admit({ headers: { host: 'pair.test' } })).toEqual({ rejection: 401 })
  }
})

it.each(['allow', 'deny'] as const)('finishes an in-flight cancellation after the owner chooses %s without issuing a Cookie', async (decision) => {
  const { ctx, create, caller, holdPost, post } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const owner = caller()
  const pending = await holdPost('cancel', ticket)
  expect(owner.service.decidePairing(ticket.id, decision, owner.signal)).toBe(decision === 'allow' ? 'approved' : 'denied')
  pending.finish()
  const response = await pending.response
  const status = decision === 'allow' ? 'cancelled' : 'denied'
  expect(await response.json()).toEqual({ status })
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const after = await post('status', { id: ticket.id, secret: ticket.secret })
  expect(await after.json()).toEqual({ status })
  expect(after.headers.get('set-cookie')).toBeNull()
  expect(ctx.connection.admit({ headers: { host: 'pair.test' } })).toEqual({ rejection: 401 })
})

it('withdraws approval while the applicant collection body is still incomplete', async () => {
  const { create, caller, holdPost, post } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const owner = caller()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const pending = await holdPost('status', ticket)
  const cancelled = await post('cancel', { id: ticket.id, secret: ticket.secret })
  expect(await cancelled.json()).toEqual({ status: 'cancelled' })
  expect(cancelled.headers.get('set-cookie')).toBeNull()
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  pending.finish()
  const response = await pending.response
  expect(await response.json()).toEqual({ status: 'cancelled' })
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('unavailable')
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it('expires approval at the exact deadline while a collection body is still incomplete', async () => {
  const { create, caller, holdPost } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const createdAt = Date.now()
  const ticket = await create()
  const owner = caller()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  vi.setSystemTime(createdAt + config.pairing.requestTtlMs - 1)
  const pending = await holdPost('status', ticket)
  vi.setSystemTime(createdAt + config.pairing.requestTtlMs)
  pending.finish()
  const response = await pending.response
  expect(await response.json()).toEqual({ status: 'expired' })
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('unavailable')
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it('keeps an issued Cookie valid after cancellation, a later denial, and the ticket deadline', async () => {
  const { ctx, create, caller, post } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const createdAt = Date.now()
  const ticket = await create()
  const body = { id: ticket.id, secret: ticket.secret }
  const owner = caller()
  owner.service.decidePairing(ticket.id, 'allow', owner.signal)
  vi.setSystemTime(createdAt + config.pairing.pollIntervalMs)
  const delivered = await post('status', body)
  expect(await delivered.json()).toEqual({ status: 'completed' })
  const cookie = delivered.headers.get('set-cookie')!
  const cancelled = await post('cancel', body)
  expect(await cancelled.json()).toEqual({ status: 'completed' })
  expect(cancelled.headers.get('set-cookie')).toBe(cookie)
  expect(owner.service.decidePairing(ticket.id, 'deny', owner.signal)).toBe('unavailable')
  vi.setSystemTime(createdAt + config.pairing.requestTtlMs)
  const expired = await post('status', body)
  expect(await expired.json()).toEqual({ status: 'expired' })
  expect(expired.headers.get('set-cookie')).toBeNull()
  expect(ctx.connection.admit({ headers: { host: 'pair.test', cookie: cookie.split(';', 1)[0]! } })).toHaveProperty('peer')
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it.each(['plugin reload', 'new Host activation'] as const)('forgets approved tickets but preserves issued Cookies after %s', async (mode) => {
  const storage = new Map<CredentialKey, CredentialRecord>()
  const original = await mounted('http:', storage)
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await original.create()
  const owner = original.caller()
  owner.service.decidePairing(ticket.id, 'allow', owner.signal)
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const delivered = await original.post('status', { id: ticket.id, secret: ticket.secret })
  expect(await delivered.json()).toEqual({ status: 'completed' })
  const cookie = delivered.headers.get('set-cookie')!
  const uncollected = await original.create()
  expect(owner.service.decidePairing(uncollected.id, 'allow', owner.signal)).toBe('approved')
  let current = original
  if (mode === 'plugin reload') {
    await original.fiber.dispose()
    await original.ctx.plugin(RemoteConnection, config).await()
  } else {
    await original.ctx.fiber.dispose()
    current = await mounted('http:', storage)
  }
  const resumed = current.caller()
  expect(resumed.service.pairingRequests(resumed.signal).requests).toEqual([])
  for (const previous of [ticket, uncollected]) {
    expect(resumed.service.decidePairing(previous.id, 'allow', resumed.signal)).toBe('unavailable')
    const response = await current.post('status', { id: previous.id, secret: previous.secret })
    expect(await response.json()).toEqual({ status: 'expired' })
    expect(response.headers.get('set-cookie')).toBeNull()
  }
  expect(current.ctx.connection.admit({ headers: { host: 'pair.test', cookie: cookie.split(';', 1)[0]! } })).toHaveProperty('peer')
})

it.each([
  ['PAIR.test:80', 'http://pair.test', 'http://pair.test'],
  ['[::1]:80', 'http://[::1]', 'http://[::1]'],
  ['pair.test:9090', 'http://pair.test:9090', 'http://pair.test:9090'],
])('normalizes accepted Host %s using the listener protocol', async (host, origin, authority) => {
  const { post } = await mounted()
  const response = await post('request', undefined, { host, origin })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ authority })
})

it('records the HTTP peer instead of the destination Host or forwarded addresses', async () => {
  const { post, caller } = await mounted()
  const response = await post('request', undefined, {
    host: '192.0.2.40', origin: 'http://192.0.2.40',
    'x-forwarded-for': '198.51.100.77', 'x-real-ip': '198.51.100.78', forwarded: 'for=198.51.100.79',
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ authority: 'http://192.0.2.40', sourceIp: '127.0.0.1' })
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toMatchObject([{
    authority: 'http://192.0.2.40', sourceIp: '127.0.0.1',
  }])
})

it.each([
  ['192.0.2.24', '192.0.2.24'],
  ['::ffff:192.0.2.24', '192.0.2.24'],
  ['2001:db8:abcd:1234::24', '2001:db8:abcd:1234::24'],
  [undefined, null],
])('records the socket IP %s in the ticket and approval list', async (remoteAddress, sourceIp) => {
  const { onceRequest, create, caller } = await mounted()
  onceRequest((request) => {
    Object.defineProperty(request.socket, 'remoteAddress', { configurable: true, value: remoteAddress })
  }, true)
  const ticket = await create()
  expect(ticket.sourceIp).toBe(sourceIp)
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toMatchObject([{ id: ticket.id, sourceIp }])
})

it('captures the connection IP before awaiting the request body', async () => {
  const { onceRequest, create } = await mounted()
  onceRequest((request) => {
    Object.defineProperty(request.socket, 'remoteAddress', { configurable: true, value: undefined })
  })
  expect((await create()).sourceIp).toBe('127.0.0.1')
})

it('checks request trust and method before anonymous allocation', async () => {
  const { post, exchange, caller } = await mounted()
  const allocate = vi.spyOn(PairingRequests.prototype, 'create')
  const poll = vi.spyOn(PairingRequests.prototype, 'poll')
  const issue = vi.spyOn(RemoteBrowserAuth.prototype, 'createSessionCookie')
  for (const operation of ['request', 'status', 'cancel'] as const) {
    for (const headers of [{ host: 'untrusted.test' }, { origin: 'http://foreign.test' }, { 'sec-fetch-site': 'cross-site' }]) {
      const rejected = await post(operation, undefined, headers)
      expect(rejected.status).toBe(403)
      expect(await rejected.text()).toBe('forbidden')
    }
  }
  expect(allocate).not.toHaveBeenCalled()
  expect(poll).not.toHaveBeenCalled()
  expect(issue).not.toHaveBeenCalled()
  const get = await exchange('request', 'GET')
  expect(get.status).toBe(405)
  expect(get.headers.get('allow')).toBe('POST')
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it('keeps paired Remote credentials independent from Token through provider unload and reload', async () => {
  const { ctx, fiber, token, create, post, caller, send } = await mounted('http:', new Map(), true)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/private',
    handler(_request, response, peer) { response.end(peer?.id) },
  }))
  const socket = new Socket()
  cleanups.push(async () => { socket.destroy() })
  const entries: WebEntryUrl[] = []
  ctx.emit(ctx.webServer, 'webserver/entry-url', 'http://pair.test/', entries)
  const entry = entries.find(candidate => new URL(candidate.url).searchParams.has('token'))
  if (entry === undefined) throw new Error('Token entry URL was not published')
  const tokenResponse = await send(new URL(entry.url).pathname + new URL(entry.url).search)
  expect(tokenResponse.status).toBe(303)
  const tokenCookie = tokenResponse.headers.get('set-cookie')!.split(';', 1)[0]!
  const tokenAdmission = ctx.connection.admit({ headers: { host: 'pair.test', cookie: tokenCookie }, socket })
  if ('rejection' in tokenAdmission) throw new Error('Token Cookie was rejected')

  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const owner = caller()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const paired = await post('status', { id: ticket.id, secret: ticket.secret })
  expect(await paired.json()).toEqual({ status: 'completed' })
  const remoteCookie = paired.headers.get('set-cookie')!.split(';', 1)[0]!
  expect(remoteCookie.split('=', 1)[0]).not.toBe(tokenCookie.split('=', 1)[0])
  const remoteAdmission = ctx.connection.admit({ headers: { host: 'pair.test', cookie: remoteCookie }, socket })
  if ('rejection' in remoteAdmission) throw new Error('Remote pairing Cookie was rejected')
  expect(remoteAdmission.peer).not.toBe(tokenAdmission.peer)
  expect(await (await send('/private', 'GET', { cookie: remoteCookie })).text()).toBe(remoteAdmission.peer.id)

  await fiber.dispose()
  expect(remoteAdmission.peer.signal.aborted).toBe(true)
  expect(tokenAdmission.peer.signal.aborted).toBe(false)
  expect((await send('/private', 'GET', { cookie: remoteCookie })).status).toBe(401)
  expect(await (await send('/private', 'GET', { cookie: tokenCookie })).text()).toBe(tokenAdmission.peer.id)
  await ctx.plugin(RemoteConnection, config)
  const restored = ctx.connection.admit({ headers: { host: 'pair.test', cookie: remoteCookie }, socket })
  if ('rejection' in restored) throw new Error('Remote pairing Cookie did not survive reload')
  expect(restored.peer).not.toBe(remoteAdmission.peer)
  expect(await (await send('/private', 'GET', { cookie: remoteCookie })).text()).toBe(restored.peer.id)
  await token?.dispose()
  expect(tokenAdmission.peer.signal.aborted).toBe(true)
  expect(restored.peer.signal.aborted).toBe(false)
  expect((await send('/private', 'GET', { cookie: tokenCookie })).status).toBe(401)
  expect((await send('/private', 'GET', { cookie: remoteCookie })).status).toBe(200)
})

it('refuses malformed, oversized, and extra credential fields without changing requests', async () => {
  const { create, post, exchange, caller } = await mounted()
  const ticket = await create()
  const body = { id: ticket.id, secret: ticket.secret }
  expect((await post('status', body, { 'content-type': 'text/plain' })).status).toBe(400)
  expect((await post('status', body, { 'content-type': 'application/jsonp' })).status).toBe(400)
  expect((await post('status', { ...body, secret: ticket.code })).status).toBe(400)
  expect((await post('status', { ...body, approved: true })).status).toBe(400)
  expect((await post('status', { ...body, id: 'not-a-uuid' })).status).toBe(400)
  expect((await post('request', {})).status).toBe(400)
  expect((await post('request', { sourceIp: '198.51.100.80' })).status).toBe(400)
  const malformed = await exchange('status', 'POST', '{')
  expect(malformed.status).toBe(400)
  const oversized = await exchange('status', 'POST', 'x'.repeat(1025))
  expect(oversized.status).toBe(413)
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toHaveLength(1)
  expect(owner.service.pairingRequests(owner.signal).requests[0]?.sourceIp).toBe('127.0.0.1')
})

it('bounds requests and expires cancelled tickets without granting a session', async () => {
  const { create, post, caller } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  expect((await post('request')).status).toBe(429)
  const cancelled = await post('cancel', { id: ticket.id, secret: ticket.secret })
  expect(await cancelled.json()).toEqual({ status: 'cancelled' })
  expect(cancelled.headers.get('set-cookie')).toBeNull()
  const owner = caller()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('unavailable')
  vi.setSystemTime(Date.now() + 10_000)
  const expired = await post('status', { id: ticket.id, secret: ticket.secret })
  expect(await expired.json()).toEqual({ status: 'expired' })
})

it.each(['declared', 'chunked'] as const)('closes an oversized %s request without waiting for its body to finish', async (mode) => {
  const { url, headers, onceRequest, caller } = await mounted()
  const serverClosed = new Promise<void>((resolve) => {
    onceRequest((incoming) => { incoming.socket.once('close', () => { resolve() }) })
  })
  const request = httpRequest(`${url}/pairing/request`, {
    method: 'POST', headers: {
      ...headers, connection: 'keep-alive',
      ...(mode === 'declared' ? { 'content-length': '1025' } : { 'transfer-encoding': 'chunked' }),
    },
  })
  cleanups.push(() => { request.destroy(); return Promise.resolve() })
  const clientClosed = new Promise<void>((resolve) => { request.once('close', () => { resolve() }) })
  const result = new Promise<{ response: IncomingMessage; body: string }>((resolve, reject) => {
    request.once('error', reject)
    request.once('response', (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      response.once('error', reject)
      response.once('end', () => { resolve({ response, body: Buffer.concat(chunks).toString('utf8') }) })
    })
  })
  request.flushHeaders()
  if (mode === 'chunked') request.write('x'.repeat(1025))
  const { response, body } = await result
  expect(response.statusCode).toBe(413)
  expect(response.headers.connection).toBe('close')
  expect(response.headers['set-cookie']).toBeUndefined()
  expect(JSON.parse(body)).toEqual({ status: 'invalid' })
  expect(request.writableEnded).toBe(false)
  await Promise.all([serverClosed, clientClosed])
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it('enforces owner approval even when called outside Gateway dispatch', async () => {
  const { create, caller, service } = await mounted()
  const ticket = await create()
  const guest = caller({ kind: 'pairing-test-guest' })
  expect(() => guest.service.pairingRequests(guest.signal)).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
  expect(() => guest.service.decidePairing(ticket.id, 'allow', guest.signal)).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
  expect(() => service.pairingRequests(guest.signal)).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
  const owner = caller()
  const cancelled = AbortSignal.abort(new Error('cancelled'))
  expect(() => owner.service.decidePairing(ticket.id, 'allow', cancelled)).toThrow('cancelled')
  expect(owner.service.pairingRequests(owner.signal).requests).toHaveLength(1)
})

it('embeds pairing directly in the anonymous Remote page and removes its contributions on unload', async () => {
  const { fiber, routes, caller, send } = await mounted()
  const response = await send('/')
  expect(response.status).toBe(401)
  const html = await response.text()
  expect(html).toContain('<dsh-device-pairing>')
  expect(html).toContain('<script defer src="./pairing/client.js"></script>')
  expect(response.headers.get('content-security-policy')).toContain("script-src 'self'")
  expect(html).not.toContain('name="token"')
  const head = await send('/', 'HEAD')
  expect(head.status).toBe(401)
  expect(await head.text()).toBe('')
  const owner = caller()
  await fiber.dispose()
  expect(routes.some(route => route.path.startsWith('/pairing/'))).toBe(false)
  expect(routes.some(route => route.path === '/')).toBe(false)
  expect((await send('/')).status).toBe(404)
  expect(() => owner.service.pairingRequests(owner.signal)).toThrow(expect.objectContaining({ code: 'remote-connection/disposed' }))
})

it('serves its public browser asset without a cookie and removes the route on unload', async () => {
  const { send, fiber } = await mounted()
  const asset = '/pairing/client.js'
  const response = await send(asset)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('set-cookie')).toBeNull()
  expect(await response.text()).toBe(renderPairingScript(config.pairing))
  const head = await send(asset, 'HEAD')
  expect(head.status).toBe(200)
  expect(await head.text()).toBe('')
  const post = await send(asset, 'POST')
  expect(post.status).toBe(405)
  expect(post.headers.get('allow')).toBe('GET, HEAD')
  await fiber.dispose()
  expect((await send(asset)).status).toBe(404)
})

it('joins an unfinished request body on unload without allocating a ticket', async () => {
  const { fiber, url, headers, onceRequest, caller } = await mounted()
  const received = new Promise<void>((resolve) => { onceRequest(() => { resolve() }) })
  const request = httpRequest(`${url}/pairing/request`, { method: 'POST', headers })
  const outcome = new Promise<number | undefined>((resolve, reject) => {
    request.once('response', (response) => { response.resume(); response.once('end', () =>{  resolve(response.statusCode) }) })
    request.once('error', reject)
  })
  request.flushHeaders()
  request.write('{')
  await received
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
  await fiber.dispose()
  request.end()
  expect(await outcome).toBe(503)
})

it('contains an applicant disconnect while its body is incomplete', async () => {
  const { url, headers, onceRequest, caller } = await mounted()
  const received = new Promise<void>((resolve) => { onceRequest((incoming) => { incoming.once('close', resolve) }) })
  const request = httpRequest(`${url}/pairing/request`, { method: 'POST', headers })
  const connected = new Promise<void>((resolve) => { onceRequest(() => { resolve() }) })
  const closed = new Promise<void>((resolve) => { request.once('error', () => {}); request.once('close', resolve) })
  request.write('{')
  await connected
  request.destroy()
  await Promise.all([received, closed])
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it.each(['disconnect', 'unload'] as const)('withholds an approved Cookie after %s while its response is in flight', async (end) => {
  const { create, caller, post, onceRequest, fiber } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const owner = caller()
  expect(owner.service.decidePairing(ticket.id, 'allow', owner.signal)).toBe('approved')
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const incoming = Promise.withResolvers<ServerResponse>()
  onceRequest((_request, response) => { incoming.resolve(response) })
  const committed = Promise.withResolvers<string>()
  const deliver = Promise.withResolvers<undefined>()
  // oxlint-disable-next-line typescript/unbound-method -- the delayed wrapper calls the original on the same request pool.
  const poll = PairingRequests.prototype.poll
  vi.spyOn(PairingRequests.prototype, 'poll').mockImplementationOnce(async function (this: PairingRequests, ...args) {
    const result = await poll.apply(this, args)
    if (result.status !== 'completed') throw new Error('Expected the approved Cookie')
    committed.resolve(result.cookie)
    await deliver.promise
    return result
  })
  const lost = post('status', { id: ticket.id, secret: ticket.secret })
  const disconnected = end === 'disconnect' ? expect(lost).rejects.toThrow() : undefined
  const [server, cookie] = await Promise.all([incoming.promise, committed.promise])
  if (end === 'unload') {
    const clear = vi.spyOn(PairingRequests.prototype, 'clear')
    const disposing = fiber.dispose()
    try {
      await vi.waitFor(() => { expect(clear).toHaveBeenCalled() })
    } finally {
      deliver.resolve(undefined)
    }
    const result = await lost
    await disposing
    expect(result.status).toBe(503)
    expect(result.headers.getSetCookie()).toEqual([])
    return
  }
  server.destroy()
  deliver.resolve(undefined)
  await disconnected
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  const retry = await post('status', { id: ticket.id, secret: ticket.secret })
  expect(await retry.json()).toEqual({ status: 'completed' })
  expect(retry.headers.getSetCookie()).toEqual([cookie])
})

it('refuses a body that fails while being read', async () => {
  const { onceRequest, post, caller } = await mounted()
  onceRequest((request) => { request.emit('error', new Error('body transport failure')) })
  const response = await post('request')
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ status: 'invalid' })
  const owner = caller()
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([])
})

it('keeps an approval retryable when Remote refuses or fails to sign', async () => {
  const { ctx, create, post, caller } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const ticket = await create()
  const owner = caller()
  owner.service.decidePairing(ticket.id, 'allow', owner.signal)
  const issuer = vi.spyOn(RemoteBrowserAuth.prototype, 'createSessionCookie')
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  try {
    vi.setSystemTime(Date.now() + 200)
    issuer.mockReturnValueOnce(undefined)
    const unavailable = await post('status', { id: ticket.id, secret: ticket.secret })
    expect(unavailable.status).toBe(503)
    expect(unavailable.headers.get('set-cookie')).toBeNull()
    vi.setSystemTime(Date.now() + 200)
    issuer.mockImplementationOnce(() => { throw new Error('signing unavailable') })
    const failed = await post('status', { id: ticket.id, secret: ticket.secret })
    expect(failed.status).toBe(503)
    expect(failed.headers.get('set-cookie')).toBeNull()
    vi.setSystemTime(Date.now() + 200)
    const retry = await post('status', { id: ticket.id, secret: ticket.secret })
    expect(await retry.json()).toEqual({ status: 'completed' })
    expect(retry.headers.get('set-cookie')).toContain('HttpOnly')
  } finally { issuer.mockRestore(); warn.mockRestore() }
})

it('refuses a retained HTTP callback after its plugin has unloaded', async () => {
  const { ctx, fiber, routes, post } = await mounted()
  const callback = routes.find(route => route.path === '/pairing/request')!
  await fiber.dispose()
  ctx.effect(() => ctx.webServer.register(callback))
  const response = await post('request')
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ status: 'unavailable' })
})

it('rejects a lifetime too short to allow its first poll', async () => {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  expect(() => new RemoteConnection(ctx, { ...config, pairing: { ...config.pairing, requestTtlMs: config.pairing.pollIntervalMs } }))
    .toThrow('pairing.requestTtlMs must exceed pairing.pollIntervalMs')
})

it.each(['request', 'status'] as const)('keeps a delayed old %s separate from a replacement on the same connection IP', async (operation) => {
  const { create, post, caller, holdPost } = await mounted()
  vi.useFakeTimers({ toFake: ['Date'] })
  const owner = caller()
  const identity = { id: randomUUID() as PairingTicket['id'], secret: randomBytes(32).toString('base64url') }
  const first = operation === 'status' ? await create() : identity
  const delayed = await holdPost(operation, first)
  if (operation === 'request') expect((await post('request', first)).status).toBe(200)
  expect(await (await post('cancel', { id: first.id, secret: first.secret })).json()).toEqual({ status: 'cancelled' })
  vi.setSystemTime(Date.now() + config.pairing.requestIntervalMs)
  const replacement = await create()
  expect(replacement.id).not.toBe(first.id)
  expect(owner.service.pairingRequests(owner.signal).requests.map(row => row.id)).toEqual([replacement.id])
  expect(owner.service.decidePairing(first.id, 'allow', owner.signal)).toBe('unavailable')
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  delayed.finish()
  const oldResponse = await delayed.response
  expect(oldResponse.headers.has('set-cookie')).toBe(false)
  expect(await oldResponse.json()).toMatchObject(operation === 'request' ? { id: first.id } : { status: 'cancelled' })
  expect(owner.service.pairingRequests(owner.signal).requests).toEqual([expect.objectContaining({ id: replacement.id, sourceIp: '127.0.0.1' })])
  const freshStatus = await post('status', { id: replacement.id, secret: replacement.secret })
  expect(await freshStatus.json()).toEqual({ status: 'pending' })
  expect(freshStatus.headers.has('set-cookie')).toBe(false)
  expect(owner.service.decidePairing(replacement.id, 'allow', owner.signal)).toBe('approved')
  vi.setSystemTime(Date.now() + config.pairing.pollIntervalMs)
  expect((await post('status', { id: replacement.id, secret: replacement.secret })).headers.has('set-cookie')).toBe(true)
})

it('rejects a retry delay cap below the applicant polling interval', () => {
  const ctx = new Context()
  expect(() => new RemoteConnection(ctx, { ...config, pairing: { ...config.pairing, retryMaxDelayMs: 1 } }))
    .toThrow('pairing.retryMaxDelayMs must be at least pairing.pollIntervalMs')
})
