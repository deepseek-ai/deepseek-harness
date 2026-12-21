/** Session-owned application capture; only control state and receive identities reach the Client. */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-cua'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-subprocess'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Config } from './config.ts'
import { DesktopCapture } from './host/desktop-capture.ts'
import { AppCastError, failureOf } from './host/failure.ts'
import type { AppCastOverlayData, AppCastId, AppCastOverlay, AppCastState } from './types.ts'

export type * from './types.ts'
export type { Config } from './config.ts'

/** One CUA operation on a window during an open turn. */
interface Access {
  readonly windowId: string
  readonly appName: string
  readonly finished: Promise<unknown>
}
/** The CUA target and the document presenting it. They differ for a menu or attached panel. */
export interface AppCastTarget {
  readonly sessionId: SessionId
  readonly windowId: string
  readonly documentId: string
}

/** One independent source of overlay data per preview. */
export interface AppCastOverlaySource {
  /** Unique entry key registered by the provider at the Client's app-cast.overlay slot. */
  readonly key: string
  /**
   * Report the current overlay and changes, including geometry-only updates.
   * @param target Session and window pair for this subscription.
   * @param changed Publish a snapshot or undefined when the overlay disappears.
   * @returns Stop the subscription.
   */
  watch(target: AppCastTarget, changed: (overlay: AppCastOverlayData | undefined) => void): () => void
}

/** Hosts independent overlay sources in registration order. */
export interface AppCastOverlays {
  /**
   * Subscribe a source to current and future preview targets. Each key has one owner.
   * @param source Provider of display data for a keyed Client overlay.
   * @returns Disposer withdrawing only this source and its subscriptions.
   */
  register(source: AppCastOverlaySource): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Available while the application casting plugin is loaded. */
    appCastOverlays: AppCastOverlays
  }
}

interface OverlaySlot {
  unwatch?: () => void
  value?: AppCastOverlay
}
interface Capture {
  readonly id: AppCastId
  readonly viewer: Viewer
  readonly windowId: string
  /** Name from the CUA authorization of the latest access; empty falls back to the helper's operating-system name. */
  appName: string
  /** Monotonic per-viewer access order used for least-recently-accessed eviction. */
  visit: number
  readonly lifetime: AbortController
  state: AppCastState
  pending: number
  idleUntil: number | 'on-ready'
  idleTimer?: ReturnType<typeof setTimeout>
  closing?: Promise<void>
  work: Promise<void>
  /** Last CUA target of this capture, preserved while its preview follows a child. */
  overlayTarget?: string
  subscribedTarget?: string
  readonly overlays: Map<AppCastOverlaySource, OverlaySlot>
}
interface Viewer {
  readonly sessionId: SessionId
  readonly signal: AbortSignal
  readonly windows: Capture[]
  /** macOS resolves against the live captures of this connection only. */
  readonly companion?: DesktopCapture
  /** Lookups in flight and the document IDs each must leave alone because a turn end set their deadline during the lookup. */
  readonly pending: Map<Access | Capture, { documents: Set<string>; cancel: AbortController }>
  admission: Promise<void>
  sequence: number
  dirty: boolean
  wake?: () => void
}

/**
 * Owns native captures and receive channels for the windows that CUA operations access in a viewed Session.
 * A capture ends at dismissal, idle expiry, the deadline that a turn end sets, its Agent's disposal, source loss,
 * the end of its viewing connection or the Computer Use preference that stops previews.
 * While that preference is set, window accesses start no capture.
 * Dismissing a preview suppresses that `(windowId, sessionId)` pair in memory until the plugin restarts.
 */
export default class AppCast extends TypertRemoteService {
  static inject = ['subprocess', 'agents']
  static Config = Config
  private readonly owner: Context
  private readonly captures = new Map<AppCastId, Capture>()
  private readonly viewers = new Set<Viewer>()
  private readonly dismissed = new Map<SessionId, Set<string>>()
  private readonly lifetime = new AbortController()
  private readonly output: DesktopCapture
  private readonly sources = new Map<string, AppCastOverlaySource>()
  /** The Computer Use preference stops previews; false while no preference is provided. */
  private blocked = false

