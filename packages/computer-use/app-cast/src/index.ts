/** Session-owned application capture; only control state and receive identities reach the Client. */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-cua'
import type { CursorSurface } from '@deepseek-ai/dsh-cua-animations'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-subprocess'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Config } from './config.ts'
import { DesktopCapture } from './host/desktop-capture.ts'
import { type AppCastError, failureOf } from './host/failure.ts'
import type { AppCastCursor, AppCastId, AppCastState } from './types.ts'

export type * from './types.ts'
export type { Config } from './config.ts'

/** One CUA operation on a window during an open turn. */
interface Access {
  readonly windowId: string
  readonly appName: string
  readonly finished: Promise<unknown>
}
type CursorSource = Context['cuaCursorSurfaces']
interface CursorTarget {
  readonly windowId: string
  readonly offset?: { x: number; y: number }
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
  cursorTarget?: CursorTarget
  unwatch?: () => void
  cursorStream?: AbortController
  cursorWork: Promise<void>
}
interface Viewer {
  readonly sessionId: SessionId
  readonly signal: AbortSignal
  readonly windows: Capture[]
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
  private readonly cursorOutput: DesktopCapture
  private cursors: CursorSource | undefined
  /** The Computer Use preference stops previews; false while no preference is provided. */
  private blocked = false

