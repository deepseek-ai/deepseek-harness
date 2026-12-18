/** Node half: registers the /api prefix route bridging to the api gateway. */
import { EventEmitter, once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import { PassThrough, Readable } from 'node:stream'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { IndexInjection, WebServer, WebRoute, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import {
  API_PATH,
  Config,
  type RpcId,
  apply,
  inject,
  type ClientRequest,
  type ConnectionConfig,
  type HostConnectionHandle,
  type PeerScope,
} from '../src/index.ts'
import { DEFAULT_MAX_REQUEST_BODY_BYTES } from '../src/http-bridge.ts'
import { provideBrowserCredentials } from './browser-credentials.ts'
import * as Token from '@deepseek-ai/dsh-host-authentication-token'
import { BrowserAuth } from '@deepseek-ai/dsh-host-authentication-token/src/browser-auth.ts'

/** The Peer an index render speaks for; this listener reads no field of it. */
const PAGE_PEER = { principal: { kind: 'owner' } } as Parameters<WebServer['renderIndex']>[1]

/** Structural webServer fake recording both route registries. */
function fakeHttpServer(
  ctx: Context,
  routes: WebRoute[],
  upgrades: WebUpgradeRoute[],
  host = '127.0.0.1',
  protocol: WebServer['protocol'] = 'http:',
): Pick<WebServer, 'register' | 'registerUpgrade' | 'tapIndex' | 'port' | 'host' | 'protocol'> {
  return {
    host,
    protocol,
    register(route: WebRoute) {
      if (routes.some(candidate => candidate.kind === route.kind && candidate.path === route.path)) {
        throw new Error(`duplicate route ${route.path}`)
      }
      const registered: WebRoute = {
        ...route,
        async handler(request, response, peer) {
          if (peer !== undefined) return route.handler(request, response, peer)
          if (response.destroyed) return
          const facts = { headers: request.headers, method: request.method, socket: request.socket,
            url: new URL(request.url ?? '/', `${protocol}//localhost`), transport: 'http' as const }
          const policy = typeof route.auth === 'function' ? route.auth(facts) : route.auth ?? 'required'
          const admission = ctx.bail('webserver/authorize', facts, policy)
          if (admission?.kind === 'deny') {
            response.writeHead(admission.status)
            response.end(admission.status === 401 ? 'unauthorized' : admission.status === 503 ? 'authentication unavailable' : 'forbidden')
            return
          }
          await route.handler(request, response, admission?.peer)
        },
      }
      routes.push(registered)
      return () => { routes.splice(routes.indexOf(registered), 1) }
    },
    registerUpgrade(route) {
      upgrades.push(route)
      return () => { upgrades.splice(upgrades.indexOf(route), 1) }
    },
    tapIndex: () => () => {},
    port: 0,
  }
}

/** Bodyless GET carrying the given headers (enough for the trust fence + bridge). */
function fakeRequest(headers: Record<string, string>, url = `${API_PATH}/session.list`): IncomingMessage {
  const request = Readable.from([]) as IncomingMessage
  Object.assign(request, { url, method: 'GET', headers, socket: { destroyed: false } })
  return request
}

/** JSON POST carrying a complete client-request envelope. */
function fakePost(headers: Record<string, string>, url: string, body: unknown): IncomingMessage {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage
  Object.assign(request, { url, method: 'POST', headers: { 'content-type': 'application/json', ...headers }, socket: { destroyed: false } })
  return request
}

/** Raw POST for malformed-body and media-type boundary cases. */
function fakeRawPost(headers: Record<string, string>, url: string, body: string): IncomingMessage {
  const request = Readable.from([Buffer.from(body)]) as IncomingMessage
  Object.assign(request, { url, method: 'POST', headers })
  return request
}

/** Response recorder compatible with both the fence's short-circuit and the bridge. */
function fakeResponse(): {
  response: ServerResponse
  state: { status?: number; headers?: Record<string, string>; body?: unknown }
} {
  const state: { status?: number; headers?: Record<string, string>; body?: unknown } = {}
  const chunks: Buffer[] = []
  const response = Object.assign(new EventEmitter(), {
    writableEnded: false,
    writeHead(value: number, headers?: Record<string, string>) {
      state.status = value
      if (headers !== undefined) state.headers = headers
      return this
    },
    write(value: string | Uint8Array) { chunks.push(Buffer.from(value)); return true },
    end(this: { writableEnded: boolean }, value?: unknown) {
      if (typeof value === 'string' || value instanceof Uint8Array) chunks.push(Buffer.from(value))
      else if (value !== undefined) throw new TypeError('fake response only accepts string or Uint8Array bodies')
      if (chunks.length > 0) state.body = Buffer.concat(chunks).toString()
      this.writableEnded = true
      return this
    },
  }) as unknown as ServerResponse
  return { response, state }
}

async function mountConnection(ctx: Context, config?: ConnectionConfig & { cookieMaxAgeDays?: number }) {
  const connection = ctx.plugin({ inject: [...inject], apply }, config)
  await connection.await()
  const token = ctx.plugin(Token, { cookieMaxAgeDays: config?.cookieMaxAgeDays ?? 30 })
  await token.await()
  return {
    await: async () => {},
    dispose: async () => { await token.dispose(); await connection.dispose() },
  }
}

async function mounted(
  config?: ConnectionConfig & { cookieMaxAgeDays?: number },
  protocol: WebServer['protocol'] = 'http:',
  credentials?: CredentialProvider,
): Promise<{
  ctx: Context
  routes: WebRoute[]
  upgrades: WebUpgradeRoute[]
  connection: HostConnectionHandle
  dispose: () => Promise<void>
}> {
  const ctx = new Context()
  const routes: WebRoute[] = []
  const upgrades: WebUpgradeRoute[] = []
  if (credentials === undefined) provideBrowserCredentials(ctx)
  else ctx.provide('credentials', credentials)
  ctx.provide('webServer', fakeHttpServer(ctx, routes, upgrades, '127.0.0.1', protocol) as WebServer)
  const fiber = await mountConnection(ctx, config)
  await fiber.await()
  return {
    ctx,
    routes,
    upgrades,
    connection: ctx.get('connection') as HostConnectionHandle,
    dispose: () => fiber.dispose(),
  }
}

/** Read the test root's token implementation without a production URL service. */
async function loginUrl(ctx: Context, base: string): Promise<URL> {
  const auth = await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30)
  return new URL(auth.authenticatedUrl(base))
}

/** Exchange the root token through the owning plugin's HTTP middleware. */
async function browserCookie(ctx: Context, authority: string): Promise<string> {
  const url = await loginUrl(ctx, `http://${authority}`)
  const exchanged = fakeResponse()
  await ctx.waterfall('webserver/request',
    fakeRequest({ host: authority }, `${url.pathname}${url.search}`), exchanged.response, async () => {})
  const setCookie = exchanged.state.headers?.['set-cookie']
  if (setCookie === undefined) throw new Error('browser token exchange did not set a cookie')
  return setCookie.split(';', 1)[0]!
}

describe('connection node half', () => {
  it('reports provider failures on custom RPC routes without writing to a destroyed response', async () => {
    const { ctx, connection, routes, dispose } = await mounted()
    const handler = vi.fn(async () => ({ ok: true as const, value: null }))
    try {
      ctx.connection.authentication.register({ authenticate() { throw new Error('provider unavailable') } })
      connection.rpc.handle('/custom', handler)
      const route = routes.find(route => route.path === '/custom')!
      const failed = fakeResponse()
      await route.handler(fakeRequest({ host: 'localhost' }, '/custom/read'), failed.response)
      expect(failed.state).toMatchObject({ status: 503, body: 'authentication unavailable' })
      const disconnected = fakeResponse()
      Object.assign(disconnected.response, { destroyed: true })
      await route.handler(fakeRequest({ host: 'localhost' }, '/custom/read'), disconnected.response)
      expect(disconnected.state).toEqual({})
      expect(handler).not.toHaveBeenCalled()
    } finally {
      await dispose()
    }
  })

  it('dispatches already admitted Peers without checking credentials again', async () => {
    const { ctx, connection, routes, dispose } = await mounted()
    const peer = connection.createPeer({ principal: { kind: 'owner' } })
    const authenticate = vi.fn(() => undefined)
    const handler = vi.fn(async () => ({ ok: true as const, value: null }))
    ctx.connection.authentication.register({ authenticate })
    connection.rpc.intercept('/api', () => true, handler)
    connection.rpc.handle('/custom', handler)
    try {
      for (const channel of ['/api', '/custom']) {
        const route = routes.find(route => route.path === channel)!
        const response = fakeResponse()
        await route.handler(fakePost({ host: 'untrusted.example' }, `${channel}/read`, {
          type: 'client-request', rpcId: 'admitted', method: 'read', payload: {},
        }), response.response, peer)
        expect(response.state.status).toBe(200)
        const disconnected = fakeResponse()
        Object.assign(disconnected.response, { destroyed: true })
        await route.handler(fakeRequest({ host: 'untrusted.example' }), disconnected.response, peer)
        expect(disconnected.state).toEqual({})
      }
      expect(authenticate).not.toHaveBeenCalled()
      expect(handler).toHaveBeenCalledTimes(2)
    } finally { await dispose() }
  })

  it('runs request admission after authentication and removes it with its owning fiber', async () => {
    const { ctx, routes, dispose } = await mounted()
    let admitted = 0
    const guard = ctx.plugin({ apply(owner: Context) {
      owner.on('connection/request', async (_request, response) => {
        admitted++
        response.writeHead(503)
        response.end()
      })
    } })
    try {
      await guard.await()
      const unauthorized = fakeResponse()
      await routes[0]!.handler(fakeRequest({ host: 'localhost' }), unauthorized.response)
      expect(unauthorized.state.status).toBe(401)
      expect(admitted).toBe(0)
      const headers = { host: 'localhost', cookie: await browserCookie(ctx, 'localhost') }
      const refused = fakeResponse()
      await routes[0]!.handler(fakeRequest(headers), refused.response)
      expect(refused.state.status).toBe(503)
      expect(admitted).toBe(1)
      await guard.dispose()
      const allowed = fakeResponse()
      await routes[0]!.handler(fakeRequest(headers), allowed.response)
      expect(allowed.state.status).toBe(404)
      expect(admitted).toBe(1)
    } finally { await guard.dispose(); await dispose() }
  })

  it.each([
    ['GET', 'Text/Event-Stream; charset=utf-8', 200, true],
    ['GET', 'text/event-stream-extra', 200, false],
    ['GET', 'text/event-stream', 403, false],
    ['POST', 'text/event-stream', 200, false],
  ] as const)('reports an opened subscription for %s %s %i: %s', async (method, mime, status, expected) => {
    const { ctx, routes, connection, dispose } = await mounted()
    const seen: IncomingMessage[] = []
    ctx.on('connection/event-stream', (request) => { seen.push(request) })
    connection.fetch.register({ path: '/api/events', methods: [method], requestBody: 'buffered',
      async fetch() { return new Response('data: ok\n\n', { status, headers: { 'content-type': mime } }) },
    })
    try {
      const request = fakeRequest({ host: 'localhost', cookie: await browserCookie(ctx, 'localhost'), accept: 'text/event-stream' }, '/api/events')
      request.method = method
      await routes[0]!.handler(request, fakeResponse().response)
      expect(seen).toEqual(expected ? [request] : [])
    } finally { await dispose() }
  })

  it('awaits delegated response transfer before releasing the admission listener', async () => {
    const { ctx, routes, connection, dispose } = await mounted()
    const entered = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()
    let completed = false
    connection.fetch.register({ path: '/api/held', methods: ['GET'], requestBody: 'buffered',
      async fetch() {
        return new Response(new ReadableStream({ async start(controller) {
          entered.resolve(undefined)
          await finish.promise
          controller.close()
        } }))
      },
    })
    const remove = ctx.on('connection/request', async (_request, _response, next) => {
      await next()
      completed = true
    })
    const response = fakeResponse()
    const pending = routes[0]!.handler(fakeRequest({ host: 'localhost', cookie: await browserCookie(ctx, 'localhost') }, '/api/held'), response.response)
    try {
      await entered.promise
      expect(completed).toBe(false)
      finish.resolve(undefined)
      await pending
      expect(completed).toBe(true)
    } finally { finish.resolve(undefined); await pending; remove(); await dispose() }
  })

  it('provides the carrier-neutral service without a Web server', async () => {
    const ctx = new Context()
    provideBrowserCredentials(ctx)
    const fiber = await mountConnection(ctx)
    try {
      await fiber.await()
      const connection = ctx.get('connection') as HostConnectionHandle
      const auth = await BrowserAuth.create(ctx[Context.root], ctx.credentials, 30)
      const exchange = fakeResponse()
      await auth.authorizeIndex(fakeRequest({ host: 'localhost' }, auth.authenticatedUrl('http://localhost/')), exchange.response)
      const cookie = exchange.state.headers?.['set-cookie']?.split(';', 1)[0]
      if (cookie === undefined) throw new Error('default cookie missing')
      const admitted = connection.admit(fakeRequest({ host: 'localhost', cookie }))
      if ('rejection' in admitted) throw new Error('carrier-neutral authentication failed')
      expect(admitted.peer.principal).toEqual({ kind: 'owner' })
      expect(admitted.peer).not.toBe(connection.browserPeer)
    } finally {
      await fiber.dispose()
    }
  })

  it('accepts the bind address of a web carrier attached after Connection', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    const upgrades: WebUpgradeRoute[] = []
    provideBrowserCredentials(ctx)
    const fiber = await mountConnection(ctx, { trustedHosts: ['harness.example'] })
    try {
      await fiber.await()
      const connection = ctx.get('connection') as HostConnectionHandle
      const web = ctx.plugin((webCtx) => {
        webCtx.provide('webServer', fakeHttpServer(ctx, routes, upgrades, '10.1.2.3') as WebServer)
      })
      try {
        await web.await()
        await expect.poll(() => routes.find(route => route.path === API_PATH)).toBeDefined()
        const bound = await browserCookie(ctx, '10.1.2.3:3080')
        expect(connection.admit(fakeRequest({ host: '10.1.2.3:3080', cookie: bound }))).toHaveProperty('peer')
      } finally {
        await web.dispose()
      }
    } finally {
      await fiber.dispose()
    }
  })

  it('uses the TLS default port for markerless exact-authority grants', async () => {
    const { connection, dispose } = await mounted({ trustedHosts: ['tls.example:443', 'plain.example:80'] }, 'https:')
    try {
      expect(connection.admit(fakeRequest({ host: 'tls.example' }))).toEqual({ rejection: 401 })
      expect(connection.admit(fakeRequest({ host: 'plain.example' }))).toEqual({ rejection: 403 })
      expect(connection.admit(fakeRequest({ host: 'tls.example:444' }))).toEqual({ rejection: 403 })
    } finally {
      await dispose()
    }
  })

  it('marks the minted browser cookie Secure from the mounted listener protocol', async () => {
    for (const [protocol, secure] of [['http:', false], ['https:', true]] as const) {
      const { ctx, connection, dispose } = await mounted(undefined, protocol)
      try {
        const url = await loginUrl(ctx, 'http://127.0.0.1:3080')
        const exchanged = fakeResponse()
        await ctx.waterfall('webserver/request',
          fakeRequest({ host: '127.0.0.1:3080', 'x-forwarded-proto': secure ? 'http' : 'https' }, `${url.pathname}${url.search}`),
          exchanged.response, async () => {},
        )
        const setCookie = exchanged.state.headers?.['set-cookie']
        expect(setCookie?.endsWith('; Secure'), protocol).toBe(secure)
        if (setCookie === undefined) throw new Error('browser token exchange did not set a cookie')
        expect(connection.admit(fakeRequest({
          host: '127.0.0.1:3080',
          cookie: setCookie.split(';', 1)[0]!,
        }))).toHaveProperty('peer')
      } finally {
        await dispose()
      }
    }
  })

  it('declares browser recovery timing as a synced field and injects nothing into served pages', async () => {
    expect(Config({ recovery: { generationReadyTimeoutMs: 25_000 } }).recovery?.get()).toEqual({
      backoffBaseMs: 500, backoffFactor: 2, backoffMaxMs: 10_000,
      generationReadyWarnMs: 3_000, generationReadyTimeoutMs: 25_000, followBrowserNetwork: true,
    })
    const { ctx, dispose } = await mounted(Config({ recovery: { generationReadyTimeoutMs: 25_000 } }))
    try {
      const rows: IndexInjection[] = []
      ctx.emit('webserver/index-inject', rows, PAGE_PEER)
      expect(rows).toEqual([])
    } finally {
      await dispose()
    }
  })

  it.each([
    { recovery: { backoffBaseMs: 0 }, error: /backoffBaseMs/ },
    { recovery: { backoffFactor: NaN }, error: /backoffFactor.*finite/ },
  ])('rejects invalid recovery timing before acquiring Host resources: $recovery', ({ recovery, error }) => {
    const ctx = new Context()
    expect(() => { apply(ctx, Config({ recovery })) }).toThrow(error)
    expect(ctx.get('connection')).toBeUndefined()
  })

  it('reports allowsRemoteAuthorities from validated trustedHosts only', async () => {
    const cases: { trustedHosts: string[]; expected: boolean }[] = [
      { trustedHosts: ['127.0.0.1', 'localhost', '[::1]'], expected: false },
      { trustedHosts: ['harness.example'], expected: true },
      { trustedHosts: ['127.0.0.1', 'harness.example'], expected: true },
    ]
    for (const { trustedHosts, expected } of cases) {
      const deployment = await mounted({ trustedHosts })
      try {
        expect(deployment.connection.allowsRemoteAuthorities, trustedHosts.join(',')).toBe(expected)
      } finally {
        await deployment.dispose()
      }
    }
  })

  it('reserves enough default carrier capacity for the 200 MiB image batch', () => {
    expect(DEFAULT_MAX_REQUEST_BODY_BYTES).toBe(300 * 1024 * 1024)
    expect(DEFAULT_MAX_REQUEST_BODY_BYTES).toBeGreaterThan(Math.ceil(200 * 1024 * 1024 * 4 / 3) + 1024 * 1024)
  })

  it('fails loud when the carrier cap cannot hold the configured image batch', () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    ctx.provide('webServer', fakeHttpServer(ctx, routes, []) as WebServer)
    ctx.provide('attachments', {
      imageLimits: { maxMessageImageBytes: 20 * 1024 * 1024 },
    } as AttachmentStore)
    expect(() => { apply(ctx, { maxRequestBodyBytes: 1024 }) })
      .toThrow(/must be at least .* aggregate image limit/)
    expect(routes).toHaveLength(0)
  })

  it('fails the load on a trustedHosts entry that is not a bare authority', async () => {
    const routes: WebRoute[] = []
    const upgrades: WebUpgradeRoute[] = []
    const ctx = new Context()
    provideBrowserCredentials(ctx)
    ctx.provide('webServer', fakeHttpServer(ctx, routes, upgrades) as WebServer)
    await expect(mountConnection(ctx, { trustedHosts: ['harness.internal/path'] })).rejects.toThrow(/not a bare host\[:port\] authority/)
    expect(routes).toHaveLength(0)
    expect(upgrades).toHaveLength(0)
  })

  it('registers the API and connect HTTP routes and removes them with the fiber', async () => {
    const { routes, upgrades, dispose } = await mounted()
    expect(routes).toHaveLength(2)
    expect(routes[0]).toMatchObject({ kind: 'prefix', path: API_PATH })
    expect(upgrades).toHaveLength(0)
    await dispose()
    expect(routes).toHaveLength(0)
    expect(upgrades).toHaveLength(0)
  })

  it('refuses an untrusted Host on any /api path before the bridge runs', async () => {
    const { routes, dispose } = await mounted()
    const { response, state } = fakeResponse()
    await routes[0]!.handler(fakeRequest({
      host: 'harness.example', origin: 'http://harness.example', 'sec-fetch-site': 'same-origin',
    }), response)
    expect(state.status).toBe(403)
    expect(state.body).toBe('forbidden')
    await dispose()
  })

  it('requires the same browser session for every method on every trusted authority', async () => {
    const { ctx, routes, dispose } = await mounted({ trustedHosts: ['harness.example'] })
    const methods = [
      'desktopFiles/open',
      'llm/discoverModels', 'skills/list', 'agentPresets/list',
    ]
    for (const method of methods) {
      const denied = fakeResponse()
      await routes[0]!.handler(fakeRequest({ host: 'harness.example' }, `${API_PATH}/${method}`), denied.response)
      expect([method, denied.state.status, denied.state.body]).toEqual([method, 401, 'unauthorized'])
    }

    const cookie = await browserCookie(ctx, 'harness.example')
    for (const method of methods) {
      const allowed = fakeResponse()
      await routes[0]!.handler(
        fakeRequest({ host: 'harness.example', cookie }, `${API_PATH}/${method}`),
        allowed.response,
      )
      expect([method, allowed.state.status]).toEqual([method, 404])
    }

    const forged = fakeResponse()
    await routes[0]!.handler(fakeRequest({ host: 'localhost:3080' }), forged.response)
    expect(forged.state).toMatchObject({ status: 401, body: 'unauthorized' })
    await dispose()
  })

  it('passes loopback and declared-authority requests through to the bridge', async () => {
    const { ctx, routes, dispose } = await mounted({ trustedHosts: ['harness.example:3080', '192.168.1.5'] })
    // Loopback, no browser markers (curl shape): the fence passes; the carrier
    // answers 404 for a GET unary path — proof the bridge ran.
    const loopback = fakeResponse()
    await routes[0]!.handler(fakeRequest({
      host: '127.0.0.1:3080',
      cookie: await browserCookie(ctx, '127.0.0.1:3080'),
    }), loopback.response)
    expect(loopback.state.status).toBe(404)
    const lan = fakeResponse()
    await routes[0]!.handler(fakeRequest({
      host: '192.168.1.5:3080',
      cookie: await browserCookie(ctx, '192.168.1.5:3080'),
    }), lan.response)
    expect(lan.state.status).toBe(404)
    // Declared public authority, same-origin browser shape.
    const declared = fakeResponse()
    await routes[0]!.handler(fakeRequest({
      host: 'harness.example:3080',
      origin: 'http://harness.example:3080',
      'sec-fetch-site': 'same-origin',
      cookie: await browserCookie(ctx, 'harness.example:3080'),
    }), declared.response)
    expect(declared.state.status).toBe(404)
    await dispose()
  })

  it('shares its configured trust and authentication policy with sibling routes', async () => {
    const { ctx, connection, dispose } = await mounted({ trustedHosts: ['harness.example'] })
    const loopback = fakeRequest({ host: '127.0.0.1:3080' })
    const declared = fakeRequest({ host: 'harness.example' })

    expect(connection.admit(loopback)).toEqual({ rejection: 401 })
    expect(connection.admit(declared)).toEqual({ rejection: 401 })
    expect(connection.admit(fakeRequest({
      host: 'harness.example',
      cookie: await browserCookie(ctx, 'harness.example'),
    }))).toHaveProperty('peer')
    await dispose()
  })

  it('provides a disposable dedicated RPC channel', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    provideBrowserCredentials(ctx)
    ctx.provide('webServer', fakeHttpServer(ctx, routes, []) as WebServer)
    const fiber = await mountConnection(ctx)
    await fiber.await()
    expect(routes).toHaveLength(2)
    expect(routes[0]).toMatchObject({ kind: 'prefix', path: API_PATH })

    const connection = ctx.get('connection') as HostConnectionHandle
    const calls: unknown[] = []
    const remove = connection.rpc.handle('/rpc', async (endpoint, payload) => {
      calls.push({ endpoint, payload })
      return { ok: true, value: { accepted: true } }
    })
    const route = routes.find(candidate => candidate.path === '/rpc')
    expect(route).toBeDefined()

    const request: ClientRequest = {
      type: 'client-request',
      rpcId: brandString<RpcId>('rpc-dedicated'),
      method: 'goals/create',
      payload: { args: { agentId: 'agent-1' } },
    }
    const result = fakeResponse()
    await route!.handler(fakePost({
      host: '127.0.0.1:3080',
      cookie: await browserCookie(ctx, '127.0.0.1:3080'),
    }, '/rpc/goals/create', request), result.response)
    expect(result.state.status).toBe(200)
    expect(JSON.parse(String(result.state.body))).toEqual({
      type: 'server-response',
      rpcId: 'rpc-dedicated',
      result: { ok: true, value: { accepted: true } },
    })
    expect(calls).toEqual([{
      endpoint: 'goals/create',
      payload: { args: { agentId: 'agent-1' } },
    }])

    expect(() => connection.rpc.handle('/rpc', async () => ({ ok: true, value: null })))
      .toThrow(/duplicate route/)
    await remove()
    expect(routes.map(candidate => candidate.path)).toEqual([API_PATH, '/connect'])
    await fiber.dispose()
    expect(routes).toHaveLength(0)
  })

  it('dispatches claimed /api endpoints and withdraws the claim', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    provideBrowserCredentials(ctx)
    ctx.provide('webServer', fakeHttpServer(ctx, routes, []) as WebServer)
    const fiber = await mountConnection(ctx, { trustedHosts: ['harness.example'] })
    await fiber.await()
    const connection = ctx.get('connection') as HostConnectionHandle
    const calls: unknown[] = []
    const remove = connection.rpc.intercept(
      '/api',
      endpoint => endpoint === 'goals/create',
      async (endpoint, payload) => {
        calls.push({ endpoint, payload })
        return { ok: true, value: { accepted: true } }
      },
    )
    expect(() => connection.rpc.intercept(
      '/api',
      () => true,
      async () => ({ ok: true, value: null }),
    )).toThrow('already has an interceptor')
    expect(() => connection.rpc.intercept(
      '/rpc' as '/api',
      () => true,
      async () => ({ ok: true, value: null }),
    )).toThrow('invalid shared RPC channel')
    const route = routes.find(candidate => candidate.path === API_PATH)!
    const request: ClientRequest = {
      type: 'client-request',
      rpcId: brandString<RpcId>('rpc-shared'),
      method: 'goals/create',
      payload: { args: { agentId: 'agent-1' } },
    }

    const claimed = fakeResponse()
    const loopbackCookie = await browserCookie(ctx, '127.0.0.1:3080')
    await route.handler(fakePost({
      host: '127.0.0.1:3080', cookie: loopbackCookie,
    }, '/api/goals/create', request), claimed.response)
    expect(JSON.parse(String(claimed.state.body))).toEqual({
      type: 'server-response',
      rpcId: 'rpc-shared',
      result: { ok: true, value: { accepted: true } },
    })
    expect(calls).toEqual([{
      endpoint: 'goals/create',
      payload: { args: { agentId: 'agent-1' } },
    }])

    const denied = fakeResponse()
    await route.handler(fakePost({ host: 'other.example' }, '/api/goals/create', request), denied.response)
    expect(denied.state).toMatchObject({ status: 403, body: 'forbidden' })
    expect(calls).toHaveLength(1)

    const unclaimed = fakeResponse()
    await route.handler(fakeRequest({
      host: '127.0.0.1:3080', cookie: loopbackCookie,
    }, '/api/session.list'), unclaimed.response)
    expect(unclaimed.state.status).toBe(404)

    await remove()
    const withdrawn = fakeResponse()
    await route.handler(fakePost({
      host: '127.0.0.1:3080', cookie: loopbackCookie,
    }, '/api/goals/create', request), withdrawn.response)
    expect(withdrawn.state.status).toBe(404)
    expect(calls).toHaveLength(1)

    const removeAuthenticated = connection.rpc.intercept(
      '/api',
      endpoint => endpoint === 'goals/create',
      async () => ({ ok: true, value: null }),
    )
    const declared = fakeResponse()
    await route.handler(fakePost({
      host: 'harness.example',
      cookie: await browserCookie(ctx, 'harness.example'),
    }, '/api/goals/create', request), declared.response)
    expect(declared.state.status).toBe(200)
    await removeAuthenticated()
    await fiber.dispose()
  })

  it('admits every trusted, authenticated request as the owner browser Peer and hands each call that Peer', async () => {
    const { ctx, connection, routes, dispose } = await mounted({ trustedHosts: ['harness.example'] })
    const peers: PeerScope[] = []
    const remove = connection.rpc.intercept(
      '/api',
      () => true,
      async (_endpoint, _payload, _signal, peer) => {
        peers.push(peer)
        return { ok: true, value: null }
      },
    )
    expect(connection.admit(fakeRequest({ host: 'other.example' }))).toEqual({ rejection: 403 })
    expect(connection.admit(fakeRequest({ host: '127.0.0.1:3080' }))).toEqual({ rejection: 401 })
    const cookie = await browserCookie(ctx, '127.0.0.1:3080')
    const admission = connection.admit(fakeRequest({ host: '127.0.0.1:3080', cookie }))
    if ('rejection' in admission) throw new Error('valid token Cookie rejected')
    const tokenPeer = admission.peer
    expect(tokenPeer).not.toBe(connection.browserPeer)

    const route = routes.find(candidate => candidate.path === API_PATH)!
    const request: ClientRequest = {
      type: 'client-request',
      rpcId: brandString<RpcId>('rpc-peer'),
      method: 'goals/create',
      payload: { args: {} },
    }
    const answered = fakeResponse()
    await route.handler(fakePost({ host: '127.0.0.1:3080', cookie }, '/api/goals/create', request), answered.response)
    expect(JSON.parse(String(answered.state.body))).toMatchObject({ result: { ok: true, value: null } })
    // A shell-owned carrier dispatches the shared handler without the bridge and speaks for the browser Peer too.
    const direct = await connection.createSharedFetchHandler('/api').fetch(new Request('http://127.0.0.1:3080/api/goals/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }), connection.browserPeer)
    expect(direct.status).toBe(200)
    expect(peers).toEqual([tokenPeer, connection.browserPeer])
    expect(connection.browserPeer.principal).toEqual({ kind: 'owner' })

    // Racing disposals share one completion, and the scope goes with the Connection.
    await Promise.all([connection.browserPeer.dispose(), connection.browserPeer.dispose()])
    await remove()
    await dispose()
  })

  it('applies the configured trust fence and JSON envelope checks to generic channels', async () => {
    const ctx = new Context()
    const routes: WebRoute[] = []
    provideBrowserCredentials(ctx)
    ctx.provide('webServer', fakeHttpServer(ctx, routes, []) as WebServer)
    const fiber = await mountConnection(ctx, { trustedHosts: ['harness.example'] })
    await fiber.await()
    const connection = ctx.get('connection') as HostConnectionHandle
    const remove = connection.rpc.handle('/rpc', async (endpoint) => {
      if (endpoint === 'fail') throw new Error('handler broke')
      return { ok: true, value: null }
    })
    const route = routes.find(candidate => candidate.path === '/rpc')!
    const harnessHeaders = {
      host: 'harness.example',
      cookie: await browserCookie(ctx, 'harness.example'),
    }

    const denied = fakeResponse()
    await route.handler(fakePost({ host: 'other.example' }, '/rpc/goals/create', {}), denied.response)
    expect(denied.state).toMatchObject({ status: 403, body: 'forbidden' })

    const unauthenticated = fakeResponse()
    await route.handler(fakePost({ host: 'harness.example' }, '/rpc/goals/create', {}), unauthenticated.response)
    expect(unauthenticated.state).toMatchObject({ status: 401, body: 'unauthorized' })

    const methodMismatch = fakeResponse()
    await route.handler(fakePost(harnessHeaders, '/rpc/goals/create', {
      type: 'client-request', rpcId: 'rpc-bad', method: 'other', payload: {},
    }), methodMismatch.response)
    expect(JSON.parse(String(methodMismatch.state.body))).toMatchObject({
      rpcId: 'rpc-bad',
      result: { ok: false, error: { code: 'gateway/bad-request' } },
    })

    for (const [request, status] of [
      [fakeRequest(harnessHeaders, '/rpc/goals/create'), 404],
      [fakePost(harnessHeaders, '/outside/goals/create', {}), 404],
      [fakePost(harnessHeaders, '/rpc/goals//create', {}), 404],
      [fakeRawPost(harnessHeaders, '/rpc/goals/create', '{}'), 415],
      [fakeRawPost({ ...harnessHeaders, 'content-type': 'text/plain' }, '/rpc/goals/create', '{}'), 415],
      [fakeRawPost({ ...harnessHeaders, 'content-type': 'application/json; charset=utf-8' }, '/rpc/goals/create', '{'), 400],
    ] as const) {
      const response = fakeResponse()
      await route.handler(request, response.response)
      expect(response.state.status).toBe(status)
    }

    for (const [body, rpcId] of [
      [{ rpcId: 'retained-id' }, 'retained-id'],
      [{ rpcId: 42 }, 'invalid-request'],
      [null, 'invalid-request'],
    ] as const) {
      const response = fakeResponse()
      await route.handler(fakePost(harnessHeaders, '/rpc/goals/create', body), response.response)
      expect(JSON.parse(String(response.state.body))).toMatchObject({
        rpcId,
        result: { ok: false, error: { code: 'gateway/bad-request' } },
      })
    }

    const failed = fakeResponse()
    await route.handler(fakePost(harnessHeaders, '/rpc/fail', {
      type: 'client-request', rpcId: 'rpc-fail', method: 'fail', payload: {},
    }), failed.response)
    expect(failed.state).toMatchObject({ status: 500, body: 'handler failure: Error: handler broke' })

    expect(() => connection.rpc.handle('/api', async () => ({ ok: true, value: null })))
      .toThrow('invalid or reserved RPC channel')
    expect(() => connection.rpc.handle('api3', async () => ({ ok: true, value: null })))
      .toThrow('invalid or reserved RPC channel')
    await remove()
    await fiber.dispose()
  })
})