  /** @param ctx Plugin scope owning every capture. @param config Capture resource limits. */
  constructor(ctx: Context, readonly config: Config) {
    super(ctx, 'appCast')
    this.owner = ctx
    this.output = new DesktopCapture(ctx, config, fileURLToPath(new URL('..', import.meta.url)))
    ctx.provide('appCastOverlays', { register: source => this.registerOverlay(source) })
    // oxlint-disable-next-line typescript/no-misused-promises -- CUA observes asynchronous listener failures without delaying input.
    ctx.on('cua/operation-submit', async ({ sessionId, target, finished }) => {
      const session = ctx.agents.get(sessionId)?.session
      if (this.blocked || target?.windowId === undefined || !session
        || ctx.agents.turnBoundaryOf(session).openTurnStartSeq === null
        || this.isDismissed(sessionId, target.windowId)) return
      const access: Access = { windowId: target.windowId, appName: target.appName, finished }
      await Promise.all([...this.viewers].filter(viewer => viewer.sessionId === sessionId && !viewer.signal.aborted)
        .map(viewer => this.admit(viewer, access)))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      for (const viewer of this.viewers) {
        if (viewer.sessionId !== session.id) continue
        for (const capture of viewer.windows) {
          if (capture.state.status === 'failed' || capture.idleUntil === 'on-ready') continue
          this.setOverlayTarget(capture, undefined)
          this.expireAfter(capture, this.config.turnEndTimeoutMs)
          this.excludeFromLookups(capture)
        }
      }
    })
    ctx.on('agent/disposed', ({ agent }) => { this.retireWhere(id => id === agent.id) })
    ctx.inject(['cuaPreviewPreference'], (scope) => {
      const preference = scope.cuaPreviewPreference
      const follow = (): void => {
        this.blocked = preference.blocked.get()
        if (this.blocked) this.retireWhere(() => true)
      }
      scope.effect(() => preference.register())
      scope.effect(() => preference.onChange(follow))
      scope.effect(() => () => { this.blocked = false })
      follow()
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      for (const viewer of this.viewers) viewer.wake?.()
      await Promise.all([
        ...Array.from(this.captures.values(), capture => this.close(capture)),
        ...Array.from(this.viewers, viewer => viewer.admission),
      ])
    })
  }

  private isDismissed(sessionId: SessionId, windowId: string): boolean {
    return this.dismissed.get(sessionId)?.has(windowId) ?? false
  }

  private rememberDismissal(sessionId: SessionId, windowId: string): void {
    let windows = this.dismissed.get(sessionId)
    if (!windows) {
      windows = new Set()
      this.dismissed.set(sessionId, windows)
    }
    windows.add(windowId)
  }

  private changed(capture: Capture, state: AppCastState): void {
    capture.state = state
    capture.viewer.dirty = true
    capture.viewer.wake?.()
  }

  private admit(viewer: Viewer, event: Access | Capture): Promise<void> {
    // The operation can finish while its document lookup is still queued.
    if (viewer.pending.has(event)) return viewer.admission
    const output = viewer.companion ?? this.output
    const cancel = new AbortController()
    let expiry: ReturnType<typeof setTimeout> | undefined
    let expiresAt = Infinity
    const finished = 'finished' in event ? event.finished : undefined
    const idleDeadline = finished?.then(() => {
      if (viewer.pending.has(event)) expiry = setTimeout(() => { cancel.abort() }, this.config.idleTimeoutMs)
      expiresAt = performance.now() + this.config.idleTimeoutMs
      return expiresAt
    })
    const streaming = viewer.windows.find(capture => capture.windowId === event.windowId && capture.state.status === 'streaming')
    if (streaming) {
      this.trackActivity(streaming, idleDeadline)
      if (!viewer.pending.size) {
        this.markVisited(streaming, event.appName)
        this.setOverlayTarget(streaming, event.windowId)
        return Promise.resolve()
      }
    }
    viewer.pending.set(event, { documents: new Set(), cancel })
    const retrySignal = 'lifetime' in event ? event.lifetime.signal : undefined
    const signal = AbortSignal.any([viewer.signal, cancel.signal, ...retrySignal ? [retrySignal] : []])
    const current = (): boolean => !signal.aborted
      && performance.now() < expiresAt
    // Apply visits in access order for eviction. A known document already owns its activity and idle deadline.
    viewer.admission = viewer.admission.then(async () => {
      try {
        if (!current() || this.isDismissed(viewer.sessionId, event.windowId)) return
        if (streaming && !streaming.lifetime.signal.aborted && streaming.state.status === 'streaming') {
          if (!viewer.pending.get(event)?.documents.has(streaming.windowId)) {
            this.markVisited(streaming, event.appName)
            this.setOverlayTarget(streaming, event.windowId)
          }
          return
        }
        const windowId = await output.resolveWindow(event.windowId, signal)
        if (!current()) return
        if (windowId !== event.windowId) {
          const failed = viewer.windows.find(item => item.windowId === event.windowId && item.state.status === 'failed')
          if (failed) this.retire(failed)
        }
        if (windowId !== null) this.visit(viewer, event, windowId, idleDeadline)
      } catch (error) {
        if (current()) this.visit(viewer, event, event.windowId, idleDeadline, failureOf(error))
      } finally {
        clearTimeout(expiry)
        viewer.pending.delete(event)
        await output.closeIfIdle()
      }
    }).catch((error: unknown) => { this.owner.logger.warn(error) })
    return viewer.admission
  }

