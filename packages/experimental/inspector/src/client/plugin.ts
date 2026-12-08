/** Client Cordis plugin that publishes browser observations directly to the Inspector Worker. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type { InspectorClientBootstrap } from '../shared/bridge/messages/control.ts'
import { INSPECTOR_BOOTSTRAP_ROUTE, INSPECTOR_DEVTOOLS_ROUTE, INSPECTOR_OPEN_CAPTURE_MESSAGE } from '../shared/web.ts'
import { parseInspectorClientBootstrap } from '../shared/bridge/control-codec.ts'
import { createInspectorService, type InspectorService as SharedInspectorService } from '../shared/service.ts'
import { publishCordisTree } from './inspection/cordis.ts'
import { maxStatePayloadBytes } from '../shared/bridge/buffer.ts'
import { startInspectorClient } from './bridge/controller.ts'
import { disposeInspectorResources } from '../shared/dispose.ts'
import type { InspectorCaptureRequests } from './bottom/page.tsx'
import type { StallProfileSummary } from '../shared/stalls.ts'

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

/** Client-facing Inspector service backed by the shared implementation. */
export interface InspectorService extends SharedInspectorService {}

declare global {
  /** Host-injected Inspector Client connection parameters. */
  var __DSH_INSPECTOR__: unknown
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Publish Client-realm observations and query the shared Inspector state. */
    inspector: InspectorService
  }
}

/** Cordis plugin name shared with the Host face. */
export const name = 'experimental-inspector'

/** This transport root has no Client service dependencies. */
export const inject: string[] = []

/**
 * Mount the Client source, including when the plugin activates after the page loads.
 * @param ctx - Client Cordis context whose page identity and lifecycle own the source.
 * @throws Invalid bootstrap data or a failed service registration; transport setup failures retain reconnect recovery.
 */
export async function apply(ctx: Context): Promise<void> {
  const session = new InspectorClientSession(ctx)
  ctx.effect(() => () => session.dispose(), 'experimental-inspector: Client lifetime')
  // The settings page edits Host configuration, so it does not depend on a connected Worker source.
  ctx.inject(['slots', 'locale', 'configForms'], async (scope) => {
    const { registerInspectorSettings } = await import('./settings/settings.tsx')
    registerInspectorSettings(scope)
  })
  ctx.on('connection/reset', () => {
    void session.refresh().catch((error: unknown) => {
      ctx.logger.warn('experimental-inspector: Client connection failed; reconnect or reload the page to retry', error)
    })
  })
  const injected = globalThis.__DSH_INSPECTOR__
  if (injected !== undefined) await session.connect(parseInspectorClientBootstrap(injected))
  else await session.refresh()
}

/**
 * Owns each source and its tree publisher until replacement or the outer lifetime effect disposes it.
 * Cordis owns service/listener effects; transport setup failures retain the reset listener for retry.
 * Invalid bootstrap data and registration errors reject startup after rollback.
 */
class InspectorClientSession {
  private readonly lifetime = new AbortController()
  private pending: Promise<void> = Promise.resolve()
  private bootstrap: InspectorClientBootstrap | undefined
  private release: (() => Promise<void>) | undefined
  private rereading = false

  constructor(private readonly ctx: Context) {}

  refresh(): Promise<void> {
    return this.enqueue(() => this.readBootstrap())
  }

  connect(bootstrap: InspectorClientBootstrap): Promise<void> {
    return this.enqueue(() => this.replace(bootstrap))
  }

  private async readBootstrap(reportFailure = true): Promise<void> {
    let response: Response
    try {
      response = await fetch(INSPECTOR_BOOTSTRAP_ROUTE, { signal: this.lifetime.signal })
    } catch (error) {
      if (reportFailure) this.connectionFailed(error)
      return
    }
    if (!response.ok) {
      if (reportFailure) this.connectionFailed(new Error(`Inspector bootstrap failed: HTTP ${response.status}`))
      return
    }
    const value: unknown = await response.json()
    await this.replace(parseInspectorClientBootstrap(value))
  }

