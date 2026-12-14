/** Real Loader composition exercises Token as an independent authentication plugin. */
import { createHash, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { once } from 'node:events'
import type { Duplex } from 'node:stream'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import DeviceHub from '@deepseek-ai/dsh-device-hub'
import type { PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Token from '../src/index.ts'
import { BrowserAuth } from '../src/browser-auth.ts'

/** Loader-composed credentials, WebServer, Connection, and Token on an OS-assigned port. */
async function composed(): Promise<{ ctx: Context; origin: string; auth: BrowserAuth }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-token-plugin-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    if (!isAbsolute(root) || dirname(root) !== resolve(tmpdir()) || !basename(root).startsWith('dsh-token-plugin-')) {
      throw new Error(`refusing unexpected fixture cleanup path: ${root}`)
    }
    await rm(root, { recursive: true, force: true })
  })
  const path = join(root, 'cordis.yml')
  await writeFile(path, [
    { name: 'cordis:credentials', config: { path: join(root, '.credentials.yaml'), watch: false } },
    { name: 'cordis:webserver', config: { host: '127.0.0.1', port: 0 } },
    { name: 'cordis:connection' },
    { id: 'token', name: 'cordis:token' },
  ].map(row => `- ${JSON.stringify(row)}`).join('\n') + '\n')
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    include: Include, credentials: LocalCredentials, webserver: WebServer, connection: Connection, token: Token,
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  const origin = `http://127.0.0.1:${ctx.webServer.port}`
  return { ctx, origin, auth: await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30) }
}

it('accepts an existing browser Cookie after restoring the signing record alone', async () => {
  const { ctx, origin, auth } = await composed()
  await ctx.plugin(DeviceHub)
  const response = await fetch(auth.authenticatedUrl(origin), { redirect: 'manual' })
  expect(response.status).toBe(303)
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0]
  if (!cookie) throw new Error('Missing signed Cookie')
  const key = credentialKey('client-connection', 'browser-session')
  const signing = await ctx.credentials.readRecord(key)
  const token = [...ctx.loader.entries()].find(entry => entry.options.id === 'token')
  if (!token?.fiber || !signing) throw new Error('Missing Token provider or signing record')
  await token.fiber.dispose()
  for (const { key: storedKey } of await ctx.credentials.listRecords()) {
    if (storedKey !== key) await ctx.credentials.deleteRecord(storedKey)
  }
  await ctx.plugin(Token)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/restored', auth: 'required', handler(_req, res) { res.end('restored') },
  }))
  const restored = await fetch(new URL('/restored', origin), { headers: { cookie } })
  expect([restored.status, await restored.text()]).toEqual([200, 'restored'])
  expect(restored.headers.getSetCookie()).toEqual([])
  expect(await ctx.credentials.readRecord(key)).toEqual(signing)
})