describe('operator-scoped connect', () => {
  async function connect(
    host: Awaited<ReturnType<typeof mounted>>,
    query = '',
    headers: Record<string, string> = {},
  ): Promise<{ cookie: string; state: ReturnType<typeof fakeResponse>['state'] }> {
    const token = (await loginUrl(host.ctx, 'http://localhost')).search
    const response = fakeResponse()
    await host.routes.find(route => route.path === '/connect')!.handler(
      fakeRequest({ host: 'localhost', ...headers }, `/connect${token}${query}`), response.response,
    )
    return { cookie: response.state.headers?.['set-cookie']?.split(';', 1)[0] ?? '', state: response.state }
  }

  function admitted(connection: HostConnectionHandle, cookie: string): PeerScope {
    const admission = connection.admit(fakeRequest({ host: 'localhost', cookie }))
    if ('rejection' in admission) throw new Error(`operator refused: ${admission.rejection}`)
    return admission.peer
  }

  it('defaults API callers to none regardless of Accept and honors explicit declarations', async () => {
    const host = await mounted()
    try {
      for (const [query, headers, interactions, status, location] of [
        ['', {}, 'none', 302, './api/remote.mux'],
        ['&interactions=none', {}, 'none', 302, './api/remote.mux'],
        ['&interactions=answer', {}, 'answer', 302, './api/remote.mux'],
        ['', { accept: 'text/html,application/xhtml+xml' }, 'none', 302, './api/remote.mux'],
        ['&interactions=answer', { accept: 'text/html' }, 'answer', 302, './api/remote.mux'],
      ] as const) {
        const result = await connect(host, query, headers)
        expect(result.state).toMatchObject({ status, headers: { location, 'cache-control': 'no-store' } })
        expect(admitted(host.connection, result.cookie).interactions).toBe(interactions)
      }
      const rootCookie = await browserCookie(host.ctx, 'localhost')
      expect(admitted(host.connection, rootCookie).interactions).toBe('answer')
    } finally { await host.dispose() }
  })

  it('reuses the Peer for one browser login and gives each new browser login and API connection its own Peer', async () => {
    const host = await mounted()
    try {
      const cookie = await browserCookie(host.ctx, 'localhost')
      const browserPeer = admitted(host.connection, cookie)
      expect(browserPeer).not.toBe(host.connection.browserPeer)
      const otherCookie = await browserCookie(host.ctx, 'localhost')
      expect(admitted(host.connection, otherCookie)).not.toBe(browserPeer)
      expect(admitted(host.connection, cookie)).toBe(browserPeer)
      const api = await connect(host, '', { cookie })
      expect(admitted(host.connection, api.cookie)).not.toBe(browserPeer)
      const second = await connect(host, '', { cookie: api.cookie })
      expect(admitted(host.connection, second.cookie)).not.toBe(admitted(host.connection, api.cookie))
      expect(host.ctx.connection.authentication.authenticate({ headers: { host: 'localhost', cookie: api.cookie } }))
        .toEqual({ peer: admitted(host.connection, api.cookie) })
    } finally { await host.dispose() }
  })

  it('refuses invalid declarations, authentication, and untrusted connect requests without a cookie', async () => {
    const host = await mounted()
    try {
      for (const query of ['&interactions=observe', '&interactions=', '&interactions=none&interactions=answer']) {
        const result = await connect(host, query)
        expect(result.state.status).toBe(400)
        expect(result.cookie).toBe('')
      }
      for (const headers of [{ host: 'untrusted.example' }, { origin: 'http://untrusted.example' }]) {
        expect((await connect(host, '', headers)).state.status).toBe(403)
      }
      const route = host.routes.find(route => route.path === '/connect')!
      for (const request of [
        fakeRequest({ host: 'localhost' }, '/connect?token=invalid'),
        fakePost({ host: 'localhost' }, '/connect', {}),
      ]) {
        const response = fakeResponse()
        await route.handler(request, response.response)
        expect(response.state.status).toBe(401)
        expect(response.state.headers?.['set-cookie']).toBeUndefined()
      }
    } finally { await host.dispose() }
  })

  it('does not create an API credential for a cancelled connect request', async () => {
    const host = await mounted()
    try {
      const cancellation = new AbortController()
      cancellation.abort()
      const request = fakeRequest({ host: 'localhost' }, (await loginUrl(host.ctx, 'http://localhost/connect')).href)
      Object.assign(request, { signal: cancellation.signal })
      const response = fakeResponse()
      await host.routes.find(route => route.path === '/connect')!.handler(request, response.response)
      expect(response.state).toEqual({})
      expect(response.response.writableEnded).toBe(false)
    } finally { await host.dispose() }
  })

  it('refuses a captured connect request after the owning fiber is disposed', async () => {
    const host = await mounted()
    try {
      const route = host.routes.find(candidate => candidate.path === '/connect')!
      const request = fakeRequest({ host: 'localhost' }, (await loginUrl(host.ctx, 'http://localhost/connect')).href)
      await host.dispose()
      const response = fakeResponse()

      await route.handler(request, response.response)

      expect(response.state).toEqual({ status: 401, body: 'unauthorized' })
      expect(response.response.writableEnded).toBe(true)
    } finally { await host.dispose() }
  })

  it('dispatches HTTP before a socket and lets an admitted call finish after socket release', async () => {
    const host = await mounted()
    const finish = Promise.withResolvers<undefined>()
    const started = Promise.withResolvers<AbortSignal>()
    try {
      const first = await connect(host)
      const second = await connect(host)
      const peer = admitted(host.connection, first.cookie)
      expect(admitted(host.connection, second.cookie).id).not.toBe(peer.id)
      host.connection.rpc.intercept('/api', () => true, async (_endpoint, _payload, signal, caller) => {
        expect(caller).toBe(peer)
        if (_endpoint === 'fixture/held') {
          started.resolve(signal)
          await finish.promise
        }
        return { ok: true, value: { id: caller.id } }
      })
      const api = host.routes.find(route => route.path === '/api')!
      const post = (method: string): IncomingMessage => fakePost({ host: 'localhost', cookie: first.cookie }, `/api/${method}`, {
        type: 'client-request', rpcId: 'connect-test', method, payload: {},
      })
      const beforeSocket = fakeResponse()
      await api.handler(post('fixture/now'), beforeSocket.response)
      expect(JSON.parse(String(beforeSocket.state.body))).toMatchObject({ result: { ok: true, value: { id: peer.id } } })

      const pendingResponse = fakeResponse()
      const pending = api.handler(post('fixture/held'), pendingResponse.response)
      const signal = await started.promise
      const socket = new PassThrough()
      const closed = once(socket, 'close')
      const accepted = vi.fn(async () => {})
      await host.ctx.waterfall('webserver/upgrade', fakeRequest({ host: 'localhost', cookie: first.cookie }, '/api/remote.mux'),
        socket, Buffer.alloc(0), peer, accepted)
      expect(accepted).toHaveBeenCalledOnce()
      const duplicate = new PassThrough()
      const refused = vi.fn(async () => {})
      await host.ctx.waterfall('webserver/upgrade', fakeRequest({ host: 'localhost', cookie: first.cookie }, '/api/remote.mux'),
        duplicate, Buffer.alloc(0), peer, refused)
      expect(refused).not.toHaveBeenCalled()
      expect(Buffer.concat(await duplicate.toArray()).toString()).toContain('409 Conflict')
      duplicate.destroy()
      expect(admitted(host.connection, first.cookie)).toBe(peer)
      const cleanup = vi.fn()
      peer.ctx.effect(() => cleanup)
      socket.emit('error', new Error('connection closed'))
      expect(host.connection.admit(fakeRequest({ host: 'localhost', cookie: first.cookie }))).toEqual({ rejection: 401 })
      await closed.catch(() => undefined)
      await peer.dispose()
      expect(cleanup).toHaveBeenCalledOnce()
      expect(signal.aborted).toBe(false)
      finish.resolve(undefined)
      await pending
      expect(pendingResponse.state.status).toBe(200)
      const afterSocket = fakeResponse()
      await api.handler(post('fixture/now'), afterSocket.response)
      expect(afterSocket.state.status).toBe(401)
      expect(host.connection.admit(fakeRequest({ host: 'localhost', cookie: first.cookie })))
        .toEqual({ rejection: 401 })
    } finally { finish.resolve(undefined); await host.dispose() }
  })

  it('retains unused operators for arbitrary elapsed time but rejects expired cookies', async () => {
    const host = await mounted({ cookieMaxAgeDays: 36_500 })
    vi.useFakeTimers()
    try {
      const { cookie } = await connect(host)
      const peer = admitted(host.connection, cookie)
      await vi.advanceTimersByTimeAsync(10 * 365 * 86_400_000)
      expect(admitted(host.connection, cookie)).toBe(peer)
      const disposed = vi.fn()
      peer.ctx.effect(() => disposed)
      await vi.advanceTimersByTimeAsync(100 * 365 * 86_400_000)
      expect(host.connection.admit(fakeRequest({ host: 'localhost', cookie }))).toEqual({ rejection: 401 })
      expect(disposed).not.toHaveBeenCalled()
      await host.dispose()
      expect(disposed).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers(); await host.dispose() }
  })

  it('preserves browser tabs and restart recovery without resurrecting API operators', async () => {
    const host = await mounted()
    const browser = { cookie: await browserCookie(host.ctx, 'localhost') }
    const api = await connect(host)
    const browserPeer = admitted(host.connection, browser.cookie)
    try {
      const request = fakeRequest({ host: 'localhost', cookie: browser.cookie }, '/api/remote.mux')
      const one = new PassThrough()
      const two = new PassThrough()
      const proceed = vi.fn(async () => {})
      await host.ctx.waterfall('webserver/upgrade', request, one, Buffer.alloc(0), browserPeer, proceed)
      await host.ctx.waterfall('webserver/upgrade', request, two, Buffer.alloc(0), browserPeer, proceed)
      expect(proceed).toHaveBeenCalledTimes(2)
      one.destroy()
      two.destroy()
      expect(admitted(host.connection, browser.cookie)).toBe(browserPeer)
      expect(host.ctx.connection.authentication.authenticate({ headers: { host: 'localhost', cookie: browser.cookie } }))
        .toEqual({ peer: browserPeer })
      const cleanup = vi.fn()
      browserPeer.ctx.effect(() => cleanup)
      await host.dispose()
      expect(cleanup).toHaveBeenCalledOnce()
      expect(host.connection.admit(request)).toEqual({ rejection: 401 })
      const restarted = await mounted(undefined, 'http:', host.ctx.credentials)
      try {
        expect(admitted(restarted.connection, browser.cookie)).not.toBe(restarted.connection.browserPeer)
        expect(admitted(restarted.connection, browser.cookie)).not.toBe(browserPeer)
        expect(restarted.connection.admit(fakeRequest({ host: 'localhost', cookie: api.cookie }))).toEqual({ rejection: 401 })
      } finally { await restarted.dispose() }
    } finally { await host.dispose() }
  })
})

