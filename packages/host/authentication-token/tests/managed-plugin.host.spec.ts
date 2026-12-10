/** Default Token logins and Device Hub logout through Gateway connections. */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Socket } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { parseRemoteStreamServerMessage, type RemoteStreamServerMessage } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { credentialKey, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import DeviceHub from '@deepseek-ai/dsh-device-hub'
import { browserProfileId } from '@deepseek-ai/dsh-device-hub/identity'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import Registry from '@deepseek-ai/dsh-typert-registry'
import { expect, it, onTestFinished, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { BrowserAuth } from '../src/browser-auth.ts'
import * as Token from '../src/index.ts'
import { RecordCredentials } from './browser-credentials.ts'

async function host() {
  const ctx = new Context()
  const clients = new Set<Socket>()
  const tabs = new Set<WebSocket>()
  onTestFinished(async () => {
    for (const tab of tabs) tab.terminate()
    for (const socket of clients) socket.destroy()
    await ctx.fiber.dispose()
  })
  const credentials = new RecordCredentials()
  ctx.provide('credentials', credentials)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(Connection)
  const origin = () => ctx.webServer.getOrigin()
  const mount = () => ctx.plugin(Token, { logoutCloseTimeoutMs: 40 })
  const exchange = async () => {
    const auth = await BrowserAuth.create(ctx, ctx.credentials, 30)
    return fetch(auth.authenticatedUrl(origin()), { redirect: 'manual' })
  }
  const login = async () => {
    const response = await exchange()
    expect(response.status).toBe(303)
    const cookie = response.headers.getSetCookie()[0]?.split(';')[0]
    if (!cookie) throw new Error('Token exchange omitted Cookie')
    return cookie
  }
  const socket = () => {
    const carrier = new Socket()
    clients.add(carrier)
    return carrier
  }
  const admit = (cookie: string, carrier?: Socket, headers?: Record<string, string>) => ctx.connection.authentication.authenticate({
    socket: carrier, headers: new Headers({ host: new URL(origin()).host, cookie, ...headers }),
  })
  const tab = async (cookie: string, path = '/api/remote.mux') => {
    const url = new URL(path, origin())
    url.protocol = 'ws:'
    const ws = new WebSocket(url, { headers: { cookie } })
    tabs.add(ws)
    const closed = new Promise<void>(resolve => ws.once('close', () => { tabs.delete(ws); resolve() }))
    const frames: RemoteStreamServerMessage[] = []
    ws.addEventListener('message', ({ data }) => {
      if (typeof data === 'string') frames.push(parseRemoteStreamServerMessage(data))
    })
    await once(ws, 'open')
    const presence = async () => {
      const streamId = randomUUID()
      ws.send(JSON.stringify({ type: 'open', streamId, endpoint: 'deviceHub/presence', payload: { args: {} } }))
      await vi.waitFor(() => {
        expect(frames.find(frame => frame.streamId === streamId)).toMatchObject({
          type: 'item', value: { hostId: ctx.deviceHub.hostId, recognition: 'browser-profile' },
        })
      })
    }
    const recognize = async (profileKey: string) => {
      await presence()
      const method = 'deviceHub/reportRecognition'
      const rpcId = randomUUID()
      const reply = await fetch(new URL('/api/' + method, origin()), {
        method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: { source: 'browser-profile', evidence: profileKey } } }),
      })
      expect(reply.status).toBe(200)
      expect(await reply.json()).toMatchObject({ rpcId, result: { ok: true } })
    }
    return { ws, closed, presence, recognize }
  }
  return { ctx, credentials, origin, mount, login, tab, socket, admit }
}

// Released Token Cookies contain signed dates and authority only.
function previousCookie(credentials: RecordCredentials, authority: string): string {
  const record = credentials.record
  if (record?.kind !== 'grant' || !record.payload || typeof record.payload !== 'object'
    || !('secret' in record.payload) || typeof record.payload.secret !== 'string') {
    throw new Error('Missing Token signing secret')
  }
  const issuedAt = Date.now() - 1000
  const body = Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt: issuedAt + 86_400_000 })).toString('base64url')
  const signature = createHmac('sha256', Buffer.from(record.payload.secret, 'base64url')).update(body).digest('base64url')
  const name = 'dsh-auth-' + createHash('sha256').update(authority).digest('base64url')
  return name + '=v1.' + body + '.' + signature
}

