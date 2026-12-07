/** Host DevTools frontend and CDP upgrade routes registered by the Inspector plugin. */

import { randomBytes } from 'node:crypto'
import { createServer as createHttpServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect, createConnection, createServer, type AddressInfo, type Socket } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import type { Message } from '@deepseek-ai/cordis'
import type { WebRoute, WebServer, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, Config, inject, name } from '../src/index.ts'
import { startInspector, type InspectorHandle } from '../src/host/bridge/controller.ts'
import { dispatchHttp, dispatchUpgrade } from './fixtures/web-carrier.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    inspectorAuthorizationTest: { readonly kind: 'inspector-authorization-test' }
  }
}

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:net')>()
  return { ...actual, connect: vi.fn(actual.connect) }
})

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>()
  return { ...actual, request: vi.fn(actual.request) }
})

type AssetMiddleware = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void

const assets = vi.hoisted(() => ({
  options: undefined as { setHeaders?: (res: ServerResponse) => void } | undefined,
  middleware: vi.fn<AssetMiddleware>(),
}))

vi.mock('serve-static', () => ({
  default: (_root: string, options: { setHeaders?: (res: ServerResponse) => void }) => {
    assets.options = options
    return assets.middleware
  },
}))

vi.mock('../src/host/bridge/controller.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host/bridge/controller.ts')>()
  return { ...actual, startInspector: vi.fn(actual.startInspector) }
})

interface RecordedResponse {
  status?: number
  headers: Record<string, string>
  ended: boolean
  destroyed: boolean
}