  private connectionFailed(error: unknown): void {
    if (this.lifetime.signal.aborted) return
    this.ctx.logger.warn('experimental-inspector: Client connection failed; reconnect or reload the page to retry', error)
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const pending = this.pending.then(() => {
      this.lifetime.signal.throwIfAborted()
      return task()
    })
    this.pending = pending.catch((error: unknown) => { void error /* The caller owns failure reporting. */ })
    return pending
  }

  private async replace(bootstrap: InspectorClientBootstrap): Promise<void> {
    this.lifetime.signal.throwIfAborted()
    if (this.bootstrap?.endpoint === bootstrap.endpoint && this.bootstrap.protocol === bootstrap.protocol) return
    await this.release?.()
    this.release = undefined
    this.bootstrap = undefined
    let source: Awaited<ReturnType<typeof startInspectorClient>>
    try {
      // A restarted Host plugin issues a new Worker token, so a closed transport rereads the bootstrap; an unchanged
      // bootstrap keeps the transport's own reconnect.
      source = await startInspectorClient(bootstrap, () => {
        // Closes until a queued bootstrap read settles share that read. Its failures stay silent: the transport keeps
        // retrying, and a Host outage would otherwise log once per reconnect attempt.
        if (this.rereading) return
        this.rereading = true
        void this.enqueue(() => this.readBootstrap(false))
          .catch((error: unknown) => { this.connectionFailed(error) })
          .finally(() => { this.rereading = false })
      })
    } catch (error) {
      this.connectionFailed(error)
      return
    }
    const disposers: Array<() => unknown> = []
    const dispose = () => disposeInspectorResources(disposers, () => { source.close() }, 'experimental-inspector: Client disposal failed')
    try {
      this.lifetime.signal.throwIfAborted()
      disposers.push(publishCordisTree(this.ctx, source, {
        maxNodes: bootstrap.maxCordisNodes,
        maxBytes: maxStatePayloadBytes(bootstrap.maxFrameBytes),
      }))
      disposers.push(this.ctx.provide('inspector', createInspectorService(source)))
      const captures = captureRequests()
      const panel = this.ctx.inject(['slots', 'shortcuts', 'locale'], async (ctx) => {
        const { registerInspectorPage } = await import('./bottom/page.tsx')
        registerInspectorPage(ctx, source.sourceId, {
          frontendPath: INSPECTOR_DEVTOOLS_ROUTE,
          openCaptureMessage: INSPECTOR_OPEN_CAPTURE_MESSAGE,
          captures,
        })
      })
      disposers.push(() => panel.dispose())
      const launcher = this.ctx.inject(['slots', 'locale', 'inspector'], async (ctx) => {
        const { registerInspectorLauncher } = await import('./launcher/launcher.tsx')
        registerInspectorLauncher(ctx, (capture) => { captures.open(capture) })
      })
      disposers.push(() => launcher.dispose())
    } catch (error) {
      try {
        await dispose()
      } catch (cleanupError) {
        this.ctx.logger.error('experimental-inspector: Client initialization rollback failed', cleanupError)
      }
      throw error
    }
    this.bootstrap = bootstrap
    this.release = dispose
  }

  async dispose(): Promise<void> {
    this.lifetime.abort()
    await this.pending
    await this.release?.()
    this.release = undefined
  }
}

/**
 * Launcher-to-panel capture requests owned by the entry, so neither lazy chunk imports the other.
 * @returns The request channel; an undefined capture id only shows the panel. The latest capture requested before the
 * panel subscribes is delivered on subscription; a later panel-only request keeps it.
 */
function captureRequests(): InspectorCaptureRequests & { open(capture?: StallProfileSummary): void } {
  const listeners = new Set<(capture: StallProfileSummary | undefined) => void>()
  let pending: { readonly capture: StallProfileSummary | undefined } | undefined
  return {
    open(capture) {
      if (listeners.size === 0) {
        pending = { capture: capture ?? pending?.capture }
        return
      }
      for (const listener of [...listeners]) listener(capture)
    },
    subscribe(listener) {
      listeners.add(listener)
      if (pending !== undefined) {
        const { capture } = pending
        pending = undefined
        listener(capture)
      }
      return () => { listeners.delete(listener) }
    },
  }
}