function management(ctx: Context, peer: PeerScope, method = 'requestLogout') {
  const invocation: RemoteInvocation = {
    service: 'deviceHub', request: { namespace: 'deviceHub', method, args: {} }, signal: peer.signal, peer,
    uplink() { throw new Error('Login management does not accept an uplink') },
  }
  return ctx.extend({ invocation }).deviceHub
}

async function mountGateway(ctx: Context) {
  await ctx.plugin(Registry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway)
}

async function gatewayLogins(legacyTarget = false) {
  const fixture = await host()
  const { ctx, mount, login, socket, admit, tab } = fixture
  const token = mount()
  await token
  await mountGateway(ctx)
  const hub = ctx.plugin(DeviceHub)
  await hub
  const actorCookie = await login()
  const targetCookie = legacyTarget ? previousCookie(fixture.credentials, new URL(fixture.origin()).host) : await login()
  const actor = admit(actorCookie, socket())
  if (!('peer' in actor)) throw new Error('Missing managing Peer')
  const signal = actor.peer.signal
  const api = () => management(ctx, actor.peer)
  const actorTab = await tab(actorCookie), first = await tab(targetCookie), second = await tab(targetCookie)
  const actorProfile = randomUUID(), targetProfile = randomUUID()
  await Promise.all([actorTab.recognize(actorProfile), first.recognize(targetProfile), second.recognize(targetProfile)])
  const target = browserProfileId(targetProfile)!
  const logout = () => api().requestLogout(target, signal)
  return {
    ...fixture, token, hub, actorCookie, targetCookie, actorTab, first, second,
    actorProfile, targetProfile, target, logout,
  }
}

it('releases an unregistered Peer and preserves accepted carriers when a later device registration fails', async () => {
  const { ctx, mount, login, socket, admit } = await host()
  await mount()
  const hub = ctx.plugin(DeviceHub)
  await hub
  const cookie = await login()
  const bind = vi.spyOn(DeviceHub.prototype, 'bindLogin')
  const refuse = () => { bind.mockImplementationOnce(() => { throw new Error('Device registration unavailable') }) }
  try {
    refuse()
    expect(admit(cookie)).toEqual({ rejection: 503 })
    const failed = bind.mock.calls[0]![0]
    await vi.waitFor(() => { expect(failed.signal.aborted).toBe(true) })
    await hub.restart()
    expect(bind).toHaveBeenCalledTimes(1)

    const carrier = socket()
    const active = admit(cookie, carrier)
    if ('rejection' in active) throw new Error('Expected registration to succeed on retry')
    expect(active.peer).not.toBe(failed)
    const device = ctx.deviceHub.lookup(active.peer)
    expect(device).toBeDefined()

    const declined = socket()
    for (const incoming of [carrier, declined]) {
      refuse()
      expect(admit(cookie, incoming, { 'sec-ch-ua-platform': '"Android"' })).toEqual({ rejection: 503 })
    }
    expect(declined.listenerCount('close')).toBe(0)
    await hub.restart()
    expect(ctx.deviceHub.lookup(active.peer)).toEqual(device)
    expect(admit(cookie, carrier)).toEqual(active)
    carrier.destroy()
    await vi.waitFor(() => { expect(active.peer.signal.aborted).toBe(true) })
  } finally {
    bind.mockRestore()
  }
})

it('adds a reported browser name to a released login with an unknown login time and platform', async () => {
  const { ctx, credentials, origin, mount, socket, admit } = await host()
  await mount()
  await ctx.plugin(DeviceHub)
  const cookie = previousCookie(credentials, new URL(origin()).host)
  const carrier = socket()
  const accepted = admit(cookie, carrier)
  if ('rejection' in accepted) throw new Error('Released Token login was rejected')
  expect(ctx.deviceHub.lookup(accepted.peer)).not.toHaveProperty('browser')
  expect(admit(cookie, carrier, { 'user-agent': 'Firefox/' })).toEqual(accepted)
  const enriched = ctx.deviceHub.lookup(accepted.peer)
  expect(enriched?.browser).toEqual({ name: 'Firefox' })
  expect(enriched).not.toHaveProperty('platform')
  expect(enriched).not.toHaveProperty('lastLoginAt')
})

