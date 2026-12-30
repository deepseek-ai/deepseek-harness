/**
 * Routes public commands to the visible Session's store and rejects them when it is unavailable. A tab's
 * callbacks stay bound to their original Session after selection changes and do nothing if that store is
 * absent. Off-screen commits still update the Tab domain.
 * @see [State](../../README.md#state)
 */
import { sidebarTargetFromElement, type SidebarRightTarget } from './focus.ts'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { FloatRect, LayoutState, PaneId, TabId, TabOpenMode, TabRecord } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { activeDockPaneId, canSplit, findContentTab, findPaneContentTab, dockPaneIds, findTabPane, getPane } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { BoundActions } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidebarRightNavigationParams, SidebarRightResourceParams, SidebarRightTabParamsFor, SidebarRightTabParamsMap } from './contract/params.ts'
import { contentPrefix, pageAddress } from './contract/seed.ts'
import type { SidebarRightDestination } from './contract/slots.ts'
import { readSidebarLayout } from './persistence.ts'
import type { SidebarSessionViews } from './session-views.ts'
import { keepsTabMounted, type SidebarRightTabClaim, type SidebarRightTabRegistry } from './tab-registry.ts'
import { canCloseTab, findHostContentTab, type SidebarRightState, type SurfaceState } from './stores.ts'
import type { createSidebarRightStore } from './stores.ts'
import { TabDomain, type PinResource } from './tab-domain.ts'
import { SidebarTabInventory } from './tab-inventory.ts'

/** The seat's bound action set. */
export type SurfaceActions = BoundActions<ReturnType<typeof createSidebarRightStore>>

/** One session's store instance as the slot runtime minted it: its actions and its observable snapshot. */
export interface SidebarRightSurfaceStore {
  readonly actions: SurfaceActions
  getSnapshot(): SidebarRightState
  subscribe(listener: () => void): () => void
}

/** One adoption of a session's store; the token a release compares against. */
interface Adoption {
  readonly store: SidebarRightSurfaceStore
  readonly unsubscribe: () => void
}

/** The room rule's verdict for a docked pane, as a seat's docking kit last measured it: whether two working halves would fit. */
type RoomRule = (paneId: PaneId) => boolean

/** Plugin-owned Session state the controller reads; the plugin writes it through the factory's callbacks. */
interface SidebarRightSessions {
  /** Each Session's latest adopted store. */
  readonly adopted: ReadonlyMap<SessionId, Adoption>
  /** Sessions whose store is adopted and accepts tab operations. */
  readonly adoptedSessions: ObservableSnapshot<ReadonlySet<SessionId>>
  /** Holds a Session's view until release or a requested body mount. */
  readonly retainView: SidebarSessionViews['retain']
  /** Each Session's room rule as its seat last reported it; a Session without one has room in every pane. */
  readonly rooms: ReadonlyMap<SessionId, RoomRule>
  /** The Session the plugin names as on screen. */
  readonly onScreen: ObservableSnapshot<SessionId | undefined>
  /** Open tab metadata across saved and adopted Sessions. */
  readonly openTabs: SidebarTabInventory['source']
  /** Each Session's flash source, created on first use and released when the Session is forgotten. */
  readonly flashes: Map<SessionId, SnapshotStore<SidebarRightFlash | undefined>>
}

/**
 * Create the public controller and the plugin-private Session callbacks.
 * Adoption reconciles restored records before any seat renders, then follows commits.
 * @param tabs - registered tab types.
 * @param pin - resource retention for an occurrence's lifetime.
 * @param host - the viewport rule and focus continuity the commands use.
 * @param retainView - holds a Session's view until release or a requested body mount.
 * @returns the controller; store adoption and scope removal; naming the on-screen Session, which answers whether the
 *   name changed; recording a seat's room rule; and reading the layout a Session's seat renders, from its adopted
 *   store's surface or, while that store has none, from the saved layout.
 */
export function createSidebarRightController(tabs: SidebarRightTabRegistry, pin: PinResource, host: SidebarRightHost,
  retainView: SidebarSessionViews['retain']): {
  controller: SidebarRightController
  adopt: (sessionId: SessionId, store: SidebarRightSurfaceStore) => () => void
  forget: (sessionId: SessionId) => void
  show: (sessionId: SessionId | undefined) => boolean
  measure: (sessionId: SessionId, canSplitPane: RoomRule) => void
  recorded: (sessionId: SessionId) => LayoutState | undefined
} {
  const adopted = new Map<SessionId, Adoption>()
  const adoptedSessions = createSnapshotStore<ReadonlySet<SessionId>>(new Set())
  const publishAdopted = (): void => { adoptedSessions.set(new Set(adopted.keys())) }
  const rooms = new Map<SessionId, RoomRule>()
  const onScreen = createSnapshotStore<SessionId | undefined>(undefined)
  const inventory = new SidebarTabInventory()
  const flashes = new Map<SessionId, SnapshotStore<SidebarRightFlash | undefined>>()
  const controller = new SidebarRightController(tabs, pin, host,
    { adopted, adoptedSessions, retainView, rooms, onScreen, openTabs: inventory.source, flashes })
  return {
    controller,
    forget: (sessionId) => {
      inventory.remove(sessionId)
      rooms.delete(sessionId)
      flashes.delete(sessionId)
    },
    show: (sessionId) => {
      const previous = onScreen.getSnapshot()
      if (previous === sessionId) return false
      if (previous !== undefined) {
        const layout = adopted.get(previous)?.store.getSnapshot().bySession[previous]?.layout
        for (const tab of Object.values(layout?.tabs ?? {})) {
          if (keepsTabMounted(tabs.get(tab.kind), previous, tab.id)) continue
          const { navigation } = controller.tabDomain.occurrence(previous, tab)
          const current = navigation.getSnapshot()
          if (current.openMode === 'background-eager') navigation.set({ ...current, openMode: 'background-lazy' })
        }
      }
      onScreen.set(sessionId)
      return true
    },
    measure: (sessionId, canSplitPane) => { rooms.set(sessionId, canSplitPane) },
    recorded: sessionId =>
      (adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId] ?? readSidebarLayout(sessionId))?.layout,
    adopt(sessionId, store) {
      adopted.get(sessionId)?.unsubscribe()
      const sync = (): void => {
        const surface = store.getSnapshot().bySession[sessionId]
        inventory.update(sessionId, Object.values(surface?.layout.tabs ?? {}))
        if (surface !== undefined) controller.tabDomain.sync(sessionId, surface.layout)
      }
      const adoption: Adoption = { store, unsubscribe: store.subscribe(sync) }
      adopted.set(sessionId, adoption)
      sync()
      publishAdopted()
      return () => {
        adoption.unsubscribe()
        if (adopted.get(sessionId) !== adoption) return
        adopted.delete(sessionId)
        publishAdopted()
      }
    },
  }
}