it('binds independent logins from headers and reuses each Peer on the network across Hub reload', async () => {
  const { ctx, origin, auth } = await composed()
  const hub = ctx.plugin(DeviceHub)
  await hub
  const loginAt = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(loginAt)
  const exchange = async (cookie?: string) => {
    const response = await fetch(auth.authenticatedUrl(origin), { redirect: 'manual', headers: cookie ? { cookie } : {} })
    expect(response.status).toBe(303)
    expect(response.headers.get('accept-ch')).toBe('Sec-CH-UA-Model, Sec-CH-UA-Platform-Version, Sec-CH-UA-Full-Version-List')
    return response.headers.getSetCookie()[0]!.split(';')[0]!
  }
  const [firstCookie, otherCookie] = await Promise.all([exchange(), exchange()]).finally(() => { clock.mockRestore() })
  expect(otherCookie).not.toBe(firstCookie)
  const admit = (cookie: string, headers?: Record<string, string>) => {
    const result = ctx.connection.authentication.authenticate({ headers: new Headers({ host: new URL(origin).host, cookie, ...headers }) })
    if ('rejection' in result) throw new Error('Valid Token login was rejected')
    return result.peer
  }
  const first = admit(firstCookie), other = admit(otherCookie)
  expect(first.id).not.toBe(other.id)
  const firstDevice = ctx.deviceHub.lookup(first), otherDevice = ctx.deviceHub.lookup(other)
  expect(firstDevice).toMatchObject({ lastLoginAt: loginAt })
  expect(firstDevice).not.toHaveProperty('model')
  expect(otherDevice).toMatchObject({ lastLoginAt: loginAt })
  expect(firstDevice?.id).not.toBe(otherDevice?.id)
  const browser = browserTransport(ctx, origin)
  const userAgent = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'
  const tab = await browser.open(firstCookie, {
    'user-agent': userAgent,
    'sec-ch-ua-platform': '"Android"',
    'sec-ch-ua-model': '"Pixel 8"',
    'sec-ch-ua-platform-version': '"15.0.0"',
    'sec-ch-ua-full-version-list': '"Chromium";v="134.0.6998.89", "Google Chrome";v="134.0.6998.89"',
  })
  expect(tab.peer).toBe(first)
  expect(admit(await exchange(firstCookie), { 'user-agent': userAgent })).toBe(tab.peer)
  await hub.restart()
  expect(ctx.deviceHub.lookup(first)).toMatchObject({
    id: firstDevice?.id, lastLoginAt: loginAt, model: 'Pixel 8', platform: 'android', platformVersion: '15.0.0',
    browser: { name: 'Chrome', version: '134.0.6998.89' },
  })
  expect(ctx.deviceHub.lookup(other)).toEqual(otherDevice)
  expect(admit(otherCookie)).toBe(other)
  await browser.close(tab)
  expect(ctx.deviceHub.lookup(first)).toBeUndefined()
  expect(ctx.deviceHub.lookup(other)).toEqual(otherDevice)
})

function browserTransport(ctx: Context, origin: string, path = '/browser-upgrade') {
  type BrowserConnection = { socket: Duplex; peer: PeerScope; closed: Promise<unknown[]> }
  type UpgradeResult = { status: number | undefined; connection?: BrowserConnection }
  const peers = new Map<string, PeerScope>()
  ctx.effect(() => ctx.webServer.registerUpgrade({
    path, auth: 'required',
    handler(_request, socket, _head, peer) {
      if (peer === undefined) throw new Error('Expected an authenticated browser Peer')
      peers.set(peer.id, peer)
      // Mirror the Gateway's ownership of the transport by the admitted Peer.
      const release = peer.ctx.effect(() => () => { socket.end() })
      socket.once('close', () => { void release() })
      socket.once('end', () => { socket.end() })
      socket.write([
        'HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: fixture', `X-Fixture-Peer: ${peer.id}`, '', '',
      ].join('\r\n'))
      socket.on('data', (data: Buffer) => { socket.write(data) })
    },
  }))
  const upgrade = (cookie: string, headers: Record<string, string> = {}) => new Promise<UpgradeResult>((resolve, reject) => {
    const request = httpRequest(new URL(path, origin), {
      headers: { ...headers, cookie, connection: 'Upgrade', upgrade: 'fixture' },
    })
    request.once('upgrade', (response, socket) => {
      const closed = once(socket, 'close')
      onTestFinished(async () => { socket.destroy(); await closed })
      socket.resume()
      const id = response.headers['x-fixture-peer']
      const peer = typeof id === 'string' ? peers.get(id) : undefined
      if (peer === undefined) { reject(new Error('Upgrade did not identify its admitted browser Peer')); return }
      resolve({ status: response.statusCode, connection: { socket, peer, closed } })
    })
    request.once('response', (response) => {
      response.resume()
      response.socket.once('close', () => { resolve({ status: response.statusCode }) })
    })
    request.once('error', reject)
    request.end()
  })
  const open = async (cookie: string, headers?: Record<string, string>): Promise<BrowserConnection> => {
    const { connection, status } = await upgrade(cookie, headers)
    expect(status).toBe(101)
    if (connection === undefined) throw new Error('Expected an open browser upgrade')
    return connection
  }
  const close = async ({ socket, peer, closed }: BrowserConnection): Promise<void> => {
    const released = once(peer.signal, 'abort')
    socket.end()
    await Promise.all([closed, released])
  }
  return { upgrade, open, close }
}

