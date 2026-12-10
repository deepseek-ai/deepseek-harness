/** QR login credentials, owner-only management, and anonymous exchange. */
import { Context } from '@deepseek-ai/cordis'
import type { WebResourceRoute, WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import DeviceHub from '@deepseek-ai/dsh-device-hub'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import { IncomingMessage, type ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { EventEmitter, once } from 'node:events'
import { Duplex } from 'node:stream'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import RemoteConnection from '../src/index.ts'
import { LoginTickets } from '../src/login-tickets.ts'
import { RemoteBrowserAuth } from '../src/remote-auth.ts'
import type { RemoteLoginTicket } from '../src/types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Non-owner exercising direct QR invitation calls. */
    'qr-test-guest': { readonly kind: 'qr-test-guest' }
  }
}

afterEach(() => { vi.restoreAllMocks() })

function credential(ticket: RemoteLoginTicket): string {
  return new URL(ticket.url).hash.slice(1)
}

function caller(ctx: Context, principal: Principal = { kind: 'owner' }): RemoteConnection {
  const peer = ctx.connection.createPeer({ principal })
  const invocation: RemoteInvocation = {
    request: { namespace: 'remoteConnection', method: 'create', args: {} },
    service: 'remoteConnection', peer, signal: peer.signal,
    uplink: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true as const, value: undefined }) }) }),
  }
  return ctx.extend({ invocation }).remoteConnection
}

async function mount(url = 'https://login.example/ui/', protocol: 'http:' | 'https:' = 'https:', withToken = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const routes: (WebRoute | WebResourceRoute)[] = []
  await ctx.plugin(MemoryCredentials)
  ctx.provide('webServer', {
    host: '127.0.0.1', protocol,
    register(route: WebRoute | WebResourceRoute) {
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
  } as WebServer)
  ctx.provide('webApp', { getAdvertisedUrl: () => url })
  await ctx.plugin(Connection, { trustedHosts: ['login.example', 'other.example', '127.login.example'] })
  if (withToken) await ctx.plugin(Token, { cookieMaxAgeDays: 30 })
  const fiber = ctx.plugin(RemoteConnection, RemoteConnection.Config({ ticketLifetimeMs: 120_000, pollIntervalMs: 1000 }))
  await fiber
  const registered = routes.find((entry): entry is WebResourceRoute => entry.path === '/' && 'resource' in entry)!
  const route: WebRoute = {
    kind: 'exact', path: '/', auth: 'anonymous',
    async handler(request, response) {
      await ctx.waterfall(ctx.webServer, 'webserver/request', request, response, async () => {
        response.writeHead(404)
        response.end()
      })
    },
  }
  return { ctx, routes, fiber, route, registered, service: caller(ctx) }
}

function carrier(): Socket {
  const socket = new Socket()
  onTestFinished(() => { socket.destroy() })
  return socket
}

function streamingRequest(method: string, headers: Record<string, string> = {}): IncomingMessage {
  const socket = new Socket()
  const request = Object.assign(new IncomingMessage(socket), {
    method, url: '/?login=qr', headers: { host: 'login.example', origin: 'https://login.example', 'content-type': 'text/plain', ...headers },
  })
  onTestFinished(() => { request.destroy(); socket.destroy() })
  return request
}

function request(method: string, body = '', headers: Record<string, string> = {}): IncomingMessage {
  const result = streamingRequest(method, headers)
  if (body !== '') result.push(Buffer.from(body))
  result.push(null)
  return result
}

function response() {
  const state = {
    status: 0, headers: {} as Readonly<Record<string, string>>, cookies: [] as string[], body: undefined as string | undefined,
  }
  const events = new EventEmitter()
  const value = Object.assign(events, {
    destroyed: false, writableEnded: false, headersSent: false,
    writeHead(status: number, headers: Readonly<Record<string, string | string[]>> = {}) {
      state.status = status
      state.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, Array.isArray(value) ? value[0]! : value]))
      state.cookies = [headers['set-cookie'] ?? []].flat()
      this.headersSent = true
      return this
    },
    end(body?: string) { state.body = body; this.writableEnded = true; events.emit('finish'); return this },
  }) as ServerResponse
  return { value, state }
}

async function exchange(route: WebRoute, token: string, headers?: Record<string, string>) {
  const res = response()
  await route.handler(request('POST', token, headers), res.value)
  return res.state
}