describe('experimental Inspector Host DevTools routes', () => {
  let context: Context | undefined

  afterEach(async () => {
    await context?.fiber.dispose()
    context = undefined
    assets.middleware.mockReset()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  async function mount(options: { authenticated?: () => boolean; principal?: Connection.Principal; before?: (ctx: Context) => void } = {}) {
    context = new Context()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const routes: WebRoute[] = []
    const upgrades: WebUpgradeRoute[] = []
    const webServer: Pick<WebServer, 'register' | 'registerUpgrade'> = {
      register: (route: WebRoute) => { routes.push(route); return () => {} },
      registerUpgrade: (route) => { upgrades.push(route); return () => {} },
    }
    context.provide('webServer', webServer as WebServer)
    await context.plugin(Connection).await()
    const connection = context.connection
    const peer = options.principal === undefined ? connection.browserPeer : connection.createPeer({ principal: options.principal })
    context.connection.authentication.register({
      authenticate: () => options.authenticated?.() !== false ? peer : undefined,
    })
    const messages: Message[] = []
    context.logger.exporter({ levels: { default: 3 }, export: (message) => { messages.push(message) } })
    options.before?.(context)
    // Stall profiling stays off: a running V8 CPU profiler discards the coverage counts of code compiled before it started.
    const fiber = context.plugin({ name, inject: [...inject], Config, apply }, { port: 0, captureFetch: false, profileStalls: false })
    return { fiber, routes, upgrades, messages }
  }

  it('answers frontend requests by authorization, method, redirect, and asset outcome', async () => {
    let authenticated = true
    const { fiber, routes, messages } = await mount({ authenticated: () => authenticated })
    await fiber.await()
    const route = routes.find(row => row.path === '/inspector/devtools')
    if (route === undefined) throw new Error('DevTools route was not registered')
    const handler = vi.spyOn(route, 'handler')
    const call = async (method: string | undefined, url: string | undefined, headersSent = false, origin = 'http://127.0.0.1') => {
      const recorded: RecordedResponse = { headers: {}, ended: false, destroyed: false }
      const res = {
        get headersSent() { return headersSent },
        setHeader(key: string, value: string) { recorded.headers[key.toLowerCase()] = value },
        writeHead(status: number, headers: Record<string, string> = {}) {
          recorded.status = status
          for (const [key, value] of Object.entries(headers)) recorded.headers[key.toLowerCase()] = value
          return this
        },
        end() { recorded.ended = true; return this },
        destroy() { recorded.destroyed = true; return this },
      }
      const req = { method, url, headers: { host: '127.0.0.1', origin } }
      await dispatchHttp(context!, route, req as IncomingMessage, res as ServerResponse)
      return { recorded, req }
    }

    expect((await call('POST', '/inspector/devtools/devtools_app.html')).recorded).toMatchObject({ status: 405, headers: { allow: 'GET, HEAD' }, ended: true })
    handler.mockClear()
    authenticated = false
    expect((await call('GET', '/inspector/devtools/devtools_app.html')).recorded.status).toBe(401)
    expect((await call('POST', '/inspector/devtools/devtools_app.html')).recorded.status).toBe(401)
    authenticated = true
    expect((await call('GET', '/inspector/devtools/devtools_app.html', false, 'http://untrusted.invalid')).recorded.status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
    expect(assets.middleware).not.toHaveBeenCalled()
    expect((await call('GET', '/inspector/devtools?panel=console')).recorded).toMatchObject({
      status: 302, headers: { location: 'devtools/devtools_app.html?panel=console' },
    })
    expect((await call('HEAD', '/inspector/devtools/')).recorded).toMatchObject({ status: 302, headers: { location: 'devtools_app.html' } })

    assets.middleware.mockImplementationOnce((_req, res) => {
      assets.options?.setHeaders?.(res)
      res.writeHead(200).end()
    })
    const served = await call('GET', '/inspector/devtools/devtools_app.html?ws=1')
    expect(served.req.url).toBe('/devtools_app.html?ws=1')
    expect(handler.mock.lastCall?.[2]).toBe(context!.connection.browserPeer)
    expect(served.recorded).toMatchObject({ status: 200, headers: { 'x-content-type-options': 'nosniff' } })

    assets.middleware.mockImplementationOnce((_req, _res, next) => { next() })
    const missing = await call('GET', undefined)
    expect(missing.req.url).toBe('')
    expect(missing.recorded).toMatchObject({ status: 404, ended: true })

    const failure = new Error('fixture asset read failed')
    assets.middleware.mockImplementation((_req, _res, next) => { next(failure) })
    expect((await call(undefined, '/inspector/devtools/main.js')).recorded).toMatchObject({ status: 405 })
    expect((await call('GET', '/inspector/devtools/main.js')).recorded).toMatchObject({ status: 500, ended: true, destroyed: false })
    const streaming = (await call('GET', '/inspector/devtools/main.js', true)).recorded
    expect(streaming.status).toBeUndefined()
    expect(streaming.destroyed).toBe(true)
    expect(messages.filter(message => message.args[0] === 'experimental-inspector: frontend asset request failed')
      .map((message): unknown => message.args[1])).toEqual([failure, failure])
  })

  it('refuses an authenticated non-owner before serving assets or connecting CDP upstream', async () => {
    const { fiber, routes, upgrades } = await mount({ principal: { kind: 'inspector-authorization-test' } })
    await fiber.await()
    const route = routes.find(row => row.path === '/inspector/devtools')
    const upgrade = upgrades.find(row => row.path === '/inspector/devtools/cdp')
    if (route === undefined || upgrade === undefined) throw new Error('DevTools routes were not registered')
    const writeHead = vi.fn().mockReturnThis()
    const end = vi.fn().mockReturnThis()
    const response: Pick<ServerResponse, 'writeHead' | 'end'> = { writeHead, end }
    const handler = vi.spyOn(route, 'handler')
    await dispatchHttp(context!, route, {
      method: 'GET', url: '/inspector/devtools/devtools_app.html', headers: { host: '127.0.0.1' },
    } as IncomingMessage, response as ServerResponse)
    expect(handler.mock.lastCall?.[2]?.principal.kind).toBe('inspector-authorization-test')
    expect(writeHead).toHaveBeenCalledWith(403, expect.objectContaining({ 'cache-control': 'no-store' }))
    expect(end).toHaveBeenCalled()
    expect(assets.middleware).not.toHaveBeenCalled()

    const captures = routes.find(row => row.path === '/inspector/stall-profiles')
    if (captures === undefined) throw new Error('capture route was not registered')
    writeHead.mockClear()
    await dispatchHttp(context!, captures, {
      method: 'GET', url: '/inspector/stall-profiles/1.cpuprofile', headers: { host: '127.0.0.1' },
    } as IncomingMessage, response as ServerResponse)
    expect(writeHead).toHaveBeenCalledWith(403, expect.objectContaining({ 'cache-control': 'no-store' }))

    const pair = await socketPair()
    const routeHandler = vi.spyOn(upgrade, 'handler')
    vi.mocked(connect).mockClear()
    try {
      await dispatchUpgrade(context!, upgrade, upgradeRequest('/inspector/devtools/cdp', {}), pair.server, Buffer.alloc(0))
      expect(routeHandler.mock.lastCall?.[3]?.principal.kind).toBe('inspector-authorization-test')
      expect(connect).not.toHaveBeenCalled()
      await pair.closed
      expect(pair.received().toString('latin1')).toContain('HTTP/1.1 403 Forbidden')
      expect(pair.received().toString('latin1').toLowerCase()).toContain('cache-control: no-store')
    } finally {
      pair.server.destroy()
      pair.client.destroy()
      await pair.closed
    }
  })

  it('proxies authenticated CDP upgrades with their WebSocket headers and early bytes to the Worker', async () => {
    const { fiber, upgrades } = await mount()
    await fiber.await()
    const upgrade = upgrades.find(row => row.path === '/inspector/devtools/cdp')
    if (upgrade === undefined) throw new Error('CDP upgrade route was not registered')

    const selected = await socketPair()
    const reply = readUpgrade(selected.client)
    await dispatchUpgrade(context!, upgrade, upgradeRequest('/inspector/devtools/cdp?clientSourceId=client-fixture', {
      'sec-websocket-protocol': ['dsh-fixture', 'dsh-other'],
      'sec-websocket-extensions': undefined,
      'user-agent': 'fixture',
    }), selected.server, clientTextFrame(JSON.stringify({ id: 1, method: 'DSHInspector.getSources' })))
    const answered = await reply
    expect(answered.status).toMatch(/^HTTP\/1\.1 101 /u)
    expect(answered.headers.toLowerCase()).toContain('sec-websocket-protocol: dsh-fixture')
    expect(answered.message.id).toBe(1)
    expect(answered.message.result).toHaveProperty('sources')

    const unselected = await socketPair()
    const later = readUpgrade(unselected.client)
    await dispatchUpgrade(context!, upgrade, upgradeRequest(undefined, {}), unselected.server, Buffer.alloc(0))
    await vi.waitFor(() => { expect(unselected.received().toString('latin1')).toMatch(/^HTTP\/1\.1 101 /u) })
    unselected.client.write(clientTextFrame(JSON.stringify({ id: 1, method: 'DSHInspector.getSources' })))
    expect((await later).message).toMatchObject({ id: 1 })

    const reset = await socketPair()
    await dispatchUpgrade(context!, upgrade, upgradeRequest(undefined, {}), reset.server, Buffer.alloc(0))
    reset.server.destroy(new Error('fixture browser reset'))
    await reset.closed

    // Disposal releases every still-proxied socket before the Worker closes.
    await fiber.dispose()
    await Promise.all([selected.closed, unselected.closed])
  })

  it('closes the browser socket when the Worker endpoint refuses the proxied connection', async () => {
    const refused = await closedPort()
    vi.mocked(startInspector).mockImplementationOnce(async (options) => {
      const actual = await vi.importActual<typeof import('../src/host/bridge/controller.ts')>('../src/host/bridge/controller.ts')
      const handle = await actual.startInspector(options)
      return redirectedHandle(handle, `ws://127.0.0.1:${String(refused)}/devtools/page/refused`)
    })
    const { fiber, upgrades } = await mount()
    await fiber.await()
    const upgrade = upgrades.find(row => row.path === '/inspector/devtools/cdp')
    if (upgrade === undefined) throw new Error('CDP upgrade route was not registered')
    const pair = await socketPair()
    await dispatchUpgrade(context!, upgrade, upgradeRequest(undefined, {}), pair.server, Buffer.alloc(0))
    await pair.closed
    expect(pair.received().length).toBe(0)
  })

  it('proxies capture requests to the Worker and contains upstream failures', async () => {
    const http = await vi.importActual<typeof import('node:http')>('node:http')
    const seen: string[] = []
    const held: ServerResponse[] = []
    const worker = createHttpServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://worker.invalid')
      seen.push(`${String(req.method)} ${url.pathname}${url.search}`)
      const capture = url.pathname.slice('/stall-profiles/'.length)
      if (capture === '1.cpuprofile') res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end('{"nodes":[]}')
      else if (capture === '2.cpuprofile') res.writeHead(404).end()
      else {
        held.push(res)
        if (capture !== '3.cpuprofile') res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).write('{"nodes":')
      }
    })
    await new Promise<void>((resolve) => { worker.listen(0, '127.0.0.1', resolve) })
    onTestFinished(() => new Promise<void>((resolve) => {
      worker.closeAllConnections()
      worker.close(() => { resolve() })
    }))
    const workerOrigin = `http://127.0.0.1:${String((worker.address() as AddressInfo).port)}/`
    vi.mocked(startInspector).mockImplementationOnce(async (options) => {
      const actual = await vi.importActual<typeof import('../src/host/bridge/controller.ts')>('../src/host/bridge/controller.ts')
      const handle = await actual.startInspector(options)
      return { endpoint: { ...handle.endpoint, httpUrl: workerOrigin }, source: handle.source, close: () => handle.close() }
    })
    const { fiber, routes, messages } = await mount()
    await fiber.await()
    const route = routes.find(row => row.path === '/inspector/stall-profiles')
    if (route === undefined) throw new Error('capture route was not registered')
    const front = createHttpServer((req, res) => { void dispatchHttp(context!, route, req, res) })
    await new Promise<void>((resolve) => { front.listen(0, '127.0.0.1', resolve) })
    onTestFinished(() => new Promise<void>((resolve) => {
      front.closeAllConnections()
      front.close(() => { resolve() })
    }))
    const port = (front.address() as AddressInfo).port
    interface Served {
      status: number
      type: string | undefined
      cache: string | undefined
      allow: string | undefined
      body: string
      complete: boolean
    }
    const open = (path: string, method: string, onChunk?: (answer: IncomingMessage) => void) => new Promise<Served>((resolve) => {
      httpRequest({ host: '127.0.0.1', port, path: `/inspector/stall-profiles/${path}`, method }, (answer) => {
        let body = ''
        answer.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8')
          onChunk?.(answer)
        })
        answer.on('error', (error: unknown) => { void error /* `close` reports the truncated response. */ })
        answer.on('close', () => {
          resolve({
            status: answer.statusCode ?? 0, type: answer.headers['content-type'], cache: answer.headers['cache-control'],
            allow: answer.headers.allow, body, complete: answer.complete,
          })
        })
      }).end()
    })
    const failures = (): unknown[] => messages.filter(message => message.args[0] === 'experimental-inspector: capture request failed')
      .map((message): unknown => message.args[1])
    try {
      expect(await open('1.cpuprofile?at=5', 'GET')).toMatchObject({
        status: 200, type: 'application/json; charset=utf-8', cache: 'no-store', body: '{"nodes":[]}', complete: true,
      })
      expect(await open('1.cpuprofile', 'HEAD')).toMatchObject({ status: 200, body: '' })
      expect(await open('2.cpuprofile', 'GET')).toMatchObject({ status: 404, type: 'application/octet-stream', cache: 'no-store' })
      expect(seen).toEqual(['GET /stall-profiles/1.cpuprofile?at=5', 'HEAD /stall-profiles/1.cpuprofile', 'GET /stall-profiles/2.cpuprofile'])
      for (const path of ['not-a-capture', '07.cpuprofile', '1.cpuprofile?at=x']) {
        expect(await open(path, 'GET'), path).toMatchObject({ status: 404, type: 'text/plain; charset=utf-8', body: 'not found' })
      }
      expect(await open('1.cpuprofile', 'POST')).toMatchObject({ status: 405, allow: 'GET, HEAD' })
      const writeHead = vi.fn().mockReturnThis()
      const recorder: Pick<ServerResponse, 'writeHead' | 'end'> = { writeHead, end: vi.fn().mockReturnThis() }
      await dispatchHttp(context!, route, { method: 'GET', headers: { host: '127.0.0.1' } } as IncomingMessage, recorder as ServerResponse)
      expect(writeHead).toHaveBeenCalledWith(404, { 'content-type': 'text/plain; charset=utf-8' })
      expect(seen).toHaveLength(3)
      expect(failures()).toEqual([])

      // An upstream answer that carries no status code is relayed as 502.
      vi.mocked(httpRequest).mockImplementation((target, options, callback) => {
        if (!(target instanceof URL)) return http.request(target, options, callback)
        return http.request(target, options, (answer) => {
          Object.defineProperty(answer, 'statusCode', { value: undefined })
          callback?.(answer)
        })
      })
      expect(await open('1.cpuprofile', 'GET')).toMatchObject({ status: 502, body: '{"nodes":[]}' })
      vi.mocked(httpRequest).mockImplementation(http.request)

      // The Worker accepts the request and never answers: the upstream timeout becomes 502.
      const unanswered = open('3.cpuprofile', 'GET')
      await vi.waitFor(() => { expect(held).toHaveLength(1) })
      const upstream: unknown = vi.mocked(httpRequest).mock.results.at(-1)?.value
      if (!(upstream instanceof http.ClientRequest)) throw new Error('capture route sent no Worker request')
      upstream.emit('timeout')
      expect(await unanswered).toMatchObject({ status: 502 })
      expect(failures()).toEqual([expect.objectContaining({
        name: 'InspectorError', code: 'INSPECTOR_CAPTURE_TIMEOUT', message: 'Inspector capture request timed out',
      })])

      // The Worker fails after its headers reached the browser: the truncated response is destroyed.
      const truncated = open('4.cpuprofile', 'GET', () => { held[1]!.destroy() })
      expect(await truncated).toMatchObject({ status: 200, body: '{"nodes":', complete: false })
      expect(failures()).toHaveLength(2)

      // The browser abandons a response in progress: the Worker request ends without a failure report.
      const upstreamClosed = new Promise<void>((resolve) => {
        worker.once('request', (_req, res) => { res.once('close', () => { resolve() }) })
      })
      const abandoned = open('5.cpuprofile', 'GET', (answer) => { answer.destroy() })
      await abandoned
      await upstreamClosed
      expect(failures()).toHaveLength(2)
    } finally {
      vi.mocked(httpRequest).mockImplementation(http.request)
    }
  })

  it('logs a rollback failure and still rejects initialization with the registration error', async () => {
    const closeFailure = new Error('fixture Worker close failed')
    vi.mocked(startInspector).mockImplementationOnce(async (options) => {
      const actual = await vi.importActual<typeof import('../src/host/bridge/controller.ts')>('../src/host/bridge/controller.ts')
      const handle = await actual.startInspector(options)
      return { endpoint: handle.endpoint, source: handle.source, close: async () => { await handle.close(); throw closeFailure } }
    })
    const { fiber, messages } = await mount({
      before: (ctx) => {
        ctx.provide('inspector', {
          publish: () => undefined,
          cordis: { getTree: () => Promise.reject(new Error('unused test service')) },
        })
      },
    })
    await expect(fiber.await()).rejects.toThrow('service "inspector" has been registered')
    const rollback = messages.find(message => message.args[0] === 'experimental-inspector: initialization rollback failed')
    expect(rollback?.type).toBe('error')
    expect(rollback?.args[1]).toMatchObject({ errors: [closeFailure] })
  })
})