it('keeps an API operator connected while a default browser login is signed out', async () => {
  const { ctx, origin, auth } = await composed()
  await ctx.plugin(DeviceHub)
  const exchange = async (path: string) => {
    const reply = await fetch(auth.authenticatedUrl(new URL(path, origin).href), { redirect: 'manual' })
    const cookie = reply.headers.getSetCookie()[0]?.split(';')[0]
    if (!cookie) throw new Error('Missing login Cookie')
    return cookie
  }
  const operator = await browserTransport(ctx, origin, '/api/remote.mux').open(await exchange('/connect'))
  const browser = browserTransport(ctx, origin)
  const current = await browser.open(await exchange('/'))
  const cookie = await exchange('/')
  const target = await browser.open(cookie)
  const signal = current.peer.signal
  const service = (peer: PeerScope) => {
    const invocation: RemoteInvocation = {
      service: 'deviceHub', request: { namespace: 'deviceHub', method: 'presence', args: {} }, peer, signal: peer.signal,
      uplink() { throw new Error('Device management accepts no uplink') },
    }
    return ctx.extend({ invocation }).deviceHub
  }
  const actor = service(current.peer), targetDevice = service(target.peer)
  const actorPresence = actor.presence(signal)[Symbol.asyncIterator]()
  const targetPresence = targetDevice.presence(target.peer.signal)[Symbol.asyncIterator]()
  try {
    await Promise.all([actorPresence.next(), targetPresence.next()])
    await Promise.all([
      actor.reportRecognition('browser-profile', randomUUID(), signal),
      targetDevice.reportRecognition('browser-profile', randomUUID(), target.peer.signal),
    ])
    const row = ctx.deviceHub.lookup(target.peer)
    if (!row) throw new Error('Missing target device')
    expect(await actor.requestLogout(row.id, signal)).toMatchObject({ status: 'completed' })
    await target.closed
  } finally {
    await Promise.all([actorPresence.return?.(), targetPresence.return?.()])
  }
  await expect.poll(async () => (await browser.upgrade(cookie)).status).toBe(401)
  const pong = once(operator.socket, 'data')
  operator.socket.write('ping')
  expect(await pong).toEqual([Buffer.from('ping')])
  expect(operator.peer.signal.aborted).toBe(false)
})