/** What the controller needs from the page around it: the viewport rule and focus continuity. */
export interface SidebarRightHost {
  /**
   * Whether the viewport is narrow enough that an expanded panel is presented fullscreen.
   * @returns the rule's verdict for the frame width the right column last rendered at.
   */
  readonly autoFullscreen: () => boolean
  /**
   * Commit a page operation and focus the pane it selects.
   * @param sessionId - the Session whose page is opening.
   * @param open - the synchronous operation; returns the selected pane, or `undefined` when unchanged.
   */
  readonly openWithFocus: (sessionId: SessionId, open: () => PaneId | undefined) => void
  /**
   * Commit a keyboard/menu close and retain focus on a surviving visible pane.
   * @param sessionId - the Session whose page is closing.
   * @param paneId - the pane whose page is closing.
   * @param close - the synchronous cleanup and removal.
   */
  readonly closeWithFocus: (sessionId: SessionId, paneId: PaneId, close: () => void) => void
}

/** Where an open lands; every field is optional and the defaults are the common case. */
export interface SidebarRightPlacement {
  /** Land a new tab in this pane instead of the active docked one. */
  readonly paneId?: PaneId
  /** Prefer a new pane for new content; use the target pane when splitting is unavailable. */
  readonly preferNewPane?: boolean
  /**
   * Land new content in this tab's place and close it in the same step: a
   * docked tab lends its pane and strip slot; a floating tab is replaced in its
   * panel, and the new tab keeps the panel's pane id, rectangle, and stacking
   * order, takes focus, and leaves the column as it is. Content already open is
   * revealed, and this tab stays open. Where new content lands, it takes
   * precedence over `paneId` and `preferNewPane`. A tab that has closed since
   * is ignored, so the open places as without it.
   */
  readonly replaceTab?: TabId
  /**
   * Resource tabs reveal an existing (kind, contentId) by default; `false`
   * permits duplicates. Pages always deduplicate within the target pane.
   */
  readonly revealIfOpened?: boolean
  /** Defaults to foreground. A live replacement target or explicit destination takes precedence. */
  readonly openMode?: TabOpenMode
}

/** How a caller wants a resource opened. */
export interface SidebarRightOpenResourceOptions extends SidebarRightPlacement {
  /** Name the opening type instead of letting the registry rank claims; its `canOpen` still applies. */
  readonly kind?: string
  /** The resource's navigation parameters, typed by resource type; delivered as `navigation.params`. */
  readonly params?: SidebarRightResourceParams
  /**
   * Settle the resource in this host, matched by Session, claimed kind, and
   * content id. This overrides `paneId`, `preferNewPane`, `replaceTab`,
   * `revealIfOpened`, and `openMode`. All tabs stay open.
   * A copy already in the host is revealed;
   * otherwise one copy from the other host moves there, keeping its tab id and
   * occurrence; otherwise a new tab opens there. `'sidebar'` uses the default
   * docked pane and expands the column; `'float'` uses a new floating panel and
   * leaves the column as it is. Other copies stay open. Omitted, placement
   * follows the fields above.
   */
  readonly destination?: SidebarRightDestination
}

/** Placement and optional reuse of transient tab content. */
export interface SidebarRightOpenContentOptions {
  /** Reuse this content within its Session and tab kind. Omit to open a new instance. */
  readonly key?: string
  /** Host for this open. Defaults to the docked sidebar. */
  readonly destination?: SidebarRightDestination
}

/** How a caller wants a page type opened. */
export interface SidebarRightOpenTabOptions<K extends string = string> extends SidebarRightPlacement {
  /** That kind's navigation parameters, typed by kind; delivered as `navigation.params`. */
  readonly params?: SidebarRightTabParamsFor<K>
}

/** The scheme every resource address carries; anything else is not a resource this face opens. */
const RESOURCE_SCHEME = 'dsh-resource://'

/** A request to highlight the pane holding a revealed tab; `serial` changes on every request, so a repeat restarts the highlight. */
export interface SidebarRightFlash {
  readonly paneId: PaneId
  readonly serial: number
}

/**
 * Synchronous close/replacement hook; resource owners retain any background cleanup. Returning `false` keeps the tab,
 * so its owner can ask the user first and close it later.
 */
export type SidebarRightCloseHandler = (sessionId: SessionId, tab: TabRecord) => void | false

