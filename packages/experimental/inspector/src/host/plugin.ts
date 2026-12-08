/** Host Cordis plugin for the cross-realm Inspector Worker and full fetch capture. */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'
import type { IndexInjection, WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-cmdline'
// Type-only: the Loader's `loader/volatile-update` event and the optional `settings` service.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import {
  resolveInspectorOptions,
  startInspector,
  type InspectorHandle,
  type InspectorOptions,
} from './bridge/controller.ts'
import type { InspectorClientBootstrap } from '../shared/bridge/messages/control.ts'
import { createInspectorService } from '../shared/service.ts'
import { publishCordisTree } from './inspection/cordis.ts'
import { maxStatePayloadBytes } from '../shared/bridge/buffer.ts'
import {
  INSPECTOR_BOOTSTRAP_PATH,
  INSPECTOR_CLIENT_QUERY,
  INSPECTOR_DEVTOOLS_PATH,
  INSPECTOR_STALL_PROFILE_PATH,
  readInspectorClientSelection,
  STALL_CAPTURED_AT_QUERY,
  WORKER_STALL_PROFILE_PREFIX,
} from '../shared/web.ts'
import { disposeInspectorResources } from '../shared/dispose.ts'
import { InspectorError } from '../shared/error.ts'
import { registerTraceSkill } from '../skill/index.ts'

const DEVTOOLS_PATH = INSPECTOR_DEVTOOLS_PATH

/** Node's standard code for a feature the running platform cannot provide, such as `worker_threads` in a browser Worker host. */
const FEATURE_UNAVAILABLE_ON_PLATFORM = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'

export { resolveInspectorOptions, startInspector } from './bridge/controller.ts'
export type { InspectorEndpoint, InspectorHandle, InspectorOptions, InspectorSpec } from './bridge/controller.ts'
export type { CordisRuntimeTreeReader } from '../shared/cordis/reader.ts'
export type {
  CordisRuntimeConnection,
  CordisRuntimeContext,
  CordisRuntimeFiber,
  CordisRuntimeNode,
  CordisRuntimeRealm,
  CordisRuntimeSource,
  CordisRuntimeTree,
} from '../shared/cordis/model.ts'
export type { InspectorClientBootstrap } from '../shared/bridge/messages/control.ts'
export type { InspectorRecordInput, InspectorSourceDescriptor, InspectorSourceKind } from '../shared/bridge/messages/observation.ts'
export type { InspectorJsonObject, InspectorJsonPrimitive, InspectorJsonValue } from '../shared/json.ts'
export type {
  CordisContextTreeNode,
  CordisFiberTreeNode,
  CordisTreeNode,
  CordisTreeSnapshot,
} from '../shared/cordis/snapshot.ts'

/** Inspector options that the Host plugin reads again on every `loader/volatile-update`. */
type LiveOption = 'captureFetch' | 'profileStalls' | 'stallThresholdMs' | 'stallHeartbeatIntervalMs' | 'stallWindowMs'
  | 'stallMaxCaptureMs' | 'maxStallProfiles'

/**
 * Configuration consumed by the Host implementation after package-entry validation.
 * A `Volatile` field applies to the running Inspector without restarting its Worker; every other field is fixed when
 * the Worker starts.
 */
export interface HostPluginConfig extends Omit<InspectorOptions, 'clientOrigins' | LiveOption> {
  /** Browser origins allowed to open the Client ingest WebSocket. */
  clientOrigins?: string[]
  /** Whether to observe calls through `globalThis.fetch`; switching it off keeps the Network records already retained. */
  captureFetch: Volatile<boolean>
  /**
   * Whether to keep a rolling CPU profile of the Host main thread and retain the profile covering each stall;
   * switching it off drops the retained captures.
   */
  profileStalls: Volatile<boolean>
  /** Host main-thread heartbeat gap, in milliseconds, that counts as a stall. */
  stallThresholdMs: Volatile<number>
  /** Host heartbeat and Worker polling interval in milliseconds; smaller than `stallThresholdMs`. */
  stallHeartbeatIntervalMs: Volatile<number>
  /** Stall-free profile length, in milliseconds, after which the profile is discarded and restarted. */
  stallWindowMs: Volatile<number>
  /** Stall length, in milliseconds, at which the profile is captured while the stall continues. */
  stallMaxCaptureMs: Volatile<number>
  /** Captured stall profiles retained for DevTools connections; lowering it evicts the oldest captures. */
  maxStallProfiles: Volatile<number>
  /** Whether to register the `inspector-trace` skill, which adds one entry to every Agent's skill catalog. */
  traceSkill: Volatile<boolean>
}