it('serves token exchanges through WebServer and keeps token-owned Peers outside Connection defaults', async () => {
  const { ctx, origin, auth } = await composed()
  const login = new URL(auth.authenticatedUrl(origin))
  expect(login.searchParams.get('token')).toMatch(/^[A-Za-z0-9_-]{43}$/)
  const exchanged = await fetch(login, { redirect: 'manual' })
  expect(exchanged.status).toBe(303)
  expect(exchanged.headers.get('location')).toBe('./')
  const cookie = exchanged.headers.get('set-cookie')?.split(';', 1)[0]
  expect(cookie).toBeDefined()
  const headers = { host: new URL(origin).host, cookie }
  const admission = ctx.connection.authentication.authenticate({ headers })
  if ('rejection' in admission) throw new Error('token Cookie was rejected')
  expect(admission.peer).not.toBe(ctx.connection.browserPeer)
  expect(ctx.connection.authentication.authenticate({ headers })).toEqual(admission)

  const another = await fetch(login, { redirect: 'manual' })
  const anotherCookie = another.headers.get('set-cookie')?.split(';', 1)[0]
  const anotherAdmission = ctx.connection.admit({ headers: { ...headers, cookie: anotherCookie } })
  if ('rejection' in anotherAdmission) throw new Error('second browser Cookie was rejected')
  expect(anotherAdmission.peer).not.toBe(admission.peer)

  const apiUrl = new URL(auth.authenticatedUrl(new URL('/connect', login).href))
  for (const source of [{ host: 'untrusted.example' }, { origin: 'http://untrusted.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    const refused = await new Promise<{ status: number | undefined; cookie: string[] | undefined }>((resolve, reject) => {
      const request = httpRequest(apiUrl, { headers: source }, (response) => {
        response.resume()
        response.once('end', () => { resolve({ status: response.statusCode, cookie: response.headers['set-cookie'] }) })
      })
      request.once('error', reject)
      request.end()
    })
    expect(refused.status).toBe(403)
    expect(refused.cookie).toBeUndefined()
  }
  const connected = await fetch(apiUrl, { redirect: 'manual' })
  expect(connected.status).toBe(302)
  const apiCookie = connected.headers.get('set-cookie')?.split(';', 1)[0]
  const apiHeaders = { host: new URL(origin).host, cookie: apiCookie }
  const api = ctx.connection.admit({ headers: apiHeaders })
  if ('rejection' in api) throw new Error('API Cookie was rejected')
  expect(api.peer).not.toBe(admission.peer)
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/page.html', auth: 'required',
    resource: async (_request, peer) => Response.json({ id: peer?.id }),
  }))
  const page = await fetch(new URL('/page.html', login), { headers: { cookie: apiCookie! } })
  expect(page.status).toBe(200)
  expect(await page.json()).toEqual({ id: api.peer.id })
  ctx.effect(() => ctx.webServer.registerUpgrade({
    path: '/api/remote.mux',
    handler(_request, socket) {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: fixture\r\n\r\n')
    },
  }))
  const socket = await new Promise<Duplex>((resolve, reject) => {
    const request = httpRequest(new URL('/api/remote.mux', origin), {
      headers: { cookie: apiCookie!, connection: 'Upgrade', upgrade: 'fixture' },
    })
    request.once('upgrade', (_response, socket) => { resolve(socket) })
    request.once('error', reject)
    request.end()
  })
  socket.resume()
  const closed = once(socket, 'close')
  onTestFinished(async () => { socket.destroy(); await closed })
  await api.peer.dispose()
  await closed
  expect((await fetch(new URL('/page.html', login), { headers: { cookie: apiCookie! } })).status).toBe(401)
  expect(ctx.connection.admit({ headers: apiHeaders })).toEqual({ rejection: 401 })

  const originalToken = login.searchParams.get('token')
  const token = [...ctx.loader.entries()].find(entry => entry.options.id === 'token')
  if (token?.fiber === undefined) throw new Error('token provider did not activate')
  await token.fiber.dispose()
  expect(admission.peer.signal.aborted).toBe(true)
  expect(ctx.connection.admit({ headers })).toEqual({ rejection: 401 })
  await ctx.plugin(Token, { cookieMaxAgeDays: 30 }).await()
  const reloaded = await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30)
  const restarted = new URL(reloaded.authenticatedUrl(origin))
  expect(restarted.searchParams.get('token')).toBe(originalToken)
  const resumed = ctx.connection.authentication.authenticate({ headers })
  if ('rejection' in resumed) throw new Error('existing Cookie did not survive provider reload')
  expect(resumed.peer).not.toBe(admission.peer)
})