  private visit(viewer: Viewer, event: Access | Capture, windowId: string,
    idleDeadline: Promise<number> | undefined, failure?: AppCastError): void {
    const { appName } = event
    let capture = viewer.windows.find(item => item.windowId === windowId)
    if (failure?.code === 'window-not-found') {
      if (capture) this.retire(capture)
      return
    }
    if (viewer.pending.get(event)?.documents.has(windowId) || this.isDismissed(viewer.sessionId, windowId)) return
    let slot = viewer.windows.length
    if (capture?.state.status === 'failed') {
      slot = viewer.windows.indexOf(capture)
      this.retire(capture)
      capture = undefined
    }
    if (!capture) {
      if (!viewer.companion && slot >= this.config.maxWindowsPerSession) {
        const evicted = this.oldest(viewer.windows)
        slot = viewer.windows.indexOf(evicted)
        this.retire(evicted)
      }
      const id = brandString<AppCastId>(randomUUID())
      capture = { id, viewer, appName, windowId, visit: ++viewer.sequence, lifetime: new AbortController(), pending: 0,
        idleUntil: 0, state: { id, active: !!idleDeadline, status: 'starting' }, work: Promise.resolve(),
        overlays: new Map() }
      viewer.windows.splice(slot, 0, capture)
      this.captures.set(id, capture)
      const owned = capture
      if (failure) this.failure(owned, failure)
      else capture.work = this.start(capture).catch((error: unknown) => {
        this.failure(owned, error)
      })
    } else this.markVisited(capture, appName)
    if (!failure) this.setOverlayTarget(capture, event.windowId)
    this.trackActivity(capture, idleDeadline)
  }

  private oldest(windows: Capture[]): Capture {
    return windows.reduce((oldest, next) => {
      if (!!oldest.pending !== !!next.pending) return oldest.pending ? next : oldest
      return oldest.visit < next.visit ? oldest : next
    })
  }

  /** Keep lookups already in flight from revisiting or reopening the capture's document. */
  private excludeFromLookups(capture: Capture): void {
    for (const { documents } of capture.viewer.pending.values()) documents.add(capture.windowId)
  }

  private markVisited(capture: Capture, appName: string): void {
    capture.visit = ++capture.viewer.sequence
    if (capture.appName === appName) return
    capture.appName = appName
    if (capture.state.window) this.changed(capture, { ...capture.state, window: { ...capture.state.window, appName } })
  }

  private trackActivity(capture: Capture, idleDeadline: Promise<number> | undefined): void {
    clearTimeout(capture.idleTimer)
    delete capture.idleTimer
    if (idleDeadline) capture.pending++
    else capture.idleUntil = 'on-ready'
    this.changed(capture, { ...capture.state, active: capture.pending > 0 })
    this.scheduleIdle(capture)
    void idleDeadline?.then((deadline) => {
      if (capture.lifetime.signal.aborted) return
      if (capture.idleUntil !== 'on-ready') capture.idleUntil = Math.max(capture.idleUntil, deadline)
      if (--capture.pending > 0) return
      this.changed(capture, { ...capture.state, active: false })
      this.scheduleIdle(capture)
    })
  }

  private scheduleIdle(capture: Capture): void {
    if (capture.idleTimer || capture.state.status === 'failed') return
    if (capture.idleUntil === 'on-ready') {
      if (capture.state.status !== 'streaming') return
      capture.idleUntil = performance.now() + this.config.idleTimeoutMs
    }
    if (!capture.pending) {
      this.expireAfter(capture, Math.ceil(capture.idleUntil - performance.now()))
    }
  }

  private expireAfter(capture: Capture, delay: number): void {
    clearTimeout(capture.idleTimer)
    capture.idleTimer = setTimeout(() => { this.retire(capture) }, delay)
  }

  private registerOverlay(source: AppCastOverlaySource): () => void {
    if (this.sources.has(source.key)) throw new AppCastError('capture-failed', 'Duplicate overlay key: ' + source.key)
    this.sources.set(source.key, source)
    for (const capture of this.captures.values()) this.subscribe(capture, source)
    return () => {
      if (this.sources.get(source.key) !== source) return
      this.sources.delete(source.key)
      for (const capture of this.captures.values()) this.unsubscribe(capture, source)
    }
  }