it('issues a prefix-preserving one-use invitation and a Remote-owned browser cookie', async () => {
  const { ctx, route, service } = await mount()
  expect(service.status(null)).toEqual({
    url: 'https://login.example/ui/', availability: 'available', loginUrlAllowed: true, ticket: 'none', pollIntervalMs: 1000,
  })
  const ticket = service.create()
  expect(ticket.lifetimeMs).toBe(120_000)
  expect(ticket.url).toMatch(/^https:\/\/login\.example\/ui\/\?login=qr#[A-Za-z0-9_-]{43}$/)
  expect(ticket.url).not.toContain('token=')
  expect(service.status(ticket.id).ticket).toBe('pending')
  const result = await exchange(route, credential(ticket))
  expect(result.status).toBe(204)
  expect(result.headers['set-cookie']).toContain('HttpOnly; SameSite=Strict; Secure')
  expect(result.headers['set-cookie']).toContain('Max-Age=2592000')
  const cookie = result.headers['set-cookie']!.split(';', 1)[0]!
  const admitted = ctx.connection.admit({ headers: { host: 'login.example', cookie } })
  if ('rejection' in admitted) throw new Error('Remote Cookie was rejected')
  expect(admitted.peer).not.toBe(ctx.connection.browserPeer)
  expect(admitted.peer.principal).toEqual({ kind: 'owner' })
  expect(ctx.connection.admit({ headers: { host: 'other.example', cookie } })).toEqual({ rejection: 401 })
  expect(service.status(ticket.id).ticket).toBe('used')
  expect(service.cancel(ticket.id)).toBe('used')
  expect(service.status(ticket.id).ticket).toBe('used')
  expect((await exchange(route, credential(ticket))).status).toBe(410)
  expect(ctx.connection.admit({ headers: { host: 'login.example', cookie } })).toEqual(admitted)
})

it('refuses a retained provider callback after its credential authority unloads', async () => {
  const register = vi.spyOn(Connection.ConnectionAuthentication.prototype, 'register')
  const { fiber, service, route } = await mount('https://login.example/ui/', 'https:', false)
  const provider = register.mock.calls[0]![0]
  const issued = await exchange(route, credential(service.create()))
  const headers = { host: 'login.example', cookie: issued.headers['set-cookie']!.split(';', 1)[0]! }
  expect(provider.authenticate({ headers })).toBeDefined()
  await fiber.dispose()
  expect(provider.authenticate({ headers })).toBeUndefined()
})

it('delegates requests outside an unambiguous root QR POST without consuming an invitation', async () => {
  const { route, service } = await mount('https://login.example/ui/', 'https:', false)
  const ticket = service.create()
  for (const method of ['GET', 'HEAD', 'PUT']) {
    const res = response()
    await route.handler(request(method), res.value)
    expect(res.state.status).toBe(404)
    expect(res.state.headers['set-cookie']).toBeUndefined()
  }
  for (const url of [
    '/', '/?login=other', '/remote-login', '/other?login=qr',
    '/?login=qr&login=qr', '/?login=qr&login=other', '/?login=qr&token=invalid',
  ]) {
    const req = request('POST', credential(ticket))
    req.url = url
    const res = response()
    await route.handler(req, res.value)
    expect(res.state.status).toBe(404)
    expect(res.state.headers['set-cookie']).toBeUndefined()
  }
  expect(service.status(ticket.id).ticket).toBe('pending')
})

it('never consumes a ticket on malformed or cross-origin exchanges', async () => {
  const { route, service } = await mount()
  const ticket = service.create()
  for (const headers of [
    { host: 'evil.example' },
    { host: 'other.example', origin: 'https://other.example' },
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'cross-site' },
  ]) {
    expect((await exchange(route, credential(ticket), headers)).status).toBe(403)
  }
  expect((await exchange(route, credential(ticket), { 'content-type': 'application/json' })).status).toBe(400)
  for (const invalid of ['', 'short', 'é'.repeat(20)]) expect((await exchange(route, invalid)).status).toBe(400)
  expect((await exchange(route, 'x'.repeat(43))).status).toBe(410)
  expect(service.status(ticket.id).ticket).toBe('pending')
  expect((await exchange(route, credential(ticket), { host: 'login.example:443' })).status).toBe(204)
})

it.each(['close', 'socket', 'destroyed'] as const)('does not read or consume an invitation when %s ends the exchange before admission completes', async (closed) => {
  const { ctx, route, service } = await mount('https://login.example/ui/', 'https:', false)
  const ticket = service.create()
  const req = request('POST', credential(ticket))
  const res = response()
  if (closed === 'socket') req.socket.destroy()
  if (closed === 'destroyed') res.value.destroyed = true
  const source = vi.fn(() => {
    if (closed === 'close') res.value.emit('close')
    return { kind: 'allow' as const }
  })
  ctx.on('webserver/authorize', source, { prepend: true })
  await route.handler(req, res.value)
  expect(source).toHaveBeenCalledOnce()
  expect(res.state.status).toBe(0)
  expect(res.state.headers['set-cookie']).toBeUndefined()
  expect(res.value.listenerCount('close')).toBe(0)
  expect(req.readableEnded).toBe(false)
  expect(service.status(ticket.id).ticket).toBe('pending')
})

it('refuses exchange when no source-admission provider answers', async () => {
  const { ctx, route, service } = await mount()
  const ticket = service.create()
  const admission = vi.spyOn(ctx, 'bail').mockReturnValueOnce(undefined)
  const refused = await exchange(route, credential(ticket))
  expect(refused.status).toBe(503)
  expect(refused.headers['cache-control']).toBe('no-store')
  expect(refused.headers['set-cookie']).toBeUndefined()
  expect(admission).toHaveBeenCalledWith(ctx.webServer, 'webserver/authorize', expect.objectContaining({ method: 'POST', transport: 'http' }), 'anonymous')
  admission.mockRestore()
  expect(service.status(ticket.id).ticket).toBe('pending')
  expect((await exchange(route, credential(ticket))).status).toBe(204)
})