it('accepts browser sign-in and connections when the device directory is full of active browsers', async () => {
  const { ctx, auth, origin } = await composed()
  const config = { maxDevices: 1, pollIntervalMs: 2000 }
  const hub = ctx.plugin(DeviceHub, config)
  await hub.await()
  const login = auth.authenticatedUrl(origin)
  const prepare = await fetch(login, {
    redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (iPhone)', 'x-forwarded-proto': 'https' },
  })
  expect(prepare.status).toBe(303)
  const cookie = prepare.headers.getSetCookie()[0]!.split(';', 1)[0]!
  const browser = browserTransport(ctx, origin)
  const first = await browser.open(cookie)
  const device = ctx.deviceHub.lookup(first.peer)
  expect(device).toMatchObject({
    kind: 'phone', secure: false, states: [{ source: 'dsh/admission', status: 'preparing' }],
  })
  const controller = new AbortController()
  const invocation: RemoteInvocation = {
    service: 'deviceHub', request: { namespace: 'deviceHub', method: 'presence', args: {} },
    peer: first.peer, signal: controller.signal,
    uplink: () => { throw new Error('Device presence accepts no uplink') },
  }
  const stream = ctx.extend({ invocation }).deviceHub.presence(controller.signal)[Symbol.asyncIterator]()
  try {
    await stream.next()
    const full = await fetch(login, { redirect: 'manual' })
    expect(full.status).toBe(303)
    const secondCookie = full.headers.getSetCookie()[0]!.split(';', 1)[0]!
    const second = await browser.open(secondCookie)
    const other = ctx.deviceHub.lookup(second.peer)
    expect(other?.id).toMatch(/^[a-f0-9-]{36}$/u)
    expect(other?.id).not.toBe(device?.id)
    expect(ctx.deviceHub.lookup(first.peer)).toMatchObject({ states: [{ source: 'dsh/gateway', status: 'live' }] })
    await browser.close(second)
  } finally {
    controller.abort()
    await stream.return?.()
  }
  await browser.close(first)
})

it('uses the active browser Peer for HTTP while the directory is absent and registers it again on return', async () => {
  const { ctx, auth, origin } = await composed()
  const hub = ctx.plugin(DeviceHub)
  await hub.await()
  const exchange = await fetch(auth.authenticatedUrl(origin), { redirect: 'manual' })
  const cookie = exchange.headers.getSetCookie()[0]!.split(';', 1)[0]!
  const browser = browserTransport(ctx, origin)
  const first = await browser.open(cookie)
  const device = ctx.deviceHub.lookup(first.peer)
  expect(device).toBeDefined()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/browser-peer', auth: 'required',
    resource: async (_request, peer) => new Response(peer?.id),
  }))

  await hub.dispose()
  expect(first.peer.signal.aborted).toBe(false)
  const duringReload = await fetch(new URL('/browser-peer', origin), { headers: { cookie, connection: 'close' } })
  expect(await duringReload.text()).toBe(first.peer.id)
  await ctx.plugin(DeviceHub).await()
  expect(ctx.deviceHub.lookup(first.peer)).toEqual(device)
  await browser.close(first)
})