  private setOverlayTarget(capture: Capture, target: string | undefined): void {
    if (target === undefined) delete capture.overlayTarget
    else capture.overlayTarget = target
    this.followOverlay(capture, target)
  }

  private followOverlay(capture: Capture, target: string | undefined): void {
    if (capture.subscribedTarget === target) return
    for (const source of capture.overlays.keys()) this.unsubscribe(capture, source)
    if (target === undefined) delete capture.subscribedTarget
    else {
      capture.subscribedTarget = target
      for (const source of this.sources.values()) this.subscribe(capture, source)
    }
  }

  private subscribe(capture: Capture, source: AppCastOverlaySource): void {
    const windowId = capture.subscribedTarget
    if (windowId === undefined) return
    const slot: OverlaySlot = {}
    capture.overlays.set(source, slot)
    const target = { sessionId: capture.viewer.sessionId, windowId, documentId: capture.windowId }
    try {
      slot.unwatch = source.watch(target, (overlay) => {
        if (capture.overlays.get(source) !== slot) return
        if (overlay) slot.value = { ...overlay, key: source.key, frameRate: this.config.frameRate }
        else delete slot.value
        this.changed(capture, capture.state)
      })
    } catch (error) {
      this.owner.logger.warn(error)
      this.unsubscribe(capture, source)
    }
  }

  private unsubscribe(capture: Capture, source: AppCastOverlaySource): void {
    const slot = capture.overlays.get(source)
    if (!slot) return
    capture.overlays.delete(source)
    if (slot.value) this.changed(capture, capture.state)
    try { slot.unwatch?.() } catch (error) { this.owner.logger.warn(error) }
  }

  private snapshot(capture: Capture): AppCastState {
    const overlays: AppCastOverlay[] = []
    for (const { value } of capture.overlays.values()) if (value) overlays.push(value)
    return overlays.length ? { ...capture.state, overlays } : capture.state
  }

  private start(capture: Capture): Promise<void> {
    const signal = capture.lifetime.signal
    return (capture.viewer.companion ?? this.output).run(capture.id, capture.windowId, signal, {
      ready: (media, window) => {
        this.changed(capture, { ...capture.state, status: 'streaming', media,
          window: { ...window, appName: capture.appName } })
        this.scheduleIdle(capture)
      },
      resize: (width, height) => {
        if (!signal.aborted && capture.state.window) this.changed(capture, { ...capture.state,
          window: { ...capture.state.window, width, height } })
      },
      ended: () => { this.retire(capture) },
    })
  }

  private failure(capture: Capture, error: unknown): void {
    const failure = failureOf(error)
    if (failure.code === 'window-not-found') {
      this.retire(capture)
      return
    }
    this.owner.logger.warn(error)
    if (capture.lifetime.signal.aborted) return
    clearTimeout(capture.idleTimer)
    this.setOverlayTarget(capture, undefined)
    const { media: _closedChannel, ...state } = capture.state
    this.changed(capture, { ...state, status: 'failed',
      failure: { code: failure.code, detail: failure.message } })
  }

  /** Retry one failed capture in place; an unknown id or a healthy capture changes nothing.
   * @param id Opaque capture identifier delivered to this viewer.
   */
  @Remote
  retry(id: AppCastId): void {
    const capture = this.captures.get(id)
    if (capture === undefined || capture.state.status !== 'failed') return
    void this.admit(capture.viewer, capture)
  }

  /** Close every viewer's active capture for that `(windowId, sessionId)` and suppress further previews of it in memory
   * until the plugin restarts; an unknown id changes nothing.
   * @param id Opaque capture identifier delivered to a viewer.
   * @returns Completion after the dismissed streams drain.
   */
  @Remote
  async dismiss(id: AppCastId): Promise<void> {
    const capture = this.captures.get(id)
    if (!capture) return
    const { sessionId } = capture.viewer
    const { windowId } = capture
    this.rememberDismissal(sessionId, windowId)
    const matching = [...this.captures.values()].filter(
      item => item.viewer.sessionId === sessionId && item.windowId === windowId,
    )
    await Promise.all(matching.map(item => this.close(item)))
  }

  private retire(capture: Capture): void {
    void this.close(capture)
  }