describe('connection node half over a real HTTP server', () => {
  /** Serve the registered prefix route from a real server and return its port. */
  async function serve(routes: WebRoute[]): Promise<{ port: number; close: () => Promise<void> }> {
    const server = createServer((request, response) => {
      void routes[0]!.handler(request, response)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as AddressInfo
    return {
      port: address.port,
      close: () => new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined || error === null) resolve()
          else reject(error)
        })
      }),
    }
  }

  /** One real request; `host` spoofs the authority the way a LAN client's browser would send it. */
  function call(port: number, method: string, host: string, cookie?: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: `${API_PATH}/${method}`,
          method: 'GET',
          headers: { host, ...cookie === undefined ? {} : { cookie } },
        },
        (response) => {
          response.resume()
          response.on('end', () => { resolve(response.statusCode ?? 0) })
        },
      )
      request.on('error', reject)
      request.end()
    })
  }

  it('requires authentication uniformly over a real HTTP request', async () => {
    // A real IncomingMessage pins the exploit boundary: a client-controlled
    // Host naming loopback passes the rebinding fence but never authenticates.
    const { ctx, routes, dispose } = await mounted({ trustedHosts: ['harness.example'] })
    const { port, close } = await serve(routes)
    try {
      const methods = [
        'settings/openSettingsDocument',
        'desktopFiles/open',
        'llm/discoverModels', 'skills/list',
        'agentPresets/list',
        'llm/listProviders', 'models/catalog',
      ]
      for (const method of methods) {
        expect([method, await call(port, method, 'localhost')]).toEqual([method, 401])
        expect([method, await call(port, method, 'harness.example')]).toEqual([method, 401])
      }
      expect(await call(port, 'settings/openSettingsDocument', 'other.example')).toBe(403)

      const declaredCookie = await browserCookie(ctx, 'harness.example')
      for (const method of methods) {
        expect([method, await call(port, method, 'harness.example', declaredCookie)]).toEqual([method, 404])
      }
      const loopbackAuthority = `127.0.0.1:${String(port)}`
      expect(await call(
        port,
        'settings/openSettingsDocument',
        loopbackAuthority,
        await browserCookie(ctx, loopbackAuthority),
      )).toBe(404)
    } finally {
      await close()
      await dispose()
    }
  })
})