it('lists one device when an identified Token login reconnects before reporting its profile', async () => {
  const { ctx, mount, login, socket, admit } = await host()
  await mount()
  await ctx.plugin(DeviceHub)
  const cookie = await login()
  const carrier = socket()
  const original = admit(cookie, carrier)
  if ('rejection' in original) throw new Error('Original Token login was rejected')
  const { peer } = original
  const key = randomUUID()
  const id = browserProfileId(key)!
  const presence = management(ctx, peer, 'presence').presence(peer.signal)[Symbol.asyncIterator]()
  try {
    await presence.next()
    await management(ctx, peer, 'reportRecognition').reportRecognition('browser-profile', key, peer.signal)
  } finally { await presence.return?.() }
  const released = once(peer.signal, 'abort')
  carrier.destroy()
  await released

  const returning = admit(cookie, socket())
  if ('rejection' in returning) throw new Error('Returning Token login was rejected')
  expect(returning.peer).not.toBe(peer)
  const directory = management(ctx, returning.peer, 'list').list(returning.peer.signal)
  expect(directory.currentDeviceId).toBeNull()
  expect(directory.devices).toMatchObject([{ id, states: [{ source: 'dsh/gateway', status: 'disconnected' }] }])
})

it('restores each live Token login’s last recognized device when only the Hub reloads', async () => {
  const { ctx, mount, login, socket, admit } = await host()
  await mount()
  const hub = ctx.plugin(DeviceHub)
  await hub
  const first = admit(await login(), socket())
  const second = admit(await login(), socket())
  if ('rejection' in first || 'rejection' in second) throw new Error('Expected two admitted Token logins')
  const profile = randomUUID()
  const original = browserProfileId(profile)!
  const recognize = (peer: PeerScope, key: string) =>
    management(ctx, peer, 'reportRecognition').reportRecognition('browser-profile', key, peer.signal)
  const directory = () => management(ctx, first.peer, 'list').list(first.peer.signal)
  await recognize(first.peer, profile)
  await recognize(second.peer, profile)

  await hub.restart()
  await recognize(second.peer, profile)
  expect(directory().currentDeviceId).toBeNull()
  expect(directory().devices.map(device => device.id)).toEqual([original])
  await expect(management(ctx, first.peer).requestLogout(original, first.peer.signal))
    .rejects.toMatchObject({ code: 'device-hub/device-required' })

  const changedProfile = randomUUID()
  await recognize(first.peer, changedProfile)
  expect(directory().currentDeviceId).toBe(browserProfileId(changedProfile))
  expect(directory().devices.map(device => device.id)).toEqual(expect.arrayContaining([original, browserProfileId(changedProfile)]))
})

it('registers existing browser Peers when Hub mounts and signs out the target on its original WebSocket', async () => {
  const { ctx, origin, mount, login, tab } = await host()
  await mount()
  await mountGateway(ctx)
  const peers: PeerScope[] = []
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/peer', auth: 'required',
    handler(_req, res, peer) {
      if (peer) peers.push(peer)
      res.end()
    },
  }))
  const read = (cookie: string) => fetch(new URL('/peer', origin()), { headers: { cookie } })
  const actorCookie = await login(), targetCookie = await login()
  const actorTab = await tab(actorCookie), targetTab = await tab(targetCookie)
  expect((await read(actorCookie)).status).toBe(200)
  expect((await read(targetCookie)).status).toBe(200)
  const [actor, target] = peers
  if (!actor || !target) throw new Error('Missing authenticated browser Peer')
  expect(actor.id).not.toBe(target.id)

  await ctx.plugin(DeviceHub)
  expect(ctx.deviceHub.lookup(actor)).toBeDefined()
  expect(ctx.deviceHub.lookup(target)).toBeDefined()
  const actorProfile = randomUUID(), targetProfile = randomUUID()
  await Promise.all([actorTab.recognize(actorProfile), targetTab.recognize(targetProfile)])
  expect(ctx.deviceHub.lookup(actor)?.id).toBe(browserProfileId(actorProfile))
  expect(ctx.deviceHub.lookup(target)?.id).toBe(browserProfileId(targetProfile))
  expect(await management(ctx, actor).requestLogout(browserProfileId(targetProfile)!, actor.signal))
    .toMatchObject({ status: 'completed' })
  await targetTab.closed
  expect((await read(targetCookie)).status).toBe(401)
  await actorTab.recognize(actorProfile)
})

