/** Host Loader composition behavior. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import open from 'open'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Inspector from '../src/index.ts'
import { INSPECTOR_BOOTSTRAP_PATH } from '../src/shared/web.ts'

vi.mock('open', () => ({ default: vi.fn(async () => undefined), apps: { chrome: 'chrome' } }))

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  vi.clearAllMocks()
})

/** Collect an upgrade refusal after its response and socket have closed. */
async function refusedUpgrade(url: string, origin: string): Promise<{ statusCode: number | undefined; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { agent: false, headers: { origin, connection: 'Upgrade', upgrade: 'websocket' } })
    request.once('response', (response) => {
      response.once('error', reject)
      response.resume()
      request.once('close', () => { resolve({ statusCode: response.statusCode, headers: response.headers }) })
    })
    request.once('upgrade', (_response, socket) => {
      socket.destroy()
      reject(new Error('Inspector upgrade unexpectedly admitted'))
    })
    request.once('error', reject)
    request.end()
  })
}

describe('experimental Inspector through a real Loader composition', () => {
  it.each([false, true])('starts inspection with --inspect=%s and opens Chrome only when requested', async (flag) => {
    root = await mkdtemp(join(tmpdir(), 'dsh-inspector-loader-'))
    const configPath = join(root, 'cordis.yml')
    const entries = composeEntries([loadOverlayPatches('dsh', fileURLToPath(
      new URL('../../inspector-profile/cordis.patch.yml', import.meta.url),
    ))])
    const inspector = entries.find(entry => entry.id === 'experimental-inspector')!
    // Stall profiling stays off: a running V8 CPU profiler discards the coverage counts of code compiled before it
    // started, including the plugin entry's module statements.
    await writeFile(configPath, JSON.stringify([
      { name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } },
      { name: 'fixture:connection' },
    ]))

    context = new Context()
    context.provide('cmdlineArgs', { get: () => flag ? ['--inspect'] : [] })
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    expect('default' in Inspector).toBe(false)
    const plugin = context.loader.unwrapExports(Inspector) as Record<string, unknown>
    expect(plugin).toMatchObject({
      name: Inspector.name,
      inject: Inspector.inject,
      Config: Inspector.Config,
      apply: Inspector.apply,
    })
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-host-webserver', WebServer],
      ['fixture:connection', (ctx: Context) => { new ConnectionAuthentication(ctx); new HostConnectionService(ctx, []) }],
      ['@deepseek-ai/dsh-experimental-inspector', Inspector],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({
      name: 'cordis:include',
      config: {
        path: pathToFileURL(configPath).href,
        patches: [{ insert: [inspector] }, { id: 'experimental-inspector', config: { port: 0, captureFetch: false, profileStalls: false } }],
      },
    })
    await context.loader.await()

    expect([...context.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled))
      .toEqual([])
    const inspectorEntry = [...context.loader.entries()]
      .find(entry => entry.options.name === '@deepseek-ai/dsh-experimental-inspector')
    expect(inspectorEntry?.disabled).toBe(false)
    expect(open).toHaveBeenCalledTimes(flag ? 1 : 0)
    const connection = context.connection as HostConnectionService
    const api = connection.createSharedFetchHandler('/api')
    expect(inspectorEntry?.fiber).toBeDefined()
    await vi.waitFor(async () => {
      expect((await context!.inspector.cordis.getTree()).host?.source.kind).toBe('host')
    })
    const bootstrap = await api.fetch(new Request(`http://localhost${INSPECTOR_BOOTSTRAP_PATH}`), connection.browserPeer)
    const client: unknown = await bootstrap.json()
    expect(client).toHaveProperty('endpoint', expect.stringContaining('/ingest'))

    const origin = context.webServer.getOrigin()
    for (const [requestOrigin, status] of [[origin, 401], ['http://untrusted.invalid', 403]] as const) {
      const page = await fetch(`${origin}/inspector/devtools/devtools_app.html`, { headers: { origin: requestOrigin } })
      expect(page.status).toBe(status)
      expect(page.headers.get('cache-control')).toBe('no-store')
      await page.text()
      const upgraded = await refusedUpgrade(`${origin}/inspector/devtools/cdp`, requestOrigin)
      expect(upgraded.statusCode).toBe(status)
      expect(upgraded.headers['cache-control']).toBe('no-store')
    }

    // A change to volatile fields alone reaches the running plugin: same fiber, same Worker, fetch capture switched on.
    const running = inspectorEntry!.fiber!
    const unobserved = globalThis.fetch
    await inspectorEntry!.update({ config: { port: 0, captureFetch: true, profileStalls: false } })
    await vi.waitFor(() => { expect(globalThis.fetch).not.toBe(unobserved) })
    expect(inspectorEntry!.fiber).toBe(running)
    const unchanged = await api.fetch(new Request(`http://localhost${INSPECTOR_BOOTSTRAP_PATH}`), connection.browserPeer)
    expect(await unchanged.json()).toEqual(client)

    // A candidate whose heartbeat interval is not smaller than its threshold is rejected where the configuration editor
    // resolves it before storing, and an update that carries it anyway leaves the running values in place.
    const live = running.effectiveConfig as Inspector.Config
    const unordered = { port: 0, captureFetch: true, profileStalls: false, stallThresholdMs: 100, stallHeartbeatIntervalMs: 100 }
    expect(() => running.resolveConfig(unordered)).toThrow(expect.objectContaining({
      name: 'InspectorError', code: 'INSPECTOR_INVALID_CONFIG',
    }) as Error)
    await inspectorEntry!.update({ config: unordered })
    expect(inspectorEntry!.fiber).toBe(running)
    expect([live.stallThresholdMs.get(), live.stallHeartbeatIntervalMs.get()]).toEqual([200, 50])
    await inspectorEntry!.update({
      config: { port: 0, captureFetch: false, profileStalls: false, stallThresholdMs: 100, stallHeartbeatIntervalMs: 20 },
    })
    await vi.waitFor(() => { expect(globalThis.fetch).toBe(unobserved) })
    expect(inspectorEntry!.fiber).toBe(running)
    expect([live.stallThresholdMs.get(), live.stallHeartbeatIntervalMs.get()]).toEqual([100, 20])

    await inspectorEntry!.fiber!.dispose()
    expect(context.get('inspector')).toBeUndefined()
  })
})