/** The outward right-Sidebar face (`ctx.sidebarRight`). */
export interface ISidebarRight {
  /**
   * The Session on screen, or `undefined` while none is (a global panel fills
   * the main column, or no Session is selected). It changes before React
   * renders the selection or panel change that causes it, so every component
   * rendered in that commit reads the arriving Session, and the commands act on
   * it from that commit's effects: its seat mints its store in the same render.
   * Moves only when the on-screen Session changes; the Session's own store
   * commits are silent.
   */
  readonly mounted: ObservableSnapshot<SessionId | undefined>
  /**
   * Claim a resource, place its tab, and record the navigation.
   *
   * Without `options.kind` the registry ranks the types whose globs and
   * `canOpen` accept the address and the best band wins; with it, that kind's
   * type in force opens the address (its `canOpen` still applies). An address
   * outside `dsh-resource://`, or one no type will open, is a wiring mistake,
   * not a user error, so it throws. A docked tab normally expands the column.
   * A floating panel leaves the column as it is. With either background mode and
   * no live replacement target or explicit destination, opening or reusing
   * a tab preserves the column's expansion and the current focus.
   * `options.destination` selects the host explicitly and takes precedence
   * over the placement fields; the whole open, including a move between hosts,
   * is one recorded intent.
   * @param address - a `dsh-resource://<type>/…` address.
   * @param options - placement or an explicit host, the opening type, and navigation parameters.
   */
  openResource(address: string, options?: SidebarRightOpenResourceOptions): void
  /**
   * Open transient content with its registered tab kind. The visited body stays mounted across Session switches. Reload closes its tab.
   * @param kind - tab kind declaring the content in SidebarRightTabParamsMap.
   * @param content - input delivered to the tab body as navigation parameters.
   * @param options - reuse key and destination host.
   */
  openContent<K extends Extract<keyof SidebarRightTabParamsMap, string>>(
    kind: K, content: SidebarRightTabParamsMap[K], options?: SidebarRightOpenContentOptions,
  ): void
  /**
   * Open a page type by kind: the type in force for it, at the address this
   * package records pages under. A kind nothing registered throws.
   * @param kind - the page type's kind.
   * @param options - placement and that kind's navigation parameters.
   */
  openTab<K extends string>(kind: K, options?: SidebarRightOpenTabOptions<K>): void
  /**
   * Close one tab of the on-screen Session; the sole docked guide remains open.
   * @param tabId - the tab to close.
   */
  close(tabId: TabId): void
  /**
   * Hide a tab: close its floating occurrence, or collapse its docked column.
   * @param tabId - the tab to hide; missing tabs are unchanged.
   */
  hide(tabId: TabId): void
  /**
   * The active tab of the active pane.
   * @returns the record, or `undefined` with no Session on screen.
   */
  active(): TabRecord | undefined
  /**
   * Whether the column is currently showing its panel.
   * @returns `true` while expanded; `false` while collapsed to its rail.
   */
  isExpanded(): boolean
  /** Collapse the column, or expand it and focus its active dock pane. Recorded in the sequence. */
  toggleExpanded(): void
  /**
   * Whether the column is currently expanded in fullscreen mode (explicitly or on a narrow viewport).
   * @returns `true` while showing fullscreen; `false` while collapsed, docked, or without an on-screen surface.
   */
  isFullscreen(): boolean
  /** Expand (if collapsed) and show fullscreen presentation for the on-screen Session. Recorded when changed. */
  enterFullscreen(): void
  /** Leave fullscreen presentation for the on-screen Session; collapsed and docked panels are unchanged. Recorded when changed. */
  exitFullscreen(): void
  /**
   * Focus a tab and the pane holding it, raising a floating one. Recorded.
   * @param tabId - the tab; one that does not exist is left alone.
   * @param options - Reveal a docked tab by expanding its column when requested.
   */
  focus(tabId: TabId, options?: { readonly reveal?: boolean }): void
  /**
   * Split a docked pane to its right and seed the new pane, under the same
   * pane budget and room rule as the strip's split control. Recorded when it
   * splits.
   * @param paneId - the pane to split; defaults to the active docked pane.
   * @returns the new pane's id, or `undefined` when nothing was split: the pane
   *   is missing, floating, or empty, the budget is spent, or two halves would not fit.
   */
  split(paneId?: PaneId): PaneId | undefined
  /**
   * Take a docked tab out into a floating panel. Recorded.
   * @param tabId - the tab; one that is missing or already floating is left alone.
   * @param rect - the panel's rectangle; defaults to the cascade from the last panel.
   */
  float(tabId: TabId, rect?: FloatRect): void
  /**
   * Return a floating panel's tab to the active docked pane. Recorded.
   * @param paneId - the floating pane; one that is missing or docked is left alone.
   */
  dock(paneId: PaneId): void
}

/** Cross-plugin right-Sidebar face (ctx.sidebarRight). */
export class SidebarRightController implements ISidebarRight {
  /** Open tab metadata across saved and adopted Sessions, independent of visible seats. */
  readonly openTabs: SidebarTabInventory['source']
  /** The on-screen Session; see {@link ISidebarRight.mounted}. */
  readonly mounted: ObservableSnapshot<SessionId | undefined>
  private readonly adopted: ReadonlyMap<SessionId, Adoption>
  private readonly rooms: ReadonlyMap<SessionId, RoomRule>
  private readonly closeHandlers = new Map<string, SidebarRightCloseHandler>()
  private readonly flashes: Map<SessionId, SnapshotStore<SidebarRightFlash | undefined>>

  /**
   * Register resource cleanup before explicit removal. Failure or a `false` result preserves the tab and drops the
   * request, including the content that would have replaced the tab.
   * @param kind - tab kind owned by the registering plugin.
   * @param handler - saves any background cleanup before returning and allowing removal, or returns `false`.
   * @returns an effect-scoped unregister callback.
   */
  registerCloseHandler(kind: string, handler: SidebarRightCloseHandler): () => void {
    if (this.closeHandlers.has(kind)) throw new Error(`sidebarRight: close handler already registered for ${kind}`)
    this.closeHandlers.set(kind, handler)
    return () => { if (this.closeHandlers.get(kind) === handler) this.closeHandlers.delete(kind) }
  }

  /**
   * The Tab domain this controller navigates into; synced from each adopted
   * store's commits, read by the seat for each body's owner share.
   */
  readonly tabDomain: TabDomain