/**
 * Read the current value of every live field beside the ordinary fields.
 * @param config - Validated plugin configuration.
 * @returns Plain options for {@link resolveInspectorOptions}.
 */
function inspectorOptions(config: HostPluginConfig): InspectorOptions {
  return {
    ...config,
    captureFetch: config.captureFetch.get(),
    profileStalls: config.profileStalls.get(),
    stallThresholdMs: config.stallThresholdMs.get(),
    stallHeartbeatIntervalMs: config.stallHeartbeatIntervalMs.get(),
    stallWindowMs: config.stallWindowMs.get(),
    stallMaxCaptureMs: config.stallMaxCaptureMs.get(),
    maxStallProfiles: config.maxStallProfiles.get(),
  }
}

/**
 * Start the Worker, expose `ctx.inspector`, and inject the matching Client bootstrap.
 * The bootstrap route exists before the Worker is ready, so a Client published during startup waits instead of failing.
 * When the platform cannot run the Worker (`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`), the plugin warns once and stays active
 * with only that route, which answers 503; every other startup failure rolls back and rejects the fiber.
 * While the plugin runs, a configuration candidate for it that violates a limit spanning several fields, such as a
 * `stallHeartbeatIntervalMs` that is not smaller than `stallThresholdMs`, is rejected with the error of
 * {@link resolveInspectorOptions} before the Loader commits it or a settings write stores it.
 * A `loader/volatile-update` applies fetch capture, the stall limits, and the trace skill to the running Inspector in
 * arrival order. Each of the three is applied on its own: a failure is logged and does not skip the others. Updates
 * that arrive after disposal began are not applied.
 * @param ctx - Host Cordis plugin context.
 * @param config - Validated plugin configuration; its `Volatile` fields are read again on every update.
 */