it.each([false, true])('revokes all credentials and tabs identified with one browser profile (legacy=%s)', async (legacy) => {
  const {
    token, mount, login, tab, admit, socket, actorCookie, targetCookie, actorTab, first, second, targetProfile, actorProfile, logout,
  } = await gatewayLogins(legacy)
  const independentCookie = await login()
  const independentTab = await tab(independentCookie)
  await independentTab.recognize(targetProfile)
  expect(await logout()).toMatchObject({ status: 'completed' })
  await Promise.all([first.closed, second.closed, independentTab.closed])
  await actorTab.recognize(actorProfile)
  expect(admit(targetCookie, socket())).toEqual({ rejection: 401 })
  expect(admit(independentCookie, socket())).toEqual({ rejection: 401 })
  await token.dispose()
  await mount()
  expect(admit(targetCookie, socket())).toEqual({ rejection: 401 })
  expect(admit(independentCookie, socket())).toEqual({ rejection: 401 })
  expect(admit(actorCookie, socket())).toHaveProperty('peer')
})

it('revokes the saved credential of a disconnected browser after Token and Hub reload', async () => {
  const {
    ctx, hub, token, mount, actorCookie, targetCookie, actorProfile, first, second, target, tab, socket, admit,
  } = await gatewayLogins(true)
  first.ws.close()
  second.ws.close()
  await Promise.all([first.closed, second.closed])
  await expect.poll(() => ctx.deviceHub.get(target)?.states).toContainEqual({ source: 'dsh/gateway', status: 'disconnected' })
  await token.dispose()
  await hub.restart()
  await mount()
  const actor = admit(actorCookie, socket())
  if (!('peer' in actor)) throw new Error('Returning manager was denied')
  await (await tab(actorCookie)).recognize(actorProfile)
  expect(ctx.deviceHub.get(target)).toBeUndefined()
  expect(await management(ctx, actor.peer).requestLogout(target, actor.peer.signal)).toEqual({
    status: 'completed', deviceId: target, issuers: [{ issuer: 'host-authentication-token', state: 'revoked' }],
  })
  expect(admit(targetCookie, socket())).toEqual({ rejection: 401 })
  expect(admit(actorCookie, socket())).toHaveProperty('peer')
})

it('keeps ordinary Token admission available when saving the first device binding fails', async () => {
  const { ctx, credentials, mount, login, admit, socket, tab } = await host()
  await mount()
  await mountGateway(ctx)
  await ctx.plugin(DeviceHub)
  const cookie = await login()
  const first = await tab(cookie)
  const original = credentials.modifyRecord.bind(credentials)
  let refused = false
  const paused = vi.spyOn(credentials, 'modifyRecord').mockImplementation((key, mutate) => {
    if (!refused && credentialKeyScope(key) === 'host-authentication-token') {
      refused = true
      throw new Error('Temporary device binding write failure')
    }
    return original(key, mutate)
  })
  try {
    await first.recognize(randomUUID())
    await expect.poll(() => ctx.logger.buffer).toContainEqual(expect.objectContaining({
      type: 'warn', args: ['Browser login storage unavailable', 'TOKEN_LOGIN_WRITE_UNAVAILABLE'],
    }))
    expect(admit(cookie, socket())).toHaveProperty('peer')
    expect(first.ws.readyState).toBe(WebSocket.OPEN)
  } finally {
    paused.mockRestore()
  }
})

