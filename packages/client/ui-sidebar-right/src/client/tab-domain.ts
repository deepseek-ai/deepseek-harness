/**
 * Pins resources for the lifetime of a layout record, even off screen. Removing a record aborts its
 * occurrence. Undoing removal creates a new occurrence that may need to fetch again.
 * @see [The Tab domain](../../README.md#the-tab-domain)
 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { LayoutState, PaneId, TabId, TabRecord } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { findTabPane } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SidebarRightTabActions, SidebarRightTabCommands, SidebarRightTabNavigation, SidebarRightTabPlacement } from './contract/slots.ts'
import type { SidebarRightOpenResourceOptions, SidebarRightOpenTabOptions, SidebarRightPlacement } from './service.ts'

/**
 * The navigation face a tab's actions call back into, aimed at the session the
 * tab is in; nothing happens for a session whose store is not adopted.
 */
export interface SidebarRightNavigator {
  /** Open a resource in one session; see `ISidebarRight.openResource`. */
  openResourceIn(sessionId: SessionId, address: string, options?: SidebarRightOpenResourceOptions): void
  /** Open a page type in one session; see `ISidebarRight.openTab`. */
  openTabIn(sessionId: SessionId, kind: string, options?: SidebarRightOpenTabOptions): void
  /** Close a tab of one session. */
  closeIn(sessionId: SessionId, tabId: TabId): void
}

/** `ctx.resources.pin`: hold an address's content open for as long as `signal` lives. */
export type PinResource = (address: string, signal: AbortSignal) => void

/** Identity of one open lifetime; a restored tab receives a new value. */
export type SidebarRightOccurrenceId = Branded<'SidebarRightOccurrenceId'>

/** What one open tab record holds beyond its layout entry. */
export interface TabOccurrence {
  /** Operations of the currently mounted page body. */
  readonly commands: SidebarRightTabCommands

  /** Distinguishes a reopened record from its previous lifetime. */
  readonly id: SidebarRightOccurrenceId
  readonly sessionId: SessionId
  readonly tabId: TabId
  /** Aborted when the record disappears or this package unloads. */
  readonly signal: AbortSignal
  /** The latest navigation aimed at the record; `set` on every `navigate`. */
  readonly navigation: SnapshotStore<SidebarRightTabNavigation>
  /** Whether this tab's initialized body must stay mounted while hidden or off-screen. */
  readonly keepMounted: ObservableSnapshot<boolean>
  /**
   * Keep `keepMounted` true until the returned disposer runs or the occurrence ends.
   * @returns idempotent disposer releasing this hold.
   */
  retain(): () => void
  /** Whether this tab holds unsaved changes, which its chip or floating header marks with a dot. */
  readonly dirty: ObservableSnapshot<boolean>
  /**
   * Keep `dirty` true until the returned disposer runs or the occurrence ends.
   * @returns idempotent disposer releasing this hold.
   */
  markDirty(): () => void
  /** Stable for the occurrence's life, so a body may hold it. */
  readonly tabActions: SidebarRightTabActions
}

/** An occurrence plus what only the domain touches. */
interface Held extends TabOccurrence {
  commands: SidebarRightTabCommands

  readonly controller: AbortController
  /** The docked pane holding the record at the last sync; `undefined` while it floats or before any sync. */
  paneId: PaneId | undefined
  /** Whether the resource model has been asked to hold the address. */
  pinned: boolean
}

/**
 * Publish whether anyone holds one fact about a tab.
 * @param signal - the occurrence's lifetime; its end releases every hold, and later holds do nothing.
 * @returns the published answer, and `hold`, which keeps it `true` until its idempotent disposer runs.
 */
function countHolds(signal: AbortSignal): { readonly held: ObservableSnapshot<boolean>; readonly hold: () => () => void } {
  const held = createSnapshotStore(false)
  let holds = 0
  const hold = (): (() => void) => {
    if (signal.aborted) return () => {}
    holds += 1
    if (holds === 1) held.set(true)
    let active = true
    const release = (): void => {
      if (!active) return
      active = false
      signal.removeEventListener('abort', release)
      holds -= 1
      if (holds === 0) held.set(false)
    }
    signal.addEventListener('abort', release, { once: true })
    return release
  }
  return { held, hold }
}

/** Every session's occurrences. */
export class TabDomain {
  private readonly bySession = new Map<SessionId, Map<TabId, Held>>()

  /**
   * @param navigator - where tab actions go, aimed at the tab's session; the navigation controller.
   * @param pin - `ctx.resources.pin`, called once per occurrence at its first sync.
   */
  constructor(
    private readonly navigator: SidebarRightNavigator,
    private readonly pin: PinResource,
  ) {}