function upgradeRequest(url: string | undefined, headers: Record<string, string | string[] | undefined>): IncomingMessage {
  return {
    url,
    headers: {
      host: '127.0.0.1', origin: 'http://127.0.0.1', connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13', ...headers,
    },
  } as IncomingMessage
}

/** Encode one masked client-to-server WebSocket text frame. */
function clientTextFrame(text: string): Buffer {
  const payload = Buffer.from(text)
  if (payload.length >= 126) throw new Error('fixture frame must stay below 126 bytes')
  const mask = randomBytes(4)
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, payload.map((byte, index) => byte ^ mask[index % 4]!)])
}

/** Read the upgrade response and the first server text frame that answers request id 1. */
async function readUpgrade(socket: Socket): Promise<{ status: string; headers: string; message: Record<string, unknown> }> {
  let buffer = Buffer.alloc(0)
  return new Promise((resolve, reject) => {
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      const head = buffer.subarray(0, end).toString('latin1')
      let offset = end + 4
      while (offset + 2 <= buffer.length) {
        const short = buffer[offset + 1]! & 0x7f
        const lengthBytes = short === 126 ? 2 : short === 127 ? 8 : 0
        if (offset + 2 + lengthBytes > buffer.length) return
        const length = short === 126 ? buffer.readUInt16BE(offset + 2) : short === 127 ? Number(buffer.readBigUInt64BE(offset + 2)) : short
        const start = offset + 2 + lengthBytes
        if (start + length > buffer.length) return
        const message = JSON.parse(buffer.subarray(start, start + length).toString('utf8')) as Record<string, unknown>
        if (message.id === 1) {
          const [status = '', ...headers] = head.split('\r\n')
          resolve({ status, headers: headers.join('\n'), message })
          return
        }
        offset = start + length
      }
    })
    socket.once('close', () => { reject(new Error(`socket closed before a CDP reply: ${buffer.toString('latin1')}`)) })
  })
}