it.each([true, false])('ends a pending WebSocket handshake during device logout (listener prepended: %s)', async (prepend) => {
  const { ctx, tab, targetCookie, logout } = await gatewayLogins()
  const entered = Promise.withResolvers<undefined>()
  const resume = Promise.withResolvers<undefined>()
  const off = ctx.on('webserver/upgrade', async (_request, _socket, _head, peer, next) => {
    if (peer) entered.resolve(undefined)
    await resume.promise
    await next()
  }, { prepend })
  const opening = tab(targetCookie).then(() => 'accepted', () => 'refused')
  try {
    await entered.promise
    expect(await logout()).toMatchObject({ status: 'completed' })
  } finally {
    resume.resolve(undefined)
    off()
  }
  expect(await opening).toBe('refused')
})

it('admits the same Cookie on a new Peer after its active Peer is disposed externally', async () => {
  const { ctx, targetCookie, targetProfile, target, admit, tab, first, second } = await gatewayLogins()
  const active = admit(targetCookie)
  if ('rejection' in active) throw new Error('Expected an active login')
  expect(ctx.deviceHub.lookup(active.peer)?.id).toBe(target)

  await active.peer.dispose()
  await Promise.all([first.closed, second.closed])
  expect(ctx.deviceHub.lookup(active.peer)).toBeUndefined()
  await expect.poll(() => {
    const returning = admit(targetCookie)
    return 'peer' in returning && returning.peer !== active.peer
  }).toBe(true)
  await (await tab(targetCookie)).recognize(targetProfile)
  const replacement = admit(targetCookie)
  if ('rejection' in replacement) throw new Error('Expected the returning login')
  expect(ctx.deviceHub.lookup(replacement.peer)?.id).toBe(target)
})

it('completes device logout only after other upgrades using the same login have closed', async () => {
  const { ctx, targetCookie, tab, logout } = await gatewayLogins()
  const server = new WebSocketServer({ noServer: true, clientTracking: false })
  const path = '/other-upgrade'
  let serverClosed = false
  ctx.effect(() => ctx.webServer.registerUpgrade({
    path, auth: 'required',
    handler(request, socket, head) {
      server.handleUpgrade(request, socket, head, () => {
        socket.once('close', () => { serverClosed = true })
      })
    },
  }))
  const other = await tab(targetCookie, path)
  expect(serverClosed).toBe(false)
  expect(await logout()).toMatchObject({ status: 'completed' })
  expect(serverClosed).toBe(true)
  await other.closed
})

it('reports partial revocation when an admitted Peer cannot close and keeps the exception private', async () => {
  const { ctx, targetCookie, target, admit, logout } = await gatewayLogins()
  const admitted = admit(targetCookie)
  if (!('peer' in admitted)) throw new Error('Missing target Peer')
  const cause = new Error('Private transport failure')
  const close = vi.spyOn(admitted.peer, 'dispose').mockRejectedValueOnce(cause)
  try {
    expect(await logout()).toEqual({ status: 'failed', deviceId: target, issuers: [{ issuer: Token.name, state: 'partial' }] })
    expect(ctx.logger.buffer).toContainEqual(expect.objectContaining({ type: 'warn', args: ['Token could not close a revoked browser transport', cause] }))
    expect(admit(targetCookie)).toEqual({ rejection: 401 })
  } finally {
    close.mockRestore()
    await admitted.peer.dispose()
  }
})

it('reports a Token revocation write failure to Token and allows a fresh request', async () => {
  const { ctx, credentials, first, logout, target, targetCookie, admit, socket } = await gatewayLogins()
  const original = credentials.modifyRecord.bind(credentials)
  const paused = vi.spyOn(credentials, 'modifyRecord').mockImplementation((key, mutate) => {
    if (credentialKeyScope(key) === 'host-authentication-token') throw new Error('Private storage detail')
    return original(key, mutate)
  })
  try {
    const result = await logout()
    if (result.status !== 'failed') throw new Error('Expected failed credential revocation')
    const failure = { deviceId: target, issuer: Token.name, code: 'DEVICE_HUB_REVOKE_FAILED' }
    expect(ctx.logger.buffer).toContainEqual(expect.objectContaining({ type: 'warn', args: ['Browser logout failed', failure] }))
    expect(first.ws.readyState).toBe(WebSocket.OPEN)
    expect(admit(targetCookie, socket())).toEqual({ rejection: 503 })
  } finally {
    paused.mockRestore()
  }
  await expect.poll(() => admit(targetCookie, socket())).toHaveProperty('peer')
  expect(await logout()).toMatchObject({ status: 'completed' })
  await first.closed
  expect(admit(targetCookie, socket())).toEqual({ rejection: 401 })
})