  /** @param ctx Plugin scope owning every capture. @param config Capture resource limits. */
  constructor(ctx: Context, readonly config: Config) {
    super(ctx, 'appCast')
    this.owner = ctx
    const root = fileURLToPath(new URL('..', import.meta.url))
    this.output = new DesktopCapture(ctx, config, root)
    // A timeout or exit of the optional cursor helper must never terminate a document stream.
    this.cursorOutput = new DesktopCapture(ctx, config, root)
    ctx.inject(['cuaCursorSurfaces'], (scope) => {
      this.cursors = scope.cuaCursorSurfaces
      for (const capture of this.captures.values()) this.watchCursor(capture)
      scope.effect(() => () => {
        this.cursors = undefined
        for (const capture of this.captures.values()) this.watchCursor(capture)
      })
    })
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
          this.targetCursor(capture, undefined)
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
        this.targetCursor(streaming, event)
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
            this.targetCursor(streaming, event)
          }
          return
        }
        const { windowId, offset } = await this.output.resolveWindow(event.windowId, signal)
        if (!current()) return
        if (windowId !== event.windowId) {
          const failed = viewer.windows.find(item => item.windowId === event.windowId && item.state.status === 'failed')
          if (failed) this.retire(failed)
        }
        if (windowId !== null) this.visit(viewer, event, windowId, idleDeadline, offset)
      } catch (error) {
        if (current()) this.visit(viewer, event, event.windowId, idleDeadline, undefined, failureOf(error))
      } finally {
        clearTimeout(expiry)
        viewer.pending.delete(event)
        await this.output.closeIfIdle()
      }
    }).catch((error: unknown) => { this.owner.logger.warn(error) })
    return viewer.admission
  }

  private visit(viewer: Viewer, event: Access | Capture, windowId: string,
    idleDeadline: Promise<number> | undefined, offset?: CursorTarget['offset'], failure?: AppCastError): void {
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
      if (slot >= this.config.maxWindowsPerSession) {
        const evicted = viewer.windows.reduce((oldest, next) => {
          if (!!oldest.pending !== !!next.pending) return oldest.pending ? next : oldest
          return oldest.visit < next.visit ? oldest : next
        })
        slot = viewer.windows.indexOf(evicted)
        this.retire(evicted)
      }
      const id = brandString<AppCastId>(randomUUID())
      capture = { id, viewer, appName, windowId, visit: ++viewer.sequence, lifetime: new AbortController(), pending: 0,
        idleUntil: 0, state: { id, active: !!idleDeadline, status: 'starting' }, work: Promise.resolve(), cursorWork: Promise.resolve() }
      viewer.windows.splice(slot, 0, capture)
      this.captures.set(id, capture)
      const owned = capture
      if (failure) this.failure(owned, failure)
      else capture.work = this.start(capture).catch((error: unknown) => {
        this.failure(owned, error)
      })
    } else this.markVisited(capture, appName)
    if (!failure) {
      if (event.windowId === windowId) this.targetCursor(capture, event)
      else if (offset) this.targetCursor(capture, { windowId: event.windowId, offset })
      else this.targetCursor(capture, undefined)
    }
    this.trackActivity(capture, idleDeadline)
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

  private targetCursor(capture: Capture, target: CursorTarget | undefined): void {
    const current = capture.cursorTarget
    if (current?.windowId === target?.windowId && current?.offset?.x === target?.offset?.x
      && current?.offset?.y === target?.offset?.y) return
    if (target) capture.cursorTarget = { windowId: target.windowId, ...target.offset && { offset: target.offset } }
    else delete capture.cursorTarget
    this.watchCursor(capture)
  }

  private watchCursor(capture: Capture): void {
    capture.unwatch?.()
    delete capture.unwatch
    this.stopCursor(capture)
    const target = capture.cursorTarget
    if (!this.cursors || !target) return
    capture.unwatch = this.cursors.watch(capture.viewer.sessionId, target.windowId, (surface) => {
      this.stopCursor(capture)
      if (surface) this.startCursor(capture, target, surface)
    })
  }

  private stopCursor(capture: Capture): void {
    capture.cursorStream?.abort()
    delete capture.cursorStream
    if (capture.state.cursor) {
      const { cursor: _cursor, ...state } = capture.state
      this.changed(capture, state)
    }
  }

  /** One producer per panel lifetime. Replacing a panel drains its channel before opening the next. */
  private startCursor(capture: Capture, target: CursorTarget, surface: CursorSurface): void {
    const controller = new AbortController()
    capture.cursorStream = controller
    const { signal } = controller
    const show = (rx: AppCastCursor['rx'], width: number, height: number): void => {
      const cursor: AppCastCursor = { rx, ...target.offset && { rect: { ...target.offset, width, height } } }
      this.changed(capture, { ...capture.state, cursor })
    }
    capture.cursorWork = capture.cursorWork.then(async () => {
      if (signal.aborted) return
      try {
        await this.cursorOutput.run(brandString<AppCastId>(randomUUID()), surface.windowId, signal, {
          ready: (media, window) => { show(media.rx, window.width, window.height) },
          resize: (width, height) => {
            if (!signal.aborted && capture.state.cursor) show(capture.state.cursor.rx, width, height)
          },
          ended: () => { controller.abort() },
        }, surface.pid)
      } catch (error) {
        if (!signal.aborted) this.owner.logger.warn(error)
      } finally {
        if (capture.cursorStream === controller) this.stopCursor(capture)
      }
    })
  }

  private start(capture: Capture): Promise<void> {
    const signal = capture.lifetime.signal
    return this.output.run(capture.id, capture.windowId, signal, {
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
    this.targetCursor(capture, undefined)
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
    this.targetCursor(capture, undefined)
    capture.closing = Promise.all([capture.work, capture.cursorWork]).then(() => { this.captures.delete(capture.id) })
    capture.lifetime.abort()
    const index = capture.viewer.windows.indexOf(capture)
    /* v8 ignore else -- a capture leaves its viewer's roster only here, during its first close. */
    if (index >= 0) capture.viewer.windows.splice(index, 1)
    this.changed(capture, capture.state)
    return capture.closing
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
      admission: Promise.resolve(), dirty: true, sequence: 0 }
    const wake = (): void => viewer.wake?.()
    lifetime.addEventListener('abort', wake, { once: true })
    this.viewers.add(viewer)
    try {
      while (!lifetime.aborted) {
        if (viewer.dirty) {
          viewer.dirty = false
          yield viewer.windows.map(capture => capture.state)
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