export async function apply(ctx: Context, config: HostPluginConfig): Promise<void> {
  // The Client half ships the settings page, so Settings generates none for this entry.
  ctx.inject(['settings'], (scope) => { scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber)) })
  // Prepended, so the candidate arrives interpolated and validated by the schema, with its fields as references.
  ctx.on('internal/config', (fiber, next) => {
    const candidate: unknown = next()
    if (fiber === ctx.fiber) resolveInspectorOptions(inspectorOptions(candidate as HostPluginConfig))
    return candidate
  }, { prepend: true })
  await ctx.effect(async () => {
    const spec = resolveInspectorOptions(inspectorOptions(config))
    const ready = Promise.withResolvers<InspectorClientBootstrap | undefined>()
    const disposers: Array<() => unknown> = []
    let worker: InspectorHandle | undefined
    let disposing = false
    const dispose = (): Promise<void> => {
      disposing = true
      return disposeInspectorResources(disposers, () => worker?.close(), 'experimental-inspector: disposal failed')
    }
    try {
      disposers.push(ctx.connection.fetch.register({
        path: INSPECTOR_BOOTSTRAP_PATH, methods: ['GET'], requestBody: 'buffered',
        fetch: request => bootstrapResponse(ready.promise, request),
      }))
      const handle = await startInspector(spec).catch((error: unknown) => {
        if (!isUnavailableOnPlatform(error)) throw error
        ctx.logger.warn('experimental-inspector: NodeJS Inspector is unavailable on this platform; Host inspection stays disabled', error)
        return undefined
      })
      if (handle === undefined) {
        ready.resolve(undefined)
        return dispose
      }
      worker = handle
      // Node-only frontend and launcher packages load after the Worker starts, so a platform without it never loads them.
      const { default: serveStatic } = await import('serve-static')
      disposers.push(publishCordisTree(ctx, handle.source, {
        maxNodes: spec.maxCordisNodes,
        maxBytes: maxStatePayloadBytes(spec.maxSourceFrameBytes),
      }))
      disposers.push(ctx.provide('inspector', createInspectorService(handle.source)))
      // The skill registry is optional: profiles without one still run the Inspector.
      let skill: ReturnType<Context['inject']> | undefined
      const setTraceSkill = async (enabled: boolean): Promise<void> => {
        if (enabled === (skill !== undefined)) return
        const registered = skill
        skill = enabled ? ctx.inject(['skills'], (skillCtx) => { registerTraceSkill(skillCtx) }) : undefined
        await registered?.dispose()
      }
      disposers.push(() => setTraceSkill(false))
      await setTraceSkill(config.traceSkill.get())
      const live: ReadonlyArray<readonly [name: string, apply: () => unknown]> = [
        ['fetch capture', () => handle.setFetchCapture(config.captureFetch.get())],
        ['stall limits', () => { handle.configureStalls(resolveInspectorOptions(inspectorOptions(config))) }],
        ['trace skill', () => setTraceSkill(config.traceSkill.get())],
      ]
      const applyLive = async (): Promise<void> => {
        for (const [name, apply] of live) {
          // An update queued behind a slow step must not register on a fiber that is being disposed.
          if (disposing) return
          try {
            await apply()
          } catch (error) {
            ctx.logger.error(`experimental-inspector: live update of ${name} failed`, error)
          }
        }
      }
      let pending: Promise<void> = Promise.resolve()
      disposers.push(() => pending)
      disposers.push(ctx.on('loader/volatile-update', () => { pending = pending.then(applyLive) }))
      disposers.push(ctx.on('webserver/index-inject', (table: IndexInjection[]) => {
        table.push({ kind: 'global', name: '__DSH_INSPECTOR__', value: handle.endpoint.client })
      }))
      const assets = serveStatic(fileURLToPath(new URL('./lib/devtools/',
        import.meta.resolve('@deepseek-ai/dsh-experimental-inspector/package.json'))), {
        index: false, redirect: false, fallthrough: true,
        setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff') },
      })
      disposers.push(ctx.webServer.register({
        kind: 'prefix', path: DEVTOOLS_PATH, auth: 'required',
        handler: ownerRead((req, res) => {
          const url = new URL(req.url ?? '/', 'http://inspector.invalid')
          if (url.pathname === DEVTOOLS_PATH || url.pathname === `${DEVTOOLS_PATH}/`) {
            const location = `${url.pathname === DEVTOOLS_PATH ? 'devtools/' : ''}devtools_app.html${url.search}`
            res.writeHead(302, { location }).end()
            return
          }
          req.url = `${url.pathname.slice(DEVTOOLS_PATH.length)}${url.search}`
          assets(req, res, (error?: unknown) => {
            if (error !== undefined) {
              ctx.logger.warn('experimental-inspector: frontend asset request failed', error)
              if (res.headersSent) res.destroy()
              else res.writeHead(500).end()
            } else res.writeHead(404).end()
          })
        }),
      }))
      disposers.push(ctx.webServer.register({
        kind: 'prefix', path: INSPECTOR_STALL_PROFILE_PATH, auth: 'required',
        handler: ownerRead((req, res) => {
          proxyStallProfile(req, res, handle.endpoint.httpUrl).catch((error: unknown) => {
            ctx.logger.warn('experimental-inspector: capture request failed', error)
            if (res.headersSent) res.destroy()
            else res.writeHead(502).end()
          })
        }),
      }))
      const sockets = new Set<Duplex>()
      const track = (socket: Duplex): void => {
        sockets.add(socket)
        socket.once('close', () => { sockets.delete(socket) })
      }
      disposers.push(async () => {
        await Promise.all([...sockets].map(socket => new Promise<void>((resolve) => {
          socket.once('close', resolve)
          socket.destroy()
        })))
      })
      const target = new URL(handle.endpoint.webSocketDebuggerUrl)
      disposers.push(ctx.webServer.registerUpgrade({
        path: `${DEVTOOLS_PATH}/cdp`, auth: 'required',
        handler: (req, socket, head, peer) => {
          if (peer?.principal.kind !== 'owner') {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
            return
          }
          const endpoint = new URL(target)
          try {
            const selected = readInspectorClientSelection(new URL(req.url ?? '/', 'http://inspector.invalid'))
            if (selected !== undefined) endpoint.searchParams.set(INSPECTOR_CLIENT_QUERY, selected)
          } catch (error) {
            void error // Invalid selectors must not open an unfiltered connection.
            socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
            return
          }
          const upstream = connect(Number(target.port), target.hostname)
          track(socket)
          track(upstream)
          upstream.once('connect', () => {
            upstream.write(`GET ${endpoint.pathname}${endpoint.search} HTTP/1.1\r\nHost: ${target.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`)
            for (const [key, value] of Object.entries(req.headers)) {
              if (key.startsWith('sec-websocket-') && value !== undefined) {
                upstream.write(`${key}: ${Array.isArray(value) ? value.join(', ') : value}\r\n`)
              }
            }
            upstream.write('\r\n')
            if (head.length > 0) upstream.write(head)
            socket.pipe(upstream).pipe(socket)
          })
          upstream.once('error', () => { socket.destroy() })
          socket.once('error', () => { upstream.destroy() })
          upstream.once('close', () => { socket.destroy() })
          socket.once('close', () => { upstream.destroy() })
        },
      }))
      // This readiness URL is emitted while the plugin tree is still loading, before a logger sink is guaranteed.
      console.log(`dsh inspector: ${handle.endpoint.devtoolsFrontendUrl}`)
      ready.resolve(handle.endpoint.client)
      if (ctx.get('cmdlineArgs')?.get().includes('--inspect')) {
        const { default: open, apps } = await import('open')
        await open(handle.endpoint.devtoolsFrontendUrl, { app: { name: apps.chrome }, wait: false }).catch((error: unknown) => {
          ctx.logger.error('experimental-inspector: Chrome could not open DevTools', error)
        })
      }
    } catch (error) {
      ready.resolve(undefined)
      await dispose().catch((cleanupError: unknown) => {
        ctx.logger.error('experimental-inspector: initialization rollback failed', cleanupError)
      })
      throw error
    }
    return dispose
  }, 'experimental-inspector: Host Worker')
}