  /**
   * @param tabs - the tab-type registry consulted to claim an address.
   * @param pin - `ctx.resources.pin`, which the Tab domain holds addresses with.
   * @param host - the viewport rule and focus continuity the commands use.
   * @param sessions - plugin-owned adopted stores, room rules, on-screen Session, and open tab metadata.
   */
  constructor(
    private readonly tabs: SidebarRightTabRegistry,
    pin: PinResource,
    private readonly host: SidebarRightHost,
    sessions: SidebarRightSessions,
  ) {
    this.adopted = sessions.adopted
    this.rooms = sessions.rooms
    this.mounted = sessions.onScreen
    this.openTabs = sessions.openTabs
    this.flashes = sessions.flashes
    this.adoptedSessions = sessions.adoptedSessions
    this.retainView = sessions.retainView
    this.tabDomain = new TabDomain(this, pin)
  }

  private readonly adoptedSessions: ObservableSnapshot<ReadonlySet<SessionId>>
  private readonly retainView: SidebarSessionViews['retain']

  /**
   * Keep a Session's Sidebar rendered in the background and wait until its store accepts tab operations.
   * Not part of `ISidebarRight`: the Desktop Browser command path.
   * @param sessionId - Session that will operate tabs while the user may be in another Session.
   * @param signal - abandons the wait, releasing the hold.
   * @returns release of the hold. A hidden mount requested for a `keepMounted` tab keeps the view
   *   even if the caller releases it before React commits the body.
   * @throws when the signal aborts before the Session's store is adopted.
   */
  async retain(sessionId: SessionId, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    const release = this.retainView(sessionId)
    if (this.adoptedSessions.getSnapshot().has(sessionId)) return release
    try {
      await new Promise<void>((resolve, reject) => {
        const check = (): void => { if (this.adoptedSessions.getSnapshot().has(sessionId)) { cleanup(); resolve() } }
        const abort = (): void => {
          cleanup()
          reject(signal.reason instanceof Error ? signal.reason :
            /* plain-error: Normalizes non-Error AbortSignal reasons on cancellation. */ new Error('Sidebar retention aborted', { cause: signal.reason }))
        }
        const unsubscribe = this.adoptedSessions.subscribe(check)
        const cleanup = (): void => { unsubscribe(); signal.removeEventListener('abort', abort) }
        signal.addEventListener('abort', abort, { once: true })
        check()
      })
    } catch (error) {
      release()
      throw error
    }
    return release
  }

  /**
   * Read closeable tabs from the clicked pane.
   * @param sessionId - owning Session.
   * @param paneId - clicked pane.
   * @param tabId - anchor tab.
   * @returns closeable ids in display order, or empty sets after the anchor moves or closes.
   */
  menuTabs(sessionId: SessionId, paneId: PaneId, tabId: TabId): { all: readonly TabId[]; right: readonly TabId[]; close: boolean } {
    const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
    const pane = surface?.layout.nodes[paneId]
    if (surface === undefined || pane?.kind !== 'pane' || !pane.tabs.includes(tabId)) return { all: [], right: [], close: false }
    const index = pane.tabs.indexOf(tabId)
    const closeable = (id: TabId) => canCloseTab(surface, id)
    return { close: closeable(tabId), all: pane.tabs.filter(id => id !== tabId && closeable(id)),
      right: pane.tabs.slice(index + 1).filter(closeable) }
  }