it('keeps an admitted browser upgrade connected when its Cookie expires', async () => {
  const { ctx, origin, auth } = await composed()
  const exchange = await fetch(auth.authenticatedUrl(origin), { redirect: 'manual' })
  expect(exchange.status).toBe(303)
  const cookie = exchange.headers.getSetCookie()[0]?.split(';', 1)[0]
  if (cookie === undefined) throw new Error('Token exchange did not issue a browser Cookie')
  const headers = { host: new URL(origin).host, cookie }
  const credential = auth.authenticateBrowser({ headers }, false)
  if (credential === undefined) throw new Error('Token exchange issued an invalid browser Cookie')

  await ctx.plugin(DeviceHub).await()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/page.html', auth: 'required',
    resource: async () => new Response('signed in'),
  }))
  const browser = browserTransport(ctx, origin)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: credential.expiresAt - 100 })
  try {
    const opened = await browser.open(cookie)
    const { socket, peer } = opened
    await vi.advanceTimersByTimeAsync(100)
    expect(Date.now()).toBe(credential.expiresAt)
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'], now: credential.expiresAt })
    expect((await fetch(new URL('/page.html', origin), { headers: { cookie } })).status).toBe(401)
    expect(await browser.upgrade(cookie)).toEqual({ status: 401 })
    expect(peer.signal.aborted).toBe(false)
    const echo = once(socket, 'data')
    socket.write('x')
    expect(await echo).toEqual([Buffer.from('x')])

    await browser.close(opened)
    expect(ctx.deviceHub.lookup(peer)).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('issues only the login Cookie and accepts it again after the last socket closes or Token reloads', async () => {
  const { ctx, auth, origin } = await composed()
  await ctx.plugin(DeviceHub).await()
  const browser = browserTransport(ctx, origin)
  const login = await fetch(auth.authenticatedUrl(origin), {
    redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (iPhone)' },
  })
  expect(login.status).toBe(303)
  expect(login.headers.getSetCookie()).toEqual([expect.stringMatching(/^dsh-auth-/u)])
  const cookie = login.headers.getSetCookie()[0]!.split(';', 1)[0]!
  const first = await browser.open(cookie)
  const device = ctx.deviceHub.lookup(first.peer)
  expect(device?.kind).toBe('phone')
  expect(device?.platform).toBeUndefined()
  const untracked = ctx.connection.admit({ headers: { host: new URL(origin).host, cookie } })
  if ('rejection' in untracked) throw new Error('Token credential required a transport')
  expect(untracked.peer).toBe(first.peer)
  await browser.close(first)
  expect(ctx.deviceHub.lookup(first.peer)).toBeUndefined()

  const reopened = await browser.open(cookie, { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)' })
  expect(reopened.peer).not.toBe(first.peer)
  expect(ctx.deviceHub.lookup(reopened.peer)).toMatchObject({ id: device?.id, platform: 'ios' })
  const token = [...ctx.loader.entries()].find(entry => entry.options.id === 'token')
  if (token?.fiber === undefined) throw new Error('token provider did not activate')
  await token.fiber.dispose()
  expect(reopened.peer.signal.aborted).toBe(true)
  await ctx.plugin(Token, { cookieMaxAgeDays: 30 }).await()
  const resumed = await browser.open(cookie, { 'sec-ch-ua-platform': '"Android"', 'user-agent': 'Mozilla/5.0 (Linux)' })
  expect(resumed.peer).not.toBe(reopened.peer)
  expect(ctx.deviceHub.lookup(resumed.peer)).toMatchObject({ id: device?.id, kind: 'phone', platform: 'android' })
  await browser.close(resumed)
})

it('answers a sign-in that carries 17 other ports\' Cookies by expiring the earliest one', async () => {
  const { ctx, origin, auth } = await composed()
  // Counted down from the OS-assigned listener port, so none of them is the listener's own authority.
  const listenerPort = Number(new URL(origin).port)
  const others = Array.from({ length: 17 }, (_, index) => {
    const name = `dsh-auth-${createHash('sha256').update(`127.0.0.1:${String(listenerPort - 1 - index)}`).digest('base64url')}`
    const claim = Buffer.from(JSON.stringify({ issuedAt: 1_795_000_000_000 + index }), 'utf8').toString('base64url')
    return { name, pair: `${name}=v1.${claim}.unverified` }
  })
  const exchanged = await fetch(auth.authenticatedUrl(origin), {
    redirect: 'manual',
    headers: { cookie: others.map(other => other.pair).join('; ') },
  })
  expect(exchanged.status).toBe(303)
  const [minted, ...expired] = exchanged.headers.getSetCookie()
  expect(expired).toEqual([
    `${others[0]!.name}=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Strict`,
  ])
  const headers = { host: new URL(origin).host, cookie: minted?.split(';', 1)[0] }
  if ('rejection' in ctx.connection.authentication.authenticate({ headers })) throw new Error('minted Cookie was rejected')
})