/**
 * Restrict a route to the owner's GET and HEAD requests.
 * @param serve - Handler for an admitted request.
 * @returns A route handler answering 403 to any other principal and 405 to any other method.
 */
function ownerRead(serve: (req: IncomingMessage, res: ServerResponse) => void): WebRoute['handler'] {
  return (req, res, peer) => {
    if (peer?.principal.kind !== 'owner') {
      res.writeHead(403, { 'cache-control': 'no-store' }).end('forbidden')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end()
      return
    }
    serve(req, res)
  }
}

/**
 * Report whether a Worker startup failure means this platform cannot run the Inspector at all.
 * @param error - Rejection from {@link startInspector}.
 * @returns True only for Node's `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` code; messages are never inspected.
 */
function isUnavailableOnPlatform(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === FEATURE_UNAVAILABLE_ON_PLATFORM
}

/**
 * Answer one bootstrap request once Host initialization settles or the browser abandons the request.
 * @param ready - Resolves with the Client bootstrap, or with undefined after initialization failed or found the platform unavailable.
 * @param request - Retained until settlement so Node keeps forwarding the caller's abort to its signal.
 * @returns The bootstrap JSON, or 503 when the Inspector is unavailable or the request was aborted.
 */
async function bootstrapResponse(ready: Promise<InspectorClientBootstrap | undefined>, request: Request): Promise<Response> {
  const signal = request.signal
  const headers = { 'cache-control': 'no-store' }
  const abandoned = Promise.withResolvers<undefined>()
  const abandon = () => { abandoned.resolve(undefined) }
  if (signal.aborted) abandon()
  else signal.addEventListener('abort', abandon, { once: true })
  try {
    const client = await Promise.race([ready, abandoned.promise])
    return client === undefined ? new Response(null, { status: 503, headers }) : Response.json(client, { headers })
  } finally {
    request.signal.removeEventListener('abort', abandon)
  }
}

/**
 * Forward one retained capture request to the Worker that owns it.
 * @param request - Authenticated browser request under the Inspector's capture route.
 * @param response - Response owned by the Web server.
 * @param workerOrigin - Worker HTTP origin serving the capture.
 */
async function proxyStallProfile(request: IncomingMessage, response: ServerResponse, workerOrigin: string): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://inspector.invalid')
  const name = url.pathname.slice(INSPECTOR_STALL_PROFILE_PATH.length + 1)
  const capturedAt = url.searchParams.get(STALL_CAPTURED_AT_QUERY)
  if (!/^[1-9][0-9]*\.cpuprofile$/.test(name) || (capturedAt !== null && !/^(?:0|[1-9][0-9]*)$/.test(capturedAt))) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
    return
  }
  const target = new URL(`${WORKER_STALL_PROFILE_PREFIX}${name}`, workerOrigin)
  if (capturedAt !== null) target.searchParams.set(STALL_CAPTURED_AT_QUERY, capturedAt)
  // node:http instead of fetch: the fetch observer would otherwise record and clone the Inspector's own capture reads,
  // and the response streams to the browser without buffering the whole profile on the Host main thread.
  await new Promise<void>((resolve, reject) => {
    const upstream = httpRequest(target, { method: request.method === 'HEAD' ? 'HEAD' : 'GET', timeout: 10_000 }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, {
        'content-type': answer.headers['content-type'] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      })
      answer.on('error', reject)
      answer.on('end', () => { resolve() })
      answer.pipe(response)
    })
    // A browser that closes the response early, such as a cancelled load, ends the Worker request without an error.
    response.on('close', () => {
      if (response.writableFinished) return
      upstream.destroy()
      resolve()
    })
    upstream.on('timeout', () => { upstream.destroy(new InspectorError('Inspector capture request timed out', 'INSPECTOR_CAPTURE_TIMEOUT')) })
    upstream.on('error', reject)
    upstream.end()
  })
}