/** Open one connected TCP pair: `server` stands for the browser socket the Web server hands to the upgrade route. */
async function socketPair(): Promise<{ client: Socket; server: Socket; closed: Promise<void>; received: () => Buffer }> {
  const listener = createServer()
  await new Promise<void>((resolve) => { listener.listen(0, '127.0.0.1', resolve) })
  const accepted = new Promise<Socket>((resolve) => { listener.once('connection', resolve) })
  const client = createConnection((listener.address() as AddressInfo).port, '127.0.0.1')
  const server = await accepted
  listener.close()
  let received = Buffer.alloc(0)
  client.on('data', (chunk: Buffer) => { received = Buffer.concat([received, chunk]) })
  client.on('error', (error: unknown) => { void error /* The proxied peer may reset the fixture connection; `closed` observes the outcome. */ })
  const closed = new Promise<void>((resolve) => { client.once('close', () => { resolve() }) })
  return { client, server, closed, received: () => received }
}

async function closedPort(): Promise<number> {
  const listener = createServer()
  await new Promise<void>((resolve) => { listener.listen(0, '127.0.0.1', resolve) })
  const { port } = listener.address() as AddressInfo
  await new Promise<void>((resolve) => { listener.close(() => { resolve() }) })
  return port
}

function redirectedHandle(handle: InspectorHandle, webSocketDebuggerUrl: string): InspectorHandle {
  return { endpoint: { ...handle.endpoint, webSocketDebuggerUrl }, source: handle.source, close: () => handle.close() }
}