  /**
   * Reconcile one session's occurrences with its committed layout.
   *
   * Called by the seat after every commit, and only then: aborting a vanished
   * record runs the types' cleanup, which writes their stores.
   * @param sessionId - the session whose layout committed.
   * @param layout - that session's layout as committed.
   */
  sync(sessionId: SessionId, layout: LayoutState): void {
    const held = this.session(sessionId)
    for (const [tabId, occurrence] of held) {
      if (layout.tabs[tabId] !== undefined) continue
      held.delete(tabId)
      occurrence.controller.abort()
    }
    for (const tab of Object.values(layout.tabs)) {
      const occurrence = held.get(tab.id) ?? this.hold(sessionId, tab.id, { address: tab.contentId, params: undefined, revision: 0 })
      const pane = findTabPane(layout, tab.id)
      occurrence.paneId = pane.host === 'dock' ? pane.id : undefined
      if (occurrence.pinned) continue
      occurrence.pinned = true
      this.pin(occurrence.navigation.getSnapshot().address, occurrence.signal)
    }
  }

  /**
   * Read an occurrence created by navigation or committed-store reconciliation.
   * @param sessionId - the session the record is in.
   * @param tab - the record being drawn.
   * @returns its occurrence.
   * @throws when the record has not been reconciled or has disappeared.
   */
  occurrence(sessionId: SessionId, tab: Pick<TabRecord, 'id'>): TabOccurrence {
    const occurrence = this.bySession.get(sessionId)?.get(tab.id)
    if (occurrence === undefined) throw new Error(`sidebarRight: tab "${tab.id}" has no committed occurrence in session "${sessionId}"`)
    return occurrence
  }

  /**
   * Record that an `open` settled on a tab.
   *
   * A record the layout has not yet shown the seat gets its occurrence here, so
   * the body's first render already carries the opener's `params`.
   * @param sessionId - the session opened into.
   * @param tabId - the tab the open settled on.
   * @param target - the address, opener's params and effective opening mode.
   */
  navigate(sessionId: SessionId, tabId: TabId, target: Omit<SidebarRightTabNavigation, 'revision'>): void {
    const existing = this.session(sessionId).get(tabId)
    if (existing === undefined) {
      this.hold(sessionId, tabId, { ...target, revision: 1 })
      return
    }
    existing.navigation.set({ ...target, revision: existing.navigation.getSnapshot().revision + 1 })
  }

  /** Abort every occurrence of every session; the package is unloading. */
  dispose(): void {
    for (const held of this.bySession.values()) {
      for (const occurrence of held.values()) occurrence.controller.abort()
    }
    this.bySession.clear()
  }

  private session(sessionId: SessionId): Map<TabId, Held> {
    let held = this.bySession.get(sessionId)
    if (held === undefined) {
      held = new Map()
      this.bySession.set(sessionId, held)
    }
    return held
  }

  private hold(sessionId: SessionId, tabId: TabId, navigation: SidebarRightTabNavigation): Held {
    const controller = new AbortController()
    const bindings = new Map<() => void, SidebarRightTabCommands>()
    const mounting = countHolds(controller.signal)
    const unsaved = countHolds(controller.signal)
    const { navigator } = this
    // Where an open from this tab lands, read at call time because the tab may
    // have been dragged since: `replaceTab: true` names this tab; otherwise the
    // pane holding it, unless the caller named another.
    const place = (placement: SidebarRightTabPlacement): SidebarRightPlacement => ({
      ...placement.replaceTab === true
        ? { replaceTab: tabId }
        : held.paneId === undefined ? {} : { paneId: held.paneId },
      ...placement.paneId === undefined ? {} : { paneId: placement.paneId },
      ...placement.preferNewPane === undefined ? {} : { preferNewPane: placement.preferNewPane },
      ...placement.revealIfOpened === undefined ? {} : { revealIfOpened: placement.revealIfOpened },
      ...placement.openMode === undefined ? {} : { openMode: placement.openMode },
    })
    const held: Held = {
      id: randomUUID() as SidebarRightOccurrenceId,
      sessionId,
      tabId,
      controller,
      commands: {},
      signal: controller.signal,
      navigation: createSnapshotStore(navigation),
      keepMounted: mounting.held,
      retain: mounting.hold,
      dirty: unsaved.held,
      markDirty: unsaved.hold,
      paneId: undefined,
      pinned: false,
      tabActions: {
        bindCommands: (commands) => {
          if (controller.signal.aborted) return () => {}
          const release = (): void => {
            if (!bindings.delete(release)) return
            held.commands = [...bindings.values()].at(-1) ?? {}
            controller.signal.removeEventListener('abort', release)
          }
          bindings.set(release, commands)
          held.commands = commands
          controller.signal.addEventListener('abort', release, { once: true })
          return release
        },
        // An explicit host ignores this tab's pane and never names it for replacement.
        openResource: (address, options = {}) => {
          navigator.openResourceIn(sessionId, address, options.destination === undefined
            ? { ...place(options), params: options.params }
            : { destination: options.destination, params: options.params })
        },
        openTab: (kind, options = {}) => {
          navigator.openTabIn(sessionId, kind, { ...place(options), params: options.params })
        },
        close: () => { navigator.closeIn(sessionId, tabId) },
      },
    }
    this.session(sessionId).set(tabId, held)
    return held
  }
}
