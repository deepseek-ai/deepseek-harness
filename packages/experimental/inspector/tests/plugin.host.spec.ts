import { createServer, type IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import type { IndexInjection, WebServer, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import open from 'open'
import WebSocket, { type RawData } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, Config, inject, name, startInspector } from '../src/index.ts'
import { isPlainObject } from '../src/shared/json.ts'
import { INSPECTOR_BOOTSTRAP_PATH } from '../src/shared/web.ts'
import { dispatchUpgrade } from './fixtures/web-carrier.ts'

vi.mock('open', () => ({ default: vi.fn(async () => undefined), apps: { chrome: 'chrome' } }))

interface CdpResponse {
  readonly id: number
  readonly result?: Record<string, unknown>
}

describe('experimental Inspector Host plugin', () => {
  let context: Context | undefined

  afterEach(async () => {
    await context?.fiber.dispose()
    context = undefined
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  // Stall profiling stays off: a running V8 CPU profiler discards the coverage counts of code compiled before it
  // started, including this plugin entry's module statements.
  it('starts the Worker, provides ctx.inspector, injects Client bootstrap, and disposes', async () => {
    context = new Context()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const releaseRoute = vi.fn()
    const registerRoute = vi.fn(() => releaseRoute)
    const releaseUpgrade = vi.fn()
    const registerUpgrade = vi.fn<(_route: WebUpgradeRoute) => () => void>(() => releaseUpgrade)
    const routes: Pick<WebServer, 'register' | 'registerUpgrade'> = { register: registerRoute, registerUpgrade }
    let authenticated = false
    context.provide('webServer', routes as WebServer)
    await context.plugin(Connection).await()
    const connection = context.connection
    registerRoute.mockClear()
    context.connection.authentication.register({ authenticate: () => authenticated ? connection.browserPeer : undefined })
    const fiber = context.plugin(
      { name, inject: [...inject], Config, apply },
      { port: 0, captureFetch: false, profileStalls: false },
    )
    await fiber.await()

    const rows: IndexInjection[] = []
    context.emit('webserver/index-inject', rows, connection.browserPeer)
    const bootstrap = rows.find(row => row.kind === 'global' && row.name === '__DSH_INSPECTOR__')
    expect(bootstrap).toMatchObject({ kind: 'global', name: '__DSH_INSPECTOR__' })
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^dsh inspector: devtools:\/\//u))
    expect(context.inspector).toBeDefined()
    expect(registerRoute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'prefix', path: '/inspector/devtools' }))
    expect(registerUpgrade).toHaveBeenCalledWith(expect.objectContaining({ path: '/inspector/devtools/cdp' }))
    const upgrade = registerUpgrade.mock.calls[0]![0]
    for (const [origin, status] of [['http://127.0.0.1', 401], ['http://untrusted.invalid', 403]] as const) {
      const socket = new PassThrough()
      await dispatchUpgrade(context, upgrade, { headers: { host: '127.0.0.1', origin } } as IncomingMessage, socket, Buffer.alloc(0))
      expect(String(socket.read())).toContain(`HTTP/1.1 ${status}`)
      socket.destroy()
    }
    authenticated = true
    for (const query of ['clientSourceId=', 'clientSourceId=a&clientSourceId=b']) {
      const socket = new PassThrough()
      await dispatchUpgrade(context, upgrade, { url: `/inspector/devtools/cdp?${query}`, headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } } as IncomingMessage, socket, Buffer.alloc(0))
      expect(String(socket.read())).toContain('HTTP/1.1 400')
      socket.destroy()
    }
    await vi.waitFor(async () => {
      const tree = await context!.inspector.cordis.getTree()
      expect(tree.host?.source.kind).toBe('host')
    })
    expect(() => { context!.inspector.publish('', {}) }).toThrow('topic must contain 1 to 128 characters')
    expect(() => { context!.inspector.publish('host/invalid-time', {}, Number.NaN) }).toThrow('monotonicMs must be finite')
    context.inspector.publish('host/plugin-probe', { ready: true })

    const value = bootstrap?.kind === 'global' ? bootstrap.value : undefined
    const api = connection.createSharedFetchHandler('/api')
    const fetched = await api.fetch(new Request(`http://localhost${INSPECTOR_BOOTSTRAP_PATH}`), connection.browserPeer)
    expect(fetched.headers.get('cache-control')).toBe('no-store')
    expect(await fetched.json()).toEqual(value)
    expect(open).not.toHaveBeenCalled()
    const endpoint = value as { endpoint: string; protocol: string }
    const authority = new URL(endpoint.endpoint)
    const targets: unknown = await fetch(`http://${authority.host}/json`).then(response => response.json())
    if (!Array.isArray(targets) || !isPlainObject(targets[0]) || typeof targets[0].webSocketDebuggerUrl !== 'string') {
      throw new Error('Inspector discovery did not return a target')
    }
    const socket = new WebSocket(targets[0].webSocketDebuggerUrl)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => { resolve() })
      socket.once('error', reject)
    })
    const response = new Promise<CdpResponse>((resolve) => {
      socket.on('message', (data) => {
        const message = JSON.parse(rawText(data)) as CdpResponse
        if (message.id === 1) resolve(message)
      })
    })
    socket.send(JSON.stringify({ id: 1, method: 'DSHInspector.getSources' }))
    await vi.waitFor(async () => {
      const sources = (await response).result?.sources as Array<{ topics: Record<string, number> }>
      expect(sources.some(source => source.topics['host/plugin-probe'] === 1)).toBe(true)
    })
    socket.close()
    await new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })

    await fiber.dispose()
    expect(releaseRoute).toHaveBeenCalledTimes(registerRoute.mock.calls.length)
    expect(registerRoute.mock.calls.length).toBeGreaterThan(1)
    expect(releaseUpgrade).toHaveBeenCalledOnce()
    expect(rows.filter(row => row.kind === 'global' && row.name === '__DSH_INSPECTOR__')).toHaveLength(1)
    const afterDispose: IndexInjection[] = []
    context.emit('webserver/index-inject', afterDispose, connection.browserPeer)
    expect(afterDispose.some(row => row.kind === 'global' && row.name === '__DSH_INSPECTOR__')).toBe(false)
    expect((await api.fetch(new Request(`http://localhost${INSPECTOR_BOOTSTRAP_PATH}`), connection.browserPeer)).status).toBe(404)
  })

  it('leaves the skill catalog unchanged when traceSkill is off', async () => {
    context = new Context()
    const routes: Pick<WebServer, 'register' | 'registerUpgrade'> = { register: () => () => {}, registerUpgrade: () => () => {} }
    context.provide('webServer', routes as WebServer)
    new ConnectionAuthentication(context)
    new HostConnectionService(context, [])
    await context.plugin(SkillRegistry).await()
    const fiber = context.plugin(
      { name, inject: [...inject], Config, apply },
      { port: 0, captureFetch: false, profileStalls: false, traceSkill: false },
    )
    await fiber.await()
    expect(context.get('inspector')).toBeDefined()
    expect(await context.skills.get('inspector-trace')).toBeUndefined()
    await fiber.dispose()
  })

  it('closes the started Worker when a later plugin registration fails', async () => {
    const port = await availablePort()
    context = new Context()
    const routes: Pick<WebServer, 'register' | 'registerUpgrade'> = { register: () => () => {}, registerUpgrade: () => () => {} }
    context.provide('webServer', routes as WebServer)
    new ConnectionAuthentication(context)
    new HostConnectionService(context, [])
    context.provide('inspector', {
      publish: () => undefined,
      cordis: { getTree: () => Promise.reject(new Error('unused test service')) },
    })

    const fiber = context.plugin(
      { name, inject: [...inject], Config, apply },
      { port, captureFetch: false, profileStalls: false },
    )
    await expect(fiber.await()).rejects.toThrow('service "inspector" has been registered')

    const replacement = await startInspector({ port, captureFetch: false, profileStalls: false })
    expect(new URL(replacement.endpoint.httpUrl).port).toBe(String(port))
    await replacement.close()
  })

  it('keeps inspection available when --inspect cannot open Chrome', async () => {
    context = new Context()
    const routes: Pick<WebServer, 'register' | 'registerUpgrade'> = { register: () => () => {}, registerUpgrade: () => () => {} }
    context.provide('webServer', routes as WebServer)
    context.provide('cmdlineArgs', { get: () => ['--inspect'] })
    new ConnectionAuthentication(context)
    const connection = new HostConnectionService(context, [])
    vi.mocked(open).mockRejectedValueOnce(new Error('Chrome unavailable'))
    const fiber = context.plugin({ name, inject: [...inject], Config, apply }, { port: 0, captureFetch: false, profileStalls: false })
    await fiber.await()
    expect(context.get('inspector')).toBeDefined()
    expect(open).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^devtools:\/\//u), {
      app: { name: 'chrome' }, wait: false,
    })
    const api = connection.createSharedFetchHandler('/api')
    const response = await api.fetch(new Request(`http://localhost${INSPECTOR_BOOTSTRAP_PATH}`), connection.browserPeer)
    expect(response.status).toBe(200)
    expect(await response.json()).toHaveProperty('endpoint', expect.stringContaining('/ingest'))
  })

  it('closes the Worker when fetch capture installation fails', async () => {
    const port = await availablePort()
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
    const nativeFetch = globalThis.fetch
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      get: () => nativeFetch,
    })
    try {
      await expect(startInspector({ port, profileStalls: false })).rejects.toThrow('globalThis.fetch is an accessor')
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch')
      else Object.defineProperty(globalThis, 'fetch', descriptor)
    }

    const replacement = await startInspector({ port, captureFetch: false, profileStalls: false })
    expect(new URL(replacement.endpoint.httpUrl).port).toBe(String(port))
    await replacement.close()
  })
})

async function availablePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error === undefined) resolve(); else reject(error) })
  })
  return port
}

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}