it('keeps an admitted WebSocket usable on Cookie expiry and closes it on explicit device logout', async () => {
  const { tab, targetCookie, actorTab, first, second, logout } = await gatewayLogins(true)
  const payload = targetCookie.split('.')[1]!
  const { expiresAt } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { expiresAt: number }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt)
  try {
    await expect(tab(targetCookie)).rejects.toThrow('Unexpected server response: 401')
    await first.presence()
    expect(await logout()).toMatchObject({ status: 'completed' })
    await Promise.all([first.closed, second.closed])
    await actorTab.presence()
  } finally {
    clock.mockRestore()
  }
})

it('returns 503 for browser Cookies when logout storage is temporarily unavailable, then recovers', async () => {
  const { ctx, credentials, origin, mount, login } = await host()
  const token = mount()
  await token
  const browser = await login()
  await token.dispose()
  const signer = credentialKey('client-connection', 'browser-session')
  const authority = (await credentials.listRecords()).find(row => row.key !== signer)
  if (!authority) throw new Error('Missing Token logout record')
  const modify = credentials.modifyRecord.bind(credentials)
  const unavailableJournal = vi.spyOn(credentials, 'modifyRecord').mockImplementation((key, mutate) => {
    if (key === authority.key) return Promise.reject(new Error('Login journal is temporarily unavailable'))
    return modify(key, mutate)
  })
  await mount()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/protected', auth: 'required', handler(_req, res) { res.end('ok') },
  }))
  const probe = (cookie: string) => fetch(new URL('/protected', origin()), { headers: { cookie } })
  const unavailable = await probe(browser)
  expect(unavailable.status).toBe(503)
  expect(unavailable.headers.getSetCookie()).toEqual([])
  const auth = await BrowserAuth.create(ctx, ctx.credentials, 30)
  const operator = await fetch(auth.authenticatedUrl(new URL('/connect', origin()).href), { redirect: 'manual' })
  expect(operator.status).toBe(302)
  const apiCookie = operator.headers.getSetCookie()[0]?.split(';')[0]
  if (!apiCookie) throw new Error('Missing API login Cookie')
  expect((await probe(apiCookie)).status).toBe(200)
  unavailableJournal.mockRestore()
  await expect.poll(async () => (await probe(browser)).status).toBe(200)
  expect((await probe(apiCookie)).status).toBe(200)
})

it('drains a ledger recovery in progress when Token unloads and accepts the Cookie after remount', async () => {
  const { ctx, origin, credentials, mount, login } = await host()
  const first = mount()
  await first
  const cookie = await login()
  await first.dispose()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  let recovery = false
  const signing = credentialKey('client-connection', 'browser-session')
  const modify = credentials.modifyRecord.bind(credentials)
  const paused = vi.spyOn(credentials, 'modifyRecord').mockImplementation(async (key, mutate) => {
    if (key !== signing) {
      if (!recovery) throw new Error('Login journal is temporarily unavailable')
      entered.resolve(undefined)
      await release.promise
    }
    return modify(key, mutate)
  })
  const token = mount()
  await token
  recovery = true
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/probe', auth: 'required', handler(_req, res) { res.end('ok') },
  }))
  const probe = () => fetch(new URL('/probe', origin()), { headers: { cookie } })
  const activating = probe()
  try {
    await entered.promise
    expect((await activating).status).toBe(503)
    const unloading = token.dispose()
    release.resolve(undefined)
    await unloading
  } finally {
    release.resolve(undefined)
    paused.mockRestore()
  }
  expect((await probe()).status).toBe(401)
  await mount()
  expect((await probe()).status).toBe(200)
})