it.each(['close', 'destroyed'] as const)('does not consume a complete invitation when the response becomes %s before issuance', async (closed) => {
  const { route, service } = await mount()
  const ticket = service.create()
  const req = request('POST', credential(ticket))
  const res = response()
  const ended = vi.fn(() => {
    if (closed === 'close') res.value.emit('close')
    else res.value.destroyed = true
  })
  req.once('end', ended)
  await route.handler(req, res.value)
  expect(ended).toHaveBeenCalledOnce()
  expect(req.readableEnded).toBe(true)
  expect(res.state.status).toBe(0)
  expect(res.state.headers['set-cookie']).toBeUndefined()
  expect(res.value.listenerCount('close')).toBe(0)
  expect(service.status(ticket.id).ticket).toBe('pending')
  expect((await exchange(route, credential(ticket))).status).toBe(204)
})

it('keeps a slashless advertised application directory when creating the QR root URL', async () => {
  const { route, service } = await mount('https://login.example/ui')
  const ticket = service.create()
  const target = new URL(ticket.url)
  expect(target.pathname).toBe('/ui/')
  expect(target.search).toBe('?login=qr')
  expect(target.hash).toMatch(/^#[A-Za-z0-9_-]{43}$/u)
  expect((await exchange(route, credential(ticket))).status).toBe(204)
})

it('returns the process-token login URL without consuming or replacing the QR invitation', async () => {
  const { service } = await mount()
  const ticket = service.create()
  const link = service.loginUrl()
  expect(new URL(link).origin + new URL(link).pathname).toBe('https://login.example/ui/')
  expect(new URL(link).searchParams.get('token')).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(service.loginUrl()).toBe(link)
  expect(service.status(ticket.id)).toMatchObject({ ticket: 'pending', url: 'https://login.example/ui/' })
  expect(JSON.stringify(service.status(ticket.id))).not.toContain(new URL(link).searchParams.get('token'))
})

it('bounds declared and streamed credential bodies without consuming a ticket', async () => {
  const { route, service } = await mount()
  const ticket = service.create()
  expect((await exchange(route, credential(ticket), { 'content-length': '44' })).status).toBe(413)
  expect((await exchange(route, 'x'.repeat(44))).status).toBe(413)
  expect(service.status(ticket.id).ticket).toBe('pending')
})

it('allows exactly one of two overlapping exchanges', async () => {
  const { route, service } = await mount()
  const ticket = service.create()
  const streams = [streamingRequest('POST'), streamingRequest('POST')]
  const responses = [response(), response()]
  const pending = streams.map((stream, index) => Promise.resolve(route.handler(stream, responses[index]!.value)))
  for (const stream of streams) { stream.push(Buffer.from(credential(ticket))); stream.push(null) }
  await Promise.all(pending)
  expect(responses.map(res => res.state.status).sort()).toEqual([204, 410])
  expect(responses.filter(res => res.state.headers['set-cookie'] !== undefined)).toHaveLength(1)
})

it('does not expose a session when the Remote credential signer refuses issuance', async () => {
  const { route, service } = await mount()
  const ticket = service.create()
  const issuance = vi.spyOn(RemoteBrowserAuth.prototype, 'createSessionCookie').mockReturnValue(undefined)
  const result = await exchange(route, credential(ticket))
  expect(result.status).toBe(403)
  expect(result.headers['set-cookie']).toBeUndefined()
  expect(service.status(ticket.id).ticket).toBe('used')
  issuance.mockRestore()
  expect((await exchange(route, credential(ticket))).status).toBe(410)
})

it.each(['unavailable', 'disconnected', 'disconnected and unavailable'] as const)('withholds the renewed QR Cookie when delivery is %s', async (delivery) => {
  const { ctx, route, service } = await mount('https://login.example/ui/', 'https:', false)
  const original = await exchange(route, credential(service.create()))
  const cookie = original.cookies[0]!.split(';', 1)[0]!
  const pending = Promise.withResolvers<undefined>()
  const signing = Promise.withResolvers<boolean>()
  const edit = ctx.credentials.modifyRecord.bind(ctx.credentials)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(ctx.credentials, 'modifyRecord').mockImplementationOnce(async (key, mutate) => {
    pending.resolve(undefined)
    if (!await signing.promise) throw new Error('Credential store is unavailable')
    return edit(key, mutate)
  })
  const result = response()
  const ticket = service.create()
  const exchangeTask = route.handler(request('POST', credential(ticket), { cookie }), result.value)
  await pending.promise
  if (delivery !== 'unavailable') result.value.emit('close')
  signing.resolve(delivery === 'disconnected')
  await exchangeTask
  expect(result.state.cookies).toEqual([])
  expect(result.state.status).toBe(delivery === 'unavailable' ? 503 : 0)
  expect(warn).toHaveBeenCalledTimes(delivery === 'disconnected' ? 0 : 1)
  expect(service.status(ticket.id).ticket).toBe('used')
})

it('registers a QR Peer admitted from headers when the Hub mounts and reuses it on a socket', async () => {
  const { route, service, ctx } = await mount('https://login.example/ui/', 'https:', false)
  const first = await exchange(route, credential(service.create()))
  const headers = { host: 'login.example', cookie: first.headers['set-cookie']!.split(';', 1)[0]! }
  const beforeHub = ctx.connection.admit({ headers })
  if ('rejection' in beforeHub) throw new Error('QR credential was rejected without a Device Hub')
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  expect(ctx.deviceHub.lookup(beforeHub.peer)?.id).toBeDefined()
  expect(ctx.connection.admit({ headers, socket: carrier() })).toEqual(beforeHub)
})

it('enriches the same QR login with browser hints and preserves them on a reduced request', async () => {
  const { route, service, ctx, registered } = await mount('https://login.example/ui/', 'https:', false)
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const ticket = service.create()
  const page = await registered.resource(new Request(ticket.url))
  expect(page.headers.get('accept-ch')).toBe('Sec-CH-UA-Model, Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List')

  const issuedAt = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(issuedAt)
  const userAgent = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36'
  const first = await exchange(route, credential(ticket), { 'user-agent': userAgent })
  expect(first.status).toBe(204)
  const headers = { host: 'login.example', cookie: first.cookies[0]!.split(';', 1)[0]!, 'user-agent': userAgent }
  const admission = ctx.connection.admit({ headers, socket: carrier() })
  if ('rejection' in admission) throw new Error('QR credential was rejected')
  expect(ctx.deviceHub.lookup(admission.peer)).toMatchObject({
    kind: 'phone', platform: 'android', browser: { name: 'Chrome', version: '145' }, lastLoginAt: issuedAt,
  })
  expect(ctx.deviceHub.lookup(admission.peer)).not.toHaveProperty('model')

  clock.mockReturnValue(issuedAt + 1_000)
  const hinted = {
    ...headers, 'sec-ch-ua-model': '"Pixel 9 Pro"', 'sec-ch-ua-platform': '"Android"',
    'sec-ch-ua-platform-version': '"16.0.0"',
    'sec-ch-ua-full-version-list': '"Chromium";v="145.0.7212.17", "Google Chrome";v="145.0.7212.18"',
  }
  expect(ctx.connection.admit({ headers: hinted, socket: carrier() })).toEqual(admission)
  expect(ctx.deviceHub.lookup(admission.peer)).toMatchObject({
    model: 'Pixel 9 Pro', platform: 'android', platformVersion: '16.0.0',
    browser: { name: 'Chrome', version: '145.0.7212.18' }, lastLoginAt: issuedAt,
  })
  const device = ctx.deviceHub.lookup(admission.peer)
  expect(ctx.connection.admit({ headers, socket: carrier() })).toEqual(admission)
  expect(ctx.deviceHub.lookup(admission.peer)).toEqual(device)
})

it('keeps one QR Peer when a resumed login describes a different browser and system', async () => {
  const { route, service, ctx } = await mount('https://login.example/ui/', 'https:', false)
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const issuedAt = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(issuedAt)
  const result = await exchange(route, credential(service.create()))
  expect(result.status).toBe(204)
  const headers = { host: 'login.example', cookie: result.cookies[0]!.split(';', 1)[0]! }
  const chrome = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.7212.18 Mobile Safari/537.36'
  const admission = ctx.connection.admit({ headers: { ...headers, 'user-agent': chrome }, socket: carrier() })
  if ('rejection' in admission) throw new Error('QR credential was rejected')
  expect(ctx.deviceHub.lookup(admission.peer)).toMatchObject({
    platform: 'android', platformVersion: '14', browser: { name: 'Chrome', version: '145.0.7212.18' }, lastLoginAt: issuedAt,
  })
  const observed = ctx.deviceHub.lookup(admission.peer)
  expect(ctx.connection.admit({ headers, socket: carrier() })).toEqual(admission)
  expect(ctx.deviceHub.lookup(admission.peer)).toEqual(observed)

  const embeddedSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15'
  expect(ctx.connection.admit({ headers: { ...headers, 'user-agent': embeddedSafari }, socket: carrier() })).toEqual(admission)
  expect(ctx.deviceHub.lookup(admission.peer)).toMatchObject({
    platform: 'macos', lastLoginAt: issuedAt,
  })
  expect(ctx.deviceHub.lookup(admission.peer)).not.toHaveProperty('platformVersion')
  expect(ctx.deviceHub.lookup(admission.peer)?.browser).toEqual({ name: 'Safari' })
})

async function qrSession() {
  const { route, service, ctx } = await mount('https://login.example/ui/', 'https:', false)
  const result = await exchange(route, credential(service.create()))
  const headers = { host: 'login.example', cookie: result.cookies[0]!.split(';', 1)[0]! }
  function admit(signal?: AbortSignal) {
    const admission = ctx.connection.admit({ headers, signal })
    if ('rejection' in admission) throw new Error('Expected a valid QR login')
    return admission.peer
  }
  return { ctx, headers, admit }
}

it('keeps a headers-only login until its signed expiry even when overlapping requests finish', async () => {
  const { ctx, headers, admit } = await qrSession()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const first = new AbortController()
    const second = new AbortController()
    const peer = admit(first.signal)
    expect(admit(second.signal)).toBe(peer)
    first.abort()
    expect(admit()).toBe(peer)
    second.abort()
    await vi.advanceTimersByTimeAsync(29 * 86_400_000)
    expect(peer.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(86_400_000)
    expect(peer.signal.aborted).toBe(true)
    expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
  } finally { vi.useRealTimers() }
})

it('retries updated browser details after Hub refuses to register them', async () => {
  const { ctx, headers, admit } = await qrSession()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const peer = admit()
  const updated = { headers: { ...headers, 'sec-ch-ua-model': '"Pixel 8"', 'sec-ch-ua-platform': '"Android"' } }
  const failure = new Error('Device registration failed')
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(DeviceHub.prototype, 'bindLogin').mockImplementationOnce(() => { throw failure })
  expect(ctx.connection.admit(updated)).toEqual({ rejection: 503 })
  expect(ctx.connection.admit(updated)).toEqual({ peer })
  expect(ctx.deviceHub.lookup(peer)?.model).toBe('Pixel 8')
})

it('declines a request cancelled by a directory observer during admission', async () => {
  const { ctx, headers, admit } = await qrSession()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const controller = new AbortController()
  const release = ctx.deviceHub.observeLifecycle((event) => { if (event.type === 'bound') controller.abort() })
  expect(ctx.connection.admit({ headers, signal: controller.signal })).toEqual({ rejection: 401 })
  release()
  expect(admit().signal.aborted).toBe(false)
})

it('reports unexpected rejection from closing a request-owned Peer', async () => {
  const { ctx, admit } = await qrSession()
  const signal = new AbortController()
  const peer = admit(signal.signal)
  const cause = new Error('Request scope cleanup failed')
  const warning = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(peer, 'dispose').mockRejectedValueOnce(cause)
  signal.abort()
  await Promise.resolve()
  expect(warning).toHaveBeenCalledWith('Remote login Peer could not be released', cause)
  await peer.dispose()
})

it('admits a subsequent request immediately even when one effect on the retiring Peer fails', async () => {
  const { ctx, admit } = await qrSession()
  const signal = new AbortController()
  const peer = admit(signal.signal)
  const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  peer.ctx.effect(() => () => { throw new Error('Peer effect failed') })
  signal.abort()
  const next = admit()
  expect(next).not.toBe(peer)
  await peer.dispose()
  expect(logged).toHaveBeenCalled()
  expect(peer.signal.aborted).toBe(true)
  expect(next.signal.aborted).toBe(false)
})

it('keeps an externally disposed Peer in logout cleanup until its upgrade confirms close', async () => {
  const registrations = vi.spyOn(DeviceHub.prototype, 'registerLogoutProvider')
  const { ctx, headers, admit } = await qrSession()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const signal = new AbortController()
  const peer = admit(signal.signal)
  expect(admit()).toBe(peer)
  const id = ctx.deviceHub.lookup(peer)!.id
  const release = Promise.withResolvers<undefined>()
  const socket = new Duplex({ destroy(error, done) { void release.promise.then(() => { done(error) }) } })
  const closed = once(socket, 'close')
  const upgrade = new IncomingMessage(carrier())
  upgrade.headers = headers
  await ctx.waterfall(ctx.webServer, 'webserver/upgrade', upgrade, socket, Buffer.alloc(0), peer, async () => {
    await peer.dispose()
    expect(socket.destroyed).toBe(true)
  })
  expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
  const revoked = vi.fn()
  const provider = registrations.mock.calls[0]![1]
  const logout = Promise.resolve(provider.revokeDevice(id)).then(revoked)
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  expect(revoked).not.toHaveBeenCalled()
  release.resolve(undefined)
  await Promise.all([logout, closed])
  expect(revoked).toHaveBeenCalledOnce()
  expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
})

it('retries concurrent logout dispatches after a Peer misses its close deadline', async () => {
  const registrations = vi.spyOn(DeviceHub.prototype, 'registerLogoutProvider')
  const { ctx, headers, admit } = await qrSession()
  const hub = ctx.plugin(DeviceHub, DeviceHub.Config({}))
  await hub
  const provider = registrations.mock.calls[0]![1]
  const peer = admit()
  const id = ctx.deviceHub.lookup(peer)!.id
  const entered = Promise.withResolvers<undefined>()
  const cleanup = Promise.withResolvers<undefined>()
  const dispose = vi.spyOn(peer, 'dispose').mockImplementationOnce(() => {
    entered.resolve(undefined)
    return cleanup.promise
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const first = expect(provider.revokeDevice(id)).resolves.toEqual({ state: 'partial' })
    await entered.promise
    const retry = expect(provider.revokeDevice(id)).resolves.toEqual({ state: 'partial' })
    await hub.dispose()
    await ctx.plugin(DeviceHub, DeviceHub.Config({}))
    expect(ctx.deviceHub.lookup(peer)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(3000)
    await Promise.all([first, retry])
    expect(dispose).toHaveBeenCalledOnce()
    cleanup.resolve(undefined)
    expect(await provider.revokeDevice(id)).toEqual({ state: 'revoked' })
    expect(peer.signal.aborted).toBe(true)
    expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
  } finally { cleanup.resolve(undefined); vi.useRealTimers() }
})

it('revokes the signed login after its last request has already released the Peer', async () => {
  const registrations = vi.spyOn(DeviceHub.prototype, 'registerLogoutProvider')
  const { ctx, headers, admit } = await qrSession()
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const signal = new AbortController()
  const peer = admit(signal.signal)
  const id = ctx.deviceHub.lookup(peer)!.id
  signal.abort()
  await peer.dispose()
  const provider = registrations.mock.calls[0]![1]
  expect(await provider.ownsDevice(id)).toBe(true)
  await provider.revokeDevice(id)
  expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
})

it('issues separate login cookies and devices for QR redemptions in the same millisecond', async () => {
  const { ctx, route, service } = await mount('https://login.example/ui/', 'https:', false)
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  const first = await exchange(route, credential(service.create()))
  expect(first.status).toBe(204)
  expect(first.cookies).toEqual([expect.stringMatching(/^dsh-remote-.*; Secure$/u)])
  const [auth] = first.cookies
  const host = 'login.example'
  const firstAdmitted = ctx.connection.admit({ headers: { host, cookie: auth!.split(';', 1)[0]! }, socket: carrier() })
  if ('rejection' in firstAdmitted) throw new Error('Initial QR credential was rejected')
  const firstDevice = ctx.deviceHub.lookup(firstAdmitted.peer)
  expect(firstDevice).toBeDefined()
  const independent = await exchange(route, credential(service.create()))
  expect(independent.status).toBe(204)
  expect(independent.cookies).not.toEqual(first.cookies)
  const latest = ctx.connection.admit({ headers: { host, cookie: independent.cookies[0]!.split(';', 1)[0]! }, socket: carrier() })
  if ('rejection' in latest) throw new Error('Second QR credential was rejected')
  expect(latest.peer).not.toBe(firstAdmitted.peer)
  expect(ctx.deviceHub.lookup(latest.peer)?.id).toBeDefined()
  expect(ctx.deviceHub.lookup(latest.peer)?.id).not.toBe(firstDevice?.id)
})

it('keeps a QR Peer, original login time, and later expiry when another tab uses a new invitation', async () => {
  const { ctx, route, service } = await mount('https://login.example/ui/', 'https:', false)
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const day = 86_400_000
    const original = await exchange(route, credential(service.create()))
    const headers = { host: 'login.example', cookie: original.cookies[0]!.split(';', 1)[0]! }
    const admission = ctx.connection.admit({ headers })
    if ('rejection' in admission) throw new Error('Initial QR credential was rejected')
    const { peer } = admission
    const device = ctx.deviceHub.lookup(peer)
    expect(device?.lastLoginAt).toBe(Date.now())

    await vi.advanceTimersByTimeAsync(day)
    const response = await exchange(route, credential(service.create()), headers)
    expect(response.status).toBe(204)
    expect(response.cookies).toEqual([expect.stringMatching(/^dsh-remote-.*=v3\./u)])
    const renewed = { ...headers, cookie: response.cookies[0]!.split(';', 1)[0]! }
    expect(ctx.connection.admit({ headers: renewed })).toEqual(admission)
    expect(ctx.connection.admit({ headers })).toEqual(admission)
    expect(ctx.deviceHub.lookup(peer)).toEqual(device)

    await vi.advanceTimersByTimeAsync(29 * day)
    expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
    expect(peer.signal.aborted).toBe(false)
    expect(ctx.connection.admit({ headers: renewed })).toEqual(admission)
    await vi.advanceTimersByTimeAsync(day)
    expect(ctx.connection.admit({ headers: renewed })).toEqual({ rejection: 401 })
    expect(peer.signal.aborted).toBe(true)
  } finally { vi.useRealTimers() }
})

it('creates a distinct login if a fresh invitation is redeemed with a revoked Cookie', async () => {
  const registrations = vi.spyOn(DeviceHub.prototype, 'registerLogoutProvider')
  const { ctx, route, service } = await mount('https://login.example/ui/', 'https:', false)
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  const original = await exchange(route, credential(service.create()))
  const headers = { host: 'login.example', cookie: original.cookies[0]!.split(';', 1)[0]! }
  const admission = ctx.connection.admit({ headers })
  if ('rejection' in admission) throw new Error('Initial QR credential was rejected')
  const device = ctx.deviceHub.lookup(admission.peer)!
  expect(await registrations.mock.calls[0]![1].revokeDevice(device.id)).toEqual({ state: 'revoked' })

  const response = await exchange(route, credential(service.create()), headers)
  expect(response.status).toBe(204)
  expect(response.cookies).toEqual([expect.stringMatching(/^dsh-remote-.*=v2\./u)])
  const fresh = ctx.connection.admit({ headers: { ...headers, cookie: response.cookies[0]!.split(';', 1)[0]! } })
  if ('rejection' in fresh) throw new Error('Fresh QR credential was rejected')
  expect(fresh.peer).not.toBe(admission.peer)
  expect(ctx.deviceHub.lookup(fresh.peer)?.id).not.toBe(device.id)
  expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
})

it('keeps a QR Peer usable and registers it again when just the Hub reloads', async () => {
  const { route, service, ctx } = await mount('https://login.example/ui/', 'https:', false)
  const hub = ctx.plugin(DeviceHub, DeviceHub.Config({}))
  await hub
  const exchanged = await exchange(route, credential(service.create()), { 'user-agent': 'Mozilla/5.0 (iPhone)' })
  const [cookie] = exchanged.cookies
  const headers = { host: 'login.example', cookie: cookie!.split(';', 1)[0]! }
  const admitted = ctx.connection.admit({ headers, socket: carrier() })
  if ('rejection' in admitted) throw new Error('QR credential was rejected')
  const device = ctx.deviceHub.lookup(admitted.peer)
  expect(device).toMatchObject({ kind: 'phone', platform: 'ios', secure: true })
  await hub.dispose()
  const duringReload = ctx.connection.admit({ headers, socket: carrier() })
  if ('rejection' in duringReload) throw new Error('QR credential was rejected during Hub reload')
  expect(duringReload.peer.id).toBe(admitted.peer.id)
  expect(admitted.peer.signal.aborted).toBe(false)
  await ctx.plugin(DeviceHub, DeviceHub.Config({}))
  expect(ctx.deviceHub.lookup(admitted.peer)).toEqual(device)
})

it('rejects expired, cancelled and replaced invitations and preserves the replacement on stale cancellation', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
  const { route, service } = await mount()
  const expired = service.create()
  now.mockReturnValue(1000 + expired.lifetimeMs)
  expect((await exchange(route, credential(expired))).status).toBe(410)
  expect(service.status(expired.id).ticket).toBe('expired')
  expect(service.cancel(expired.id)).toBe('expired')
  const cancelled = service.create()
  expect(service.cancel(cancelled.id)).toBe('cancelled')
  expect(service.status(cancelled.id).ticket).toBe('cancelled')
  expect((await exchange(route, credential(cancelled))).status).toBe(410)
  const old = service.create()
  const replacement = service.create()
  expect(service.status(old.id).ticket).toBe('replaced')
  expect(service.cancel(old.id)).toBe('replaced')
  expect(service.status(replacement.id).ticket).toBe('pending')
  expect((await exchange(route, credential(old))).status).toBe(410)
  expect((await exchange(route, credential(replacement))).status).toBe(204)
})

it('requires an owner even when a caller bypasses the generated Remote gateway', async () => {
  const { ctx, service } = await mount()
  const ticket = service.create()
  for (const denied of [ctx.remoteConnection, caller(ctx, { kind: 'qr-test-guest' })]) {
    expect(() => denied.status(null)).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
    expect(() => denied.create()).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
    expect(() => denied.loginUrl()).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
    expect(() => denied.cancel(ticket.id)).toThrow(expect.objectContaining({ code: 'remote-connection/owner-required' }))
  }
  expect(service.status(ticket.id).ticket).toBe('pending')
})

it.each(['http://127.0.0.1:4312/ui/', 'https://127.0.0.2/', 'https://localhost/', 'http://[::1]/'])(
  'offers the owner a local Token link at %s and keeps QR login unavailable', async (url) => {
    const { service } = await mount(url)
    expect(service.status(null)).toMatchObject({ url, availability: 'unreachable-host', loginUrlAllowed: true })
    const link = new URL(service.loginUrl())
    expect(link.searchParams.get('token')).toMatch(/^[A-Za-z0-9_-]{43}$/u)
    link.searchParams.delete('token')
    expect(link.href).toBe(url)
    expect(() => service.create()).toThrow(expect.objectContaining({ code: 'remote-connection/unavailable' }))
  },
)

it('requires source admission before returning a loopback Token link', async () => {
  const { ctx, service } = await mount('http://127.0.0.1/')
  ctx.on('webserver/authorize', () => ({ kind: 'deny', status: 403 }), { prepend: true })
  expect(service.status(null).loginUrlAllowed).toBe(false)
  expect(() => service.loginUrl()).toThrow(expect.objectContaining({ code: 'remote-connection/unavailable' }))
})

it('reports a missing Token provider for an admitted loopback address', async () => {
  const { service } = await mount('http://127.0.0.1/', 'http:', false)
  expect(service.status(null).loginUrlAllowed).toBe(true)
  expect(() => service.loginUrl()).toThrow(expect.objectContaining({ code: 'remote-connection/token-unavailable' }))
})

it.each([
  ['http://unknown.example/', 'untrusted-host'],
  ['https://app.localhost/', 'unreachable-host'],
  ['https://[::]/', 'unreachable-host'],
  ['https://0.0.0.0/', 'unreachable-host'],
  ['https://unknown.example/', 'untrusted-host'],
  ['https://127.unknown.example/', 'untrusted-host'],
] as const)('reports the unmet prerequisite for %s', async (url, availability) => {
  const { service } = await mount(url)
  expect(service.status(null)).toMatchObject({ availability, loginUrlAllowed: false })
  expect(() => service.create()).toThrow(expect.objectContaining({ code: 'remote-connection/unavailable', details: { reason: availability } }))
  expect(() => service.loginUrl()).toThrow(expect.objectContaining({ code: 'remote-connection/unavailable', details: { reason: availability } }))
})

it('allows login through a trusted DNS hostname that starts with 127', async () => {
  const url = 'https://127.login.example/'
  const { route, service } = await mount(url)
  expect(service.status(null).availability).toBe('available')
  const ticket = service.create()
  expect(new URL(ticket.url).hostname).toBe('127.login.example')
  expect(new URL(service.loginUrl()).hostname).toBe('127.login.example')
  expect((await exchange(route, credential(ticket), { host: '127.login.example', origin: new URL(url).origin })).status).toBe(204)
})

it('marks QR cookies Secure behind an HTTPS proxy while preserving the upstream cookie audience', async () => {
  const { ctx, route, service } = await mount('https://login.example/ui/', 'http:')
  const result = await exchange(route, credential(service.create()))
  expect(result.status).toBe(204)
  expect(result.headers['set-cookie']).toContain('; Secure')
  const cookie = result.headers['set-cookie']!.split(';', 1)[0]!
  const admitted = ctx.connection.admit({ headers: { host: 'login.example', cookie } })
  if ('rejection' in admitted) throw new Error('Remote proxy Cookie was rejected')
  expect(admitted.peer).not.toBe(ctx.connection.browserPeer)
  const direct = await exchange(route, credential(service.create()), { origin: 'http://login.example' })
  expect(direct.status).toBe(204)
  expect(direct.cookies[0]).toContain('; Secure')
})

it('signs in over HTTP with a non-Secure Remote cookie and rejects replay', async () => {
  const { ctx, route, service } = await mount('http://login.example/ui/', 'http:')
  expect(service.status(null).availability).toBe('available')
  const ticket = service.create()
  expect(ticket.url).toMatch(/^http:\/\/login\.example\/ui\/\?login=qr#[A-Za-z0-9_-]{43}$/)
  expect((await exchange(route, credential(ticket), { origin: 'http://evil.example' })).status).toBe(403)
  expect(service.status(ticket.id).ticket).toBe('pending')
  const headers = { host: 'login.example:80', origin: 'http://login.example' }
  const result = await exchange(route, credential(ticket), headers)
  expect(result.status).toBe(204)
  expect(result.headers['set-cookie']).toContain('HttpOnly; SameSite=Strict')
  expect(result.headers['set-cookie']).not.toContain('; Secure')
  const cookie = result.headers['set-cookie']!.split(';', 1)[0]!
  const admitted = ctx.connection.admit({ headers: { ...headers, cookie } })
  if ('rejection' in admitted) throw new Error('Remote HTTP Cookie was rejected')
  expect(admitted.peer).not.toBe(ctx.connection.browserPeer)
  const replay = await exchange(route, credential(ticket), headers)
  expect(replay.status).toBe(410)
  expect(replay.headers['set-cookie']).toBeUndefined()
})

it('refuses anonymous exchanges while the advertised deployment is unreachable', async () => {
  const { route } = await mount('http://localhost/', 'http:')
  expect((await exchange(route, 'a'.repeat(43), { host: 'localhost', origin: 'http://localhost' })).status).toBe(403)
})

it('removes the root resource and exchange listener and invalidates pending requests when the plugin unloads', async () => {
  const { route, registered, routes, fiber, service } = await mount()
  const ticket = service.create()
  const stream = streamingRequest('POST')
  const res = response()
  const pending = route.handler(stream, res.value)
  const disposing = fiber.dispose()
  stream.push(Buffer.from(credential(ticket)))
  stream.push(null)
  await Promise.all([disposing, pending])
  expect(res.state.status).toBe(410)
  expect(res.state.headers['set-cookie']).toBeUndefined()
  expect(routes).not.toContain(registered)
  expect((await exchange(route, credential(ticket))).status).toBe(404)
  expect(() => service.create()).toThrow(expect.objectContaining({ code: 'remote-connection/disposed' }))
  expect(() => service.loginUrl()).toThrow(expect.objectContaining({ code: 'remote-connection/disposed' }))
})

it('rejects QR URLs above the byte-mode capacity without replacing an outstanding invitation', () => {
  const tickets = new LoginTickets()
  const ticket = tickets.create('https://login.example', 120_000)
  expect(() => tickets.create(`https://login.example/${'a'.repeat(2331)}/`, 120_000)).toThrow(expect.objectContaining({ code: 'remote-connection/url-too-long' }))
  expect(tickets.state(ticket.id)).toBe('pending')
  tickets.dispose()
  expect(tickets.consume(credential(ticket))).toBe(false)
})
