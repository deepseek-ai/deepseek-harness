/** One Sidebar view's Session reference, retained bodies and committed mount lifetime. */
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { TabOccurrence } from './tab-domain.ts'
import { keepsTabMounted, type SidebarRightTabRegistry } from './tab-registry.ts'

/** A hidden body requested by navigation before React registers its mount. */
export interface PendingTabMount {
  readonly occurrence: TabOccurrence
  readonly kind: string
  readonly types: SidebarRightTabRegistry
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    sidebarView: unknown
  }
}

/** Owns its reference until retirement finishes or the Sidebar plugin shuts down. */
export class SidebarSessionView {
  /** Session reference released exclusively by this View. */
  readonly reference: SessionReference
  /** Mounted bodies by tab, each with the question whether it must outlive its display. */
  private readonly tabs = new Map<TabId, Set<() => boolean>>()
  private readonly pending = new Map<AbortSignal, () => void>()
  private holds = 0
  private mounts = 0
  private retired = false
  private disposed = false

  /**
   * @param sessionId - Session displayed by this view.
   * @param sessions - allocator for this view's independent reference.
   * @param onDispose - removes this view from the collection's index before reference release.
   * @param onTabRelease - reconsiders retention after a body releases its hold.
   */
  constructor(
    readonly sessionId: SessionId,
    sessions: ISessions,
    private readonly onDispose: (view: SidebarSessionView) => void,
    private readonly onTabRelease: (view: SidebarSessionView) => void,
  ) {
    this.reference = sessions.retain(sessionId, { source: 'sidebarView', facets: { conversation: true } })
    void this.reference.ready.catch((error: unknown) => { console.error('Sidebar Session opening failed:', error) })
  }

  /** Whether a pending mount, a body that must outlive its display, or a caller still needs this view. */
  get hasRetainedTabs(): boolean {
    return this.pending.size > 0 || this.holds > 0 || [...this.tabs.values()].some(asks => [...asks].some(ask => ask()))
  }

  /**
   * Keep this background view rendered until the returned release runs.
   * @returns idempotent release; the last one lets the collection retire an unselected view.
   */
  hold(): () => void {
    if (this.disposed) return () => {}
    this.holds += 1
    let held = true
    return () => {
      if (!held) return
      held = false
      this.holds -= 1
      this.onTabRelease(this)
    }
  }

  /**
   * Keep the view until this occurrence mounts or loses its hidden mount request.
   * @param request - navigation and tab type that require the body.
   * @returns cancellation of this pending mount.
   */
  holdUntilMount(request: PendingTabMount): () => void {
    const { occurrence, kind, types } = request
    const { signal, tabId, navigation } = occurrence
    if (this.tabs.has(tabId) || this.pending.has(signal)) return () => {}
    const release = (): void => {
      if (this.pending.get(signal) !== release) return
      this.pending.delete(signal)
      signal.removeEventListener('abort', release)
      unsubscribeNavigation()
      unsubscribeTypes()
      this.onTabRelease(this)
    }
    const unsubscribeNavigation = navigation.subscribe(() => {
      if (navigation.getSnapshot().openMode !== 'background-eager') release()
    })
    const unsubscribeTypes = types.subscribe(() => {
      if (!keepsTabMounted(types.get(kind), this.sessionId, tabId)) release()
    })
    this.pending.set(signal, release)
    signal.addEventListener('abort', release, { once: true })
    return release
  }

  /**
   * Keep a retired View's reference until its committed roots finish unmounting.
   * @returns cleanup to call once for this root; the final cleanup releases a retired View.
   */
  mount(): () => void {
    this.mounts += 1
    return () => {
      this.mounts -= 1
      if (this.retired && this.mounts === 0) this.dispose()
    }
  }

  /**
   * Hold an initialized body until unmount or occurrence cancellation.
   * @param tabId - initialized body identity.
   * @param signal - occurrence lifetime; closing and undoing a tab creates a new lifetime.
   * @param retained - asked when the view could be dropped; `false` lets it go together with this body.
   * @returns idempotent release of this body's hold.
   */
  readonly retainTab = (tabId: TabId, signal: AbortSignal, retained: () => boolean): (() => void) => {
    if (signal.aborted || this.disposed) return () => {}
    const asks = this.tabs.get(tabId) ?? new Set()
    this.tabs.set(tabId, asks.add(retained))
    this.pending.get(signal)?.()
    let held = true
    const release = (): void => {
      if (!held) return
      held = false
      signal.removeEventListener('abort', release)
      asks.delete(retained)
      if (asks.size === 0) this.tabs.delete(tabId)
      this.onTabRelease(this)
    }
    signal.addEventListener('abort', release, { once: true })
    return release
  }

  /** End a withdrawn view after its existing committed mounts finish. */
  retire(): void {
    this.retired = true
    if (this.mounts === 0) this.dispose()
  }

  /** Release once; plugin shutdown does not wait for remaining React mounts. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.retired = true
    for (const release of this.pending.values()) release()
    this.onDispose(this)
    this.reference.release()
  }
}