  private retireWhere(matches: (session: SessionId) => boolean): void {
    for (const viewer of this.viewers) {
      if (matches(viewer.sessionId)) for (const lookup of viewer.pending.values()) lookup.cancel.abort()
    }
    for (const capture of this.captures.values()) if (matches(capture.viewer.sessionId)) this.retire(capture)
  }

  /** Remove a capture from its viewer and stop it. The completion never rejects: `work` already contains failures. */
  private close(capture: Capture): Promise<void> {
    if (capture.closing) return capture.closing
    clearTimeout(capture.idleTimer)
    this.setOverlayTarget(capture, undefined)
    capture.closing = capture.work.finally(() => { this.captures.delete(capture.id) })
    capture.lifetime.abort()
    const index = capture.viewer.windows.indexOf(capture)
    /* v8 ignore else -- a capture leaves its viewer's roster only here, during its first close. */
    if (index >= 0) capture.viewer.windows.splice(index, 1)
    this.changed(capture, capture.state)
    return capture.closing
  }

  /** A hidden capture keeps its own channel and expiry. Unmounting its video pauses native capture. */
  private async presentations(viewer: Viewer, output: DesktopCapture, live: Capture[]): Promise<Map<Capture, Capture>> {
    if (live.length < 2) return new Map(live.map(item => [item, item]))
    // A stop must reach the companion before a surviving child asks for its presentation again.
    const closing = [...this.captures.values()].filter(item => item.viewer === viewer).map(item => item.closing)
    await Promise.all(closing.filter(task => task !== undefined))
    const signal = AbortSignal.any([viewer.signal, ...live.map(item => item.lifetime.signal)])
    const targets = new Map<Capture, Capture>()
    await Promise.all(live.map(async (item) => {
      try {
        const id = await output.resolveWindow(item.windowId, signal)
        targets.set(item, live.find(other => other.windowId === id) ?? item)
      } catch (error) {
        if (!signal.aborted) this.owner.logger.warn(error)
        targets.set(item, item)
      }
    }))
    await output.closeIfIdle()
    return targets
  }

  /** Watch future CUA window accesses in the displayed Session. Each connection owns its capture lifetimes.
   * @param sessionId Session on screen.
   * @param signal Viewer connection or preference lifetime.
   * @returns Complete live window states whenever the viewer's roster changes.
   */
  @Remote({ mode: 'stream' })
  async *events(sessionId: SessionId, signal: AbortSignal): AsyncIterable<AppCastState[]> {
    await this.output.check()
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    const viewer: Viewer = { sessionId, signal: lifetime, windows: [], pending: new Map(),
      ...this.owner.get('cuaCompanionLauncher') && {
        companion: new DesktopCapture(this.owner, this.config, fileURLToPath(new URL('..', import.meta.url))),
      },
      admission: Promise.resolve(), dirty: true, sequence: 0 }
    let targets = new Map<Capture, Capture>()
    const wake = (): void => viewer.wake?.()
    lifetime.addEventListener('abort', wake, { once: true })
    this.viewers.add(viewer)
    try {
      while (!lifetime.aborted) {
        if (viewer.dirty) {
          viewer.dirty = false
          if (!viewer.companion) {
            yield viewer.windows.map(capture => this.snapshot(capture))
            continue
          }
          const live = viewer.windows.filter(item => item.state.status === 'streaming')
          if (targets.size !== live.length || live.some(item => !targets.has(item))) {
            targets = await this.presentations(viewer, viewer.companion, live)
            // Re-read membership after the asynchronous lookups, including any intervening additions or removals.
            viewer.dirty = true
            continue
          }
          const shown = viewer.windows.filter(item => item.state.status === 'failed' || targets.get(item) === item
            || (item.state.status === 'starting' && viewer.windows.length === 1))
          if (shown.length > this.config.maxWindowsPerSession) {
            this.retire(this.oldest(shown))
            continue
          }
          yield shown.map((item) => {
            const group = live.filter(other => targets.get(other) === item)
            const latest = group.reduce((last, next) => last.visit > next.visit ? last : next, item)
            this.followOverlay(item, latest.overlayTarget)
            return { ...this.snapshot(item), active: item.state.active || group.some(other => other.state.active) }
          })
        } else await new Promise<void>((resolve) => { viewer.wake = resolve })
      }
    } finally {
      lifetime.removeEventListener('abort', wake)
      this.viewers.delete(viewer)
      for (const lookup of viewer.pending.values()) lookup.cancel.abort()
      viewer.pending.clear()
      await viewer.admission
      await Promise.all([...this.captures.values()].filter(capture => capture.viewer === viewer).map(capture => this.close(capture)))
    }
  }
}