  /**
   * Read the committed tabs of a Session so providers can restore their content.
   * @param sessionId - Session whose layout has been adopted.
   * @returns its open records, or an empty list before adoption.
   */
  tabsIn(sessionId: SessionId): readonly TabRecord[] {
    return Object.values(this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]?.layout.tabs ?? {})
  }

  /**
   * Claim a resource, place its tab, and record the navigation.
   * @param address - a `dsh-resource://<type>/…` address.
   * @param options - placement, the opening type, and navigation parameters.
   */
  openResource(address: string, options: SidebarRightOpenResourceOptions = {}): void {
    const { sessionId, actions } = this.require()
    this.placeResource(sessionId, actions, address, options)
  }

  openContent<K extends Extract<keyof SidebarRightTabParamsMap, string>>(
    kind: K, content: SidebarRightTabParamsMap[K], options: SidebarRightOpenContentOptions = {},
  ): void {
    const { sessionId, actions } = this.require()
    const address = `${contentPrefix(kind)}${encodeURIComponent(options.key ?? randomUUID())}`
    this.placeIn(sessionId, actions, this.tabs.claim(address, kind), address, options.destination ?? 'sidebar', content)
  }

  /**
   * Open a page type by kind at the address this package records pages under.
   * @param kind - the page type's kind.
   * @param options - placement and that kind's navigation parameters.
   */
  openTab<K extends string>(kind: K, options: SidebarRightOpenTabOptions<K> = {}): void {
    const { sessionId, actions } = this.require()
    this.placeTab(sessionId, actions, kind, options)
  }

  /**
   * Open a resource in one session, for a tab's own action; nothing happens
   * for a session whose store was never adopted or whose adoption was released.
   * Not part of `ISidebarRight`: the Tab domain's path.
   * @param sessionId - the session the acting tab is in.
   * @param address - a `dsh-resource://<type>/…` address.
   * @param options - placement, the opening type, and navigation parameters.
   */
  openResourceIn(sessionId: SessionId, address: string, options: SidebarRightOpenResourceOptions = {}): void {
    const actions = this.actionsFor(sessionId)
    if (actions !== undefined) this.placeResource(sessionId, actions, address, options)
  }

  /**
   * Open a page type in one session, for a tab's own action; nothing happens
   * for a session whose store was never adopted or whose adoption was released.
   * Not part of `ISidebarRight`: the Tab domain's path.
   * @param sessionId - the session the acting tab is in.
   * @param kind - the page type's kind.
   * @param options - placement and that kind's navigation parameters.
   * @returns the settled tab, or undefined when the Session has no adopted view.
   */
  openTabIn<K extends string>(sessionId: SessionId, kind: K, options: SidebarRightOpenTabOptions<K> = {}): TabId | undefined {
    const actions = this.actionsFor(sessionId)
    return actions === undefined ? undefined : this.placeTab(sessionId, actions, kind, options)
  }

  /**
   * Select a tab of one session within its pane without expanding the column,
   * moving keyboard focus or recording layout history; nothing happens for a
   * missing tab or a session whose store was never adopted or whose adoption was released.
   * Not part of `ISidebarRight`: the Desktop Browser command path.
   * @param sessionId - the session the tab is in.
   * @param tabId - the tab to select.
   */
  selectIn(sessionId: SessionId, tabId: TabId): void {
    const actions = this.actionsFor(sessionId)
    const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
    if (actions === undefined || surface?.layout.tabs[tabId] === undefined) return
    actions.selectTab(sessionId, tabId)
  }

  /**
   * Show a tab of one session as the active page of its docked column, returning it from a floating panel
   * the way the panel's dock control does, and expand or collapse the column in the same layout entry
   * without moving keyboard focus. Nothing happens for a missing tab or a session whose store was never
   * adopted or whose adoption was released.
   * Not part of `ISidebarRight`: the Desktop Browser command path.
   * @param sessionId - the session the tab is in.
   * @param tabId - the tab to show.
   * @param expanded - whether the column shows its panel afterwards.
   */
  dockIn(sessionId: SessionId, tabId: TabId, expanded: boolean): void {
    const actions = this.actionsFor(sessionId)
    const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
    if (actions === undefined || surface?.layout.tabs[tabId] === undefined) return
    actions.dockTabExpanded(sessionId, tabId, expanded)
  }

  /**
   * Check only the Session's layout. A floating tab or the selected tab of an expanded docked pane
   * qualifies even in a retained background Session. For on-screen visibility, also check that
   * `mounted.getSnapshot() === sessionId`.
   * Not part of `ISidebarRight`: the Desktop Browser command path.
   * @param sessionId - the session the tab is in.
   * @param tabId - the tab to read.
   * @returns `false` for a missing tab or a session without an adopted store.
   */
  isShowingIn(sessionId: SessionId, tabId: TabId): boolean {
    const layout = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]?.layout
    if (layout?.tabs[tabId] === undefined) return false
    const pane = findTabPane(layout, tabId)
    return pane.host === 'float' || layout.expanded && pane.activeTabId === tabId
  }

  /**
   * Close a tab of one session, preserving the sole docked guide; nothing happens
   * for a session whose store was never adopted or whose adoption was released.
   * Not part of `ISidebarRight`: the Tab domain's path.
   * @param sessionId - the session the tab is in.
   * @param tabId - the tab to close.
   */
  closeIn(sessionId: SessionId, tabId: TabId): void {
    const actions = this.actionsFor(sessionId)
    const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
    if (actions === undefined || surface === undefined) return
    const tab = surface.layout.tabs[tabId]
    if (tab === undefined || !canCloseTab(surface, tabId)) return
    this.removeAfterCleanup(sessionId, tab, () => { actions.closeTab(sessionId, tabId) })
  }

  private removeAfterCleanup(sessionId: SessionId, tab: TabRecord, commit: () => void): void {
    if (this.closeHandlers.get(tab.kind)?.(sessionId, tab) !== false) commit()
  }

  /** Claim a resource and place it in one session; an address outside the scheme or one no type claims throws. */
  private placeResource(
    sessionId: SessionId,
    actions: SurfaceActions,
    address: string,
    options: SidebarRightOpenResourceOptions,
  ): void {
    if (!address.startsWith(RESOURCE_SCHEME)) {
      throw new Error(`sidebarRight: no registered tab type claims "${address}"`)
    }
    const claim = this.tabs.claim(address, options.kind)
    if (options.destination === undefined) this.place(sessionId, actions, claim, options)
    else this.placeIn(sessionId, actions, claim, address, options.destination, options.params)
  }

  /** Settle a claimed resource in an explicit host: one store intent, no close handler, and a flash only for a reveal. */
  private placeIn(
    sessionId: SessionId,
    actions: SurfaceActions,
    claim: SidebarRightTabClaim,
    address: string,
    destination: SidebarRightDestination,
    params: SidebarRightNavigationParams,
  ): void {
    const layout = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]?.layout
    const revealed = layout === undefined ? undefined : findHostContentTab(layout, destination, claim.contentId, claim.kind)
    actions.openContent(sessionId, { kind: claim.kind, contentId: claim.contentId, title: claim.title, destination },
      (tabId) => { this.tabDomain.navigate(sessionId, tabId, { address, params, openMode: 'foreground' }) })
    if (layout !== undefined && revealed !== undefined) this.flashShowing(sessionId, layout, revealed)
  }

  /** Place a page type in one session at the address pages are recorded under; an unregistered kind throws. */
  private placeTab<K extends string>(
    sessionId: SessionId,
    actions: SurfaceActions,
    kind: K,
    options: SidebarRightOpenTabOptions<K>,
  ): TabId | undefined {
    const definition = this.tabs.get(kind)
    if (definition === undefined) throw new Error(`sidebarRight: no tab type is registered as "${kind}"`)
    const address = definition.multiple === true ? `${pageAddress(kind)}/${randomUUID()}` : pageAddress(kind)
    return this.place(sessionId, actions, { kind, contentId: address, title: definition.title(address) }, options)
  }

  /** The steps both opens share: one store intent, and the navigation record for the tab it settles on. */
  private place(
    sessionId: SessionId,
    actions: SurfaceActions,
    claim: SidebarRightTabClaim,
    placement: SidebarRightPlacement & { readonly params?: SidebarRightNavigationParams },
  ): TabId | undefined {
    const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
    const layout = surface?.layout
    const replaced = placement.replaceTab === undefined ? undefined : layout?.tabs[placement.replaceTab]
    const targetPane = layout === undefined ? undefined : placement.paneId ?? activeDockPaneId(layout)
    const target = targetPane === undefined ? undefined : layout?.nodes[targetPane]
    const openMode = replaced === undefined ? placement.openMode ?? 'foreground' : 'foreground'
    const background = openMode !== 'foreground'
    const preferNewPane = placement.preferNewPane === true
      && !background
      && replaced === undefined
      && layout !== undefined
      && target?.kind === 'pane'
      && target.host === 'dock'
      && target.tabs.length > 0
      && canSplit(layout)
      && dockPaneIds(layout).length < 2
      && this.mounted.getSnapshot() === sessionId
      && this.canSplitPane(sessionId, target.id)
    let opened: TabId | undefined
    const commit = (): void => { actions.openContent(sessionId, {
      kind: claim.kind,
      contentId: claim.contentId,
      title: claim.title,
      ...placement.paneId === undefined ? {} : { paneId: placement.paneId },
      ...preferNewPane ? { preferNewPane: true } : {},
      ...replaced === undefined ? {} : { replaceTab: replaced.id },
      ...placement.revealIfOpened === undefined ? {} : { revealIfOpened: placement.revealIfOpened },
      openMode,
    }, (tabId) => {
      opened = tabId
      this.tabDomain.navigate(sessionId, tabId, { address: claim.contentId, params: placement.params, openMode })
      if (openMode === 'background-eager' && keepsTabMounted(this.tabs.get(claim.kind), sessionId, tabId)) {
        const occurrence = this.tabDomain.occurrence(sessionId, { id: tabId })
        this.retainView(sessionId, { occurrence, kind: claim.kind, types: this.tabs })
      }
    }) }
    // A page is unique per pane: the replaced tab's pane, docked or floating, else the landing pane.
    const pagePane = layout === undefined ? undefined
      : replaced === undefined ? targetPane : findTabPane(layout, replaced.id).id
    const revealed = layout === undefined || pagePane === undefined ? undefined
      : claim.contentId === pageAddress(claim.kind)
        ? findPaneContentTab(layout, pagePane, claim.contentId, claim.kind)
        : placement.revealIfOpened === false ? undefined : findContentTab(layout, claim.contentId, claim.kind)
    // Only new content takes the replaced tab's place; a reveal keeps it open.
    if (replaced === undefined || revealed !== undefined) commit()
    else this.removeAfterCleanup(sessionId, replaced, commit)
    // A reveal focuses the tab where it is.
    if (!background && layout !== undefined && revealed !== undefined) this.flashShowing(sessionId, layout, revealed)
    return opened
  }

  /**
   * The flash requests of one Session's seat: each open that reveals an
   * existing tab names the pane holding it, with a serial that changes on
   * every request.
   * @param sessionId - the Session whose seat draws the highlight.
   * @returns the Session's stable source.
   */
  flashOf(sessionId: SessionId): ObservableSnapshot<SidebarRightFlash | undefined> {
    return this.flashSource(sessionId)
  }

  private flashSource(sessionId: SessionId): SnapshotStore<SidebarRightFlash | undefined> {
    let source = this.flashes.get(sessionId)
    if (source === undefined) {
      source = createSnapshotStore<SidebarRightFlash | undefined>(undefined)
      this.flashes.set(sessionId, source)
    }
    return source
  }

  /**
   * Flash the pane holding a revealed tab only when that tab was already on screen; a reveal that switches
   * tabs or expands the column is its own visible change.
   */
  private flashShowing(sessionId: SessionId, layout: LayoutState, tabId: TabId): void {
    const pane = findTabPane(layout, tabId)
    if (pane.activeTabId === tabId && (pane.host === 'float' || layout.expanded)) this.flash(sessionId, pane.id)
  }

  /** Ask a Session's seat to highlight the pane holding a revealed tab. */
  private flash(sessionId: SessionId, paneId: PaneId): void {
    const source = this.flashSource(sessionId)
    source.set({ paneId, serial: (source.getSnapshot()?.serial ?? 0) + 1 })
  }

  /**
   * Close one tab of the on-screen Session; the sole docked guide remains open.
   * @param tabId - the tab to close.
   */
  close(tabId: TabId): void {
    this.closeIn(this.require().sessionId, tabId)
  }

  /**
   * Hide a tab: close its floating occurrence, or collapse its docked column.
   * @param tabId - the tab to hide; missing tabs are unchanged.
   */
  hide(tabId: TabId): void {
    const layout = this.mountedSurface()?.layout
    if (layout?.tabs[tabId] === undefined) return
    if (findTabPane(layout, tabId).host === 'float') this.close(tabId)
    else if (layout.expanded) this.toggleExpanded()
  }

  /**
   * The active tab of the active pane.
   * @returns the record, or `undefined` without an on-screen surface.
   */
  active(): TabRecord | undefined {
    const layout = this.mountedSurface()?.layout
    if (layout === undefined) return undefined
    const { activeTabId } = getPane(layout, layout.activePaneId)
    return Object.values(layout.tabs).find(tab => tab.id === activeTabId)
  }

  /**
   * Whether the column is currently showing its panel.
   * @returns `true` while expanded; `false` while collapsed or without an on-screen surface.
   */
  isExpanded(): boolean {
    return this.mountedSurface()?.layout.expanded ?? false
  }

  /** Collapse the column, or expand it and focus its active dock pane after rendering. */
  toggleExpanded(): void {
    const { sessionId, actions } = this.require()
    this.host.openWithFocus(sessionId, () => {
      actions.toggleExpanded(sessionId)
      const layout = this.mountedSurface()?.layout
      return layout?.expanded ? activeDockPaneId(layout) : undefined
    })
  }

  /**
   * Whether the column is currently expanded in fullscreen mode (explicitly or on a narrow viewport).
   * @returns `true` while showing fullscreen; `false` while collapsed, docked, or without an on-screen surface.
   */
  isFullscreen(): boolean {
    const surface = this.mountedSurface()
    if (surface === undefined || !surface.layout.expanded) return false
    return this.host.autoFullscreen() || surface.layout.mode === 'fullscreen'
  }

  /** Expand (if collapsed) and show fullscreen presentation for the on-screen Session. Recorded when changed. */
  enterFullscreen(): void {
    const { sessionId, actions } = this.require()
    actions.setFullscreen(sessionId, true, this.host.autoFullscreen())
  }

  /** Leave fullscreen presentation for the on-screen Session; collapsed and docked panels are unchanged. Recorded when changed. */
  exitFullscreen(): void {
    const { sessionId, actions } = this.require()
    actions.setFullscreen(sessionId, false, this.host.autoFullscreen())
  }

  /**
   * Focus a tab and the pane holding it; a missing tab is left alone.
   * @param tabId - the tab to focus.
   * @param options - Reveal a docked tab by expanding its column when requested.
   */
  focus(tabId: TabId, options?: { readonly reveal?: boolean }): void {
    const { sessionId, actions } = this.require()
    if (this.mountedSurface()?.layout.tabs[tabId] === undefined) return
    actions.focusTab(sessionId, tabId, options?.reveal === true)
  }

  /**
   * Capture the page owning current DOM focus; outside focus never uses layout history.
   * @param element - explicit input target, including an embedding iframe; defaults to live document focus.
   * @returns current focused page identity, or undefined outside a visible sidebar page.
   */
  focusedTarget(element: Element | null = document.activeElement): SidebarRightTarget | undefined {
    const screen = this.screen()
    return screen === undefined ? undefined
      : sidebarTargetFromElement(element, screen.sessionId, screen.surface.layout,
        tabId => this.tabDomain.occurrence(screen.sessionId, { id: tabId }))
  }

  /**
   * Choose a focused sidebar pane, or the on-screen Session's active dock pane for an outside open.
   * @param element - live command input target; stale sidebar markup never falls back to another pane.
   * @returns captured target, or undefined without an on-screen surface.
   */
  commandTarget(element: Element | null = document.activeElement): SidebarRightTarget | undefined {
    const focused = this.focusedTarget(element)
    if (focused !== undefined || element?.closest('[data-sidebar-right-session]')) return focused
    const screen = this.screen()
    if (screen === undefined) return undefined
    const { sessionId, surface: { layout } } = screen
    const pane = getPane(layout, activeDockPaneId(layout))
    const tabId = pane.activeTabId
    const held = tabId === undefined ? undefined : this.tabDomain.occurrence(sessionId, { id: tabId })
    return { sessionId, paneId: pane.id, host: pane.host, tabId,
      occurrence: held, navigationRevision: held?.navigation.getSnapshot().revision }
  }

  /**
   * Open from a captured pane using the guide's replacement and floating placement rules.
   * @param kind - registered page kind.
   * @param target - captured live pane and optional page.
   */
  openTabFromTarget(kind: string, target: SidebarRightTarget): void {
    if (!this.isTargetCurrent(target)) return
    const { sessionId, actions } = this.require()
    this.host.openWithFocus(sessionId, () => {
      const tab = target.tabId === undefined ? undefined : this.mountedSurface()?.layout.tabs[target.tabId]
      if (target.host === 'float' && tab?.kind === kind && this.tabs.get(kind)?.multiple !== true) {
        actions.setExpanded(sessionId, true)
        this.focus(tab.id)
        this.flash(sessionId, target.paneId)
      } else {
        const guide = tab?.kind === 'guide' ? tab : undefined
        this.openTab(kind, {
          ...target.host === 'dock' ? { paneId: target.paneId } : {},
          ...guide === undefined ? {} : { replaceTab: guide.id },
        })
        // A reveal leaves the replaced guide open; it closes once it has led somewhere.
        if (guide !== undefined) this.closeIn(sessionId, guide.id)
      }
      return this.mountedSurface()?.layout.activePaneId
    })
  }

  /**
   * Test explicit close eligibility without using the last selected page.
   * @param target - captured focused page.
   * @returns whether this current page can be removed or its sole guide pane collapsed.
   */
  canCloseTarget(target: SidebarRightTarget): boolean {
    return this.isTargetCurrent(target) && target.tabId !== undefined
  }

  /**
   * Remove a captured page through its resource cleanup handler, or collapse the sole docked guide.
   * Cleanup errors propagate and preserve the page.
   * @param target - page captured while resolving the command.
   * @returns closed after removal or collapse, unavailable without a page or when its owner keeps it, or stale after identity changes.
   */
  closeTarget(target: SidebarRightTarget): 'closed' | 'unavailable' | 'stale' {
    if (!this.isTargetCurrent(target)) return 'stale'
    const surface = this.mountedSurface()
    if (surface === undefined || target.tabId === undefined) return 'unavailable'
    const tabId = target.tabId
    const { sessionId, actions } = this.require()
    const removable = canCloseTab(surface, tabId)
    this.host.closeWithFocus(sessionId, target.paneId, () => {
      if (removable) this.close(tabId)
      else actions.setExpanded(sessionId, false)
    })
    return removable && this.mountedSurface()?.layout.tabs[tabId] !== undefined ? 'unavailable' : 'closed'
  }

  /**
   * Check a captured target before acting, including reopened records and intervening navigation.
   * @param target - identity captured while resolving the input.
   * @returns whether the on-screen Session, pane, tab lifetime and navigation still match.
   */
  isTargetCurrent(target: SidebarRightTarget): boolean {
    if (this.mounted.getSnapshot() !== target.sessionId) return false
    const layout = this.mountedSurface()?.layout
    const pane = layout?.nodes[target.paneId]
    if (pane?.kind !== 'pane' || pane.host !== target.host) return false
    if (target.tabId === undefined) return pane.activeTabId === undefined
    if (!pane.tabs.includes(target.tabId) || layout?.tabs[target.tabId] === undefined) return false
    const held = this.tabDomain.occurrence(target.sessionId, { id: target.tabId })
    return held === target.occurrence && !held.signal.aborted
      && held.navigation.getSnapshot().revision === target.navigationRevision
  }

  /**
   * Explain the same geometry and pane-budget rule used by the split control.
   * @param target - captured command or button target.
   * @returns a localizable block discriminator, or undefined when splitting is available.
   */
  splitBlock(target: SidebarRightTarget): 'stale' | 'collapsed' | 'float' | 'empty' | 'budget' | 'width' | undefined {
    const surface = this.mountedSurface()
    if (surface === undefined || !this.isTargetCurrent(target)) return 'stale'
    const { layout } = surface
    if (target.host === 'float') return 'float'
    if (!layout.expanded) return 'collapsed'
    if (getPane(layout, target.paneId).tabs.length === 0) return 'empty'
    if (!canSplit(layout) || dockPaneIds(layout).length >= 2) return 'budget'
    if (!this.canSplitPane(target.sessionId, target.paneId)) return 'width'
    return undefined
  }

  /**
   * Toggle the right panel's display mode through the same action as its chrome button.
   * @param target - captured dock pane; floating and stale targets are unchanged.
   */
  toggleFullscreen(target: SidebarRightTarget): void {
    if (!this.isTargetCurrent(target) || target.host === 'float' || !this.isExpanded()) return
    if (this.isFullscreen()) this.exitFullscreen()
    else this.enterFullscreen()
  }

  /**
   * Split a docked pane to its right when the budget and the room rule allow.
   * @param paneId - the pane to split; defaults to the active docked pane.
   * @returns the new pane's id, or `undefined` when nothing was split.
   */
  split(paneId?: PaneId): PaneId | undefined {
    const { sessionId, actions } = this.require()
    const layout = this.mountedSurface()?.layout
    if (layout === undefined) return undefined
    const target = paneId ?? activeDockPaneId(layout)
    const node = layout.nodes[target]
    if (node === undefined || node.kind !== 'pane' || node.host !== 'dock') return undefined
    if (!canSplit(layout) || dockPaneIds(layout).length >= 2 || !this.canSplitPane(sessionId, target)) return undefined
    let created: PaneId | undefined
    this.host.openWithFocus(sessionId, () => {
      actions.splitPane(sessionId, target, (id) => { created = id })
      return created
    })
    return created
  }

  /**
   * Take a docked tab out into a floating panel; a missing or floating tab is left alone.
   * @param tabId - the tab to float.
   * @param rect - the panel's rectangle; defaults to the cascade from the last panel.
   */
  float(tabId: TabId, rect?: FloatRect): void {
    const { sessionId, actions } = this.require()
    const layout = this.mountedSurface()?.layout
    if (layout === undefined || layout.tabs[tabId] === undefined) return
    if (findTabPane(layout, tabId).host !== 'dock') return
    actions.floatTab(sessionId, tabId, rect)
  }

  /**
   * Return a floating panel's tab to the active docked pane and expand the column; a missing or docked pane is left alone.
   * @param paneId - the floating pane.
   */
  dock(paneId: PaneId): void {
    const { sessionId, actions } = this.require()
    const node = this.mountedSurface()?.layout.nodes[paneId]
    if (node === undefined || node.kind !== 'pane' || node.host !== 'float') return
    actions.unfloatPane(sessionId, paneId)
  }

  /**
   * Step the on-screen Session's surface back one intent.
   *
   * @internal Not part of the product: the sequence is an architectural fact
   * with no user-facing control yet. Kept reachable for tests.
   */
  _undo(): void {
    const { sessionId, actions } = this.require()
    actions.undo(sessionId)
  }

  /**
   * Step the on-screen Session's surface forward one intent.
   *
   * @internal See `_undo`.
   */
  _redo(): void {
    const { sessionId, actions } = this.require()
    actions.redo(sessionId)
  }

  /**
   * The on-screen Session and its committed surface; `undefined` with no Session
   * on screen, before the runtime mints its store, or before its first open.
   */
  private screen(): { readonly sessionId: SessionId; readonly surface: SurfaceState } | undefined {
    const sessionId = this.mounted.getSnapshot()
    if (sessionId === undefined) return undefined
    const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
    return surface === undefined ? undefined : { sessionId, surface }
  }

  /** The on-screen Session's surface; see {@link SidebarRightController.screen}. */
  private mountedSurface(): SurfaceState | undefined {
    return this.screen()?.surface
  }

  /** Whether a Session's docked pane has room for two working halves, as its seat last measured; unmeasured panes do. */
  private canSplitPane(sessionId: SessionId, paneId: PaneId): boolean {
    return this.rooms.get(sessionId)?.(paneId) ?? true
  }

  /**
   * The store actions a tab's own action on `sessionId` runs through: that
   * session's adopted store. `undefined` — nothing to act on — for a session
   * whose store was never minted or whose adoption was released.
   */
  private actionsFor(sessionId: SessionId): SurfaceActions | undefined {
    return this.adopted.get(sessionId)?.store.actions
  }

  private require(): { readonly sessionId: SessionId; readonly actions: SurfaceActions } {
    // Reads answer for the no-session case (there is nothing expanded), but a
    // write has no session to write to. Callers are UI gestures and tool
    // results, both of which belong to a session that is on screen.
    const sessionId = this.mounted.getSnapshot()
    const actions = sessionId === undefined ? undefined : this.actionsFor(sessionId)
    if (sessionId === undefined || actions === undefined) {
      throw new Error('sidebarRight: no session surface is mounted')
    }
    return { sessionId, actions }
  }
}
