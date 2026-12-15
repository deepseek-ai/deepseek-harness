/**
 * Session activities: the `sessionPanelActivities` middleware through which plugins
 * report the work of a Session, holding registered activities and per-Session
 * observed item lists for the Session panel and derived Session island.
 */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionPanelActivityItemsBySession } from './slots.ts'

/** Where one activity item is in its life. */
export type SessionPanelActivityItemStatus =
  /** At work now. */
  | 'running'
  /** Needs human attention, such as approval or review. */
  | 'attention'
  /** Waiting for a trigger, dependency, or turn before running. */
  | 'waiting'
  /** Completed on its own. */
  | 'done'
  /** Ended in a failure. */
  | 'failed'
  /** Stopped or canceled before finishing. */
  | 'canceled'
  /** Idle or not started: it neither runs nor waits to run. */
  | 'inactive'

/** Mutually exclusive activity item action: either expand an inline drawer or navigate elsewhere. */
export type SessionPanelActivityItemAction =
  /** Toggle this activity's entry in `conversation.session.panel.activity.item.content`. */
  | { readonly kind: 'expand' }
  /**
   * Invoke `onClick` and close any open panel overlay; draws a top-right
   * navigation arrow at the row's end unless the activity occupies
   * `conversation.session.panel.activity.item.actions`.
   */
  | { readonly kind: 'goto'; readonly onClick: () => void }

/** Optional usage measures shown at the bottom of an activity item's hover card. */
export interface SessionPanelActivityItemUsage {
  /** Non-negative token count, formatted compactly by the panel (such as "3.3M tok"). */
  readonly tokens?: number | undefined
  /** Total run duration in milliseconds; rendered only for stopped items. */
  readonly durationMs?: number | undefined
}

/**
 * Optional hover-card template overrides for an activity item. The panel lays
 * out `title`, then `state` (item status icon + status label + time), then
 * `description`, then `usage`. Omitted fields fall back to what the item
 * already displays.
 */
export interface SessionPanelActivityItemDetails {
  /** Full title at the top of the hover card; defaults to the item's `text`, or `null` to omit the title. */
  readonly title?: string | null | undefined
  /** Custom status label in the state line; defaults to the localized label of `status`. */
  readonly statusText?: string | undefined
  /** Optional secondary description lines (such as owner, kind, or task summary). */
  readonly description?: readonly string[] | undefined
  /** Optional usage measures (tokens, and duration for stopped items). */
  readonly usage?: SessionPanelActivityItemUsage | undefined
}

/** One item of a Session's activity, such as one background job or one subagent. */
export interface SessionPanelActivityItem {
  /** Identity within its activity, the same for as long as the activity lists the item. */
  readonly id: string
  /** Where the item is in its life. */
  readonly status: SessionPanelActivityItemStatus
  /** Primary one-line text of the item, such as a command, title, or task subject. */
  readonly text: string
  /** Optional image URL (such as a native PNG data URL) rendered as a 16px icon instead of the default status glyph. */
  readonly icon?: string | undefined
  /**
   * Optional trailing time or status-change timestamp for this item:
   * - `number`: epoch ms when the item entered its current `status`; drives
   *   live elapsed time (`running`), compact relative time (`done`, `failed`,
   *   `canceled`), and newest-first ordering.
   * - `string`: literal trailing label shown directly in the row's time slot
   *   (and in the hover card's state line), with no automatic timer.
   * - `null`: explicitly no trailing time; the hub does not synthesize a
   *   fallback timestamp and the panel omits the time slot.
   * - `undefined`: the hub falls back to the moment it first observed this
   *   status so the panel calculates elapsed/relative duration automatically.
   */
  readonly time?: number | string | null | undefined
  /** Optional click behavior: at most one of inline `expand` or navigation `goto`. */
  readonly action?: SessionPanelActivityItemAction | undefined
  /**
   * Optional context-menu target for this item. When provided, right-click,
   * Shift+F10, and the ContextMenu key on the row open the shared context menu
   * for this target.
   */
  readonly contextMenu?: ContextMenuTarget | undefined
  /**
   * Optional stop callback, offered for `running`, `attention`, and `waiting`
   * items. The panel owns the two-press stop confirmation; while a returned
   * Promise stays pending and the item remains active, the row renders the
   * localized stopping label in place of its trailing time (even when no
   * duration would otherwise show), clearing when the Promise settles or the
   * item becomes non-active, and shows a brief failure hint if the callback
   * throws, returns `false`, or rejects.
   */
  readonly onStop?: (() => Promise<boolean> | Promise<void> | boolean | void) | undefined
  /** Optional hover-card template data rendered through `PanelDetails`. */
  readonly details?: SessionPanelActivityItemDetails | undefined
  /**
   * Optional priority weight (defaults to `1` when unspecified) used when
   * total budgeted activity items across the Session panel exceed 10. Sections
   * whose collapsible items have the lowest total weight auto-collapse first.
   */
  readonly weight?: number | undefined
}

/**
 * One activity a plugin reports for Sessions (such as Subagents or Background
 * jobs). It owns its title, panel order, which activity items it lists, and
 * each item's metadata and callbacks. Its Session island icon registers under
 * `id` in `conversation.session.panel.activity.icon`, optional per-item status
 * override or custom glyph in `conversation.session.panel.activity.item.status`,
 * optional hover-card body in `conversation.session.panel.activity.item.details`,
 * optional expanded body in `conversation.session.panel.activity.item.content`,
 * and optional row-end controls in `conversation.session.panel.activity.item.actions`.
 */
export interface SessionPanelActivity {
  /**
   * Unique id of the activity, which also names its activity section in the
   * Session panel and keys its entries in the activity icon, item status, item
   * details, item content, and item actions slots.
   */
  readonly id: string
  /**
   * Name of the activity, such as "Subagents".
   * @returns the name in the active locale.
   */
  readonly title: () => string
  /**
   * Ascending sort order in the Session panel until the reader drags sections
   * into another order. Defaults to `200`.
   */
  readonly order?: number | undefined
  /**
   * Set for work without a number, such as a single process: its island part
   * then shows the icon and title without a count.
   */
  readonly uncounted?: boolean | undefined
  /**
   * Whether ongoing items from this activity appear in the header toggle's
   * Session island. Defaults to `true`.
   */
  readonly showOnIsland?: boolean | undefined
  /**
   * Return an observable snapshot of one Session's activity items. The service
   * calls this once for each Session it holds (a Session whose toggle or panel
   * is mounted) and subscribes to the returned snapshot for as long as the
   * hold and activity last, so an activity keeps data live — such as a roster
   * stream — only while subscribed.
   * @param sessionId - Session whose activity items to observe.
   * @returns an observable snapshot carrying the Session's complete current list of activity items.
   */
  readonly observe: (sessionId: SessionId) => ObservableSnapshot<readonly SessionPanelActivityItem[]>
}

/** The `sessionPanelActivities` service: where plugins report the activities of Sessions. */
export interface SessionPanelActivities {
  /**
   * Register an activity; the caller holds the returned disposer in its own
   * `ctx.effect`, so the activity lives as long as its plugin.
   * @param activity - the activity to report.
   * @returns the idempotent disposer, which also releases the activity's open reports.
   * @throws when an activity with the same id is registered.
   */
  register(activity: SessionPanelActivity): () => void
}

function sameAction(left: SessionPanelActivityItemAction | undefined, right: SessionPanelActivityItemAction | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined || left.kind !== right.kind) return false
  if (left.kind === 'goto' && right.kind === 'goto') return left.onClick === right.onClick
  return true
}

function sameUsage(left: SessionPanelActivityItemUsage | undefined, right: SessionPanelActivityItemUsage | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return left.tokens === right.tokens && left.durationMs === right.durationMs
}

function sameDetails(left: SessionPanelActivityItemDetails | undefined, right: SessionPanelActivityItemDetails | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  if (left.title !== right.title || left.statusText !== right.statusText) return false
  const leftDescription = left.description
  const rightDescription = right.description
  if (leftDescription !== rightDescription) {
    if (leftDescription === undefined || rightDescription === undefined || leftDescription.length !== rightDescription.length) return false
    if (!leftDescription.every((line, index) => line === rightDescription[index])) return false
  }
  return sameUsage(left.usage, right.usage)
}

function sameContextMenu(left: ContextMenuTarget | undefined, right: ContextMenuTarget | undefined): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined || left.kind !== right.kind) return false
  return JSON.stringify(left.value) === JSON.stringify(right.value)
}

function sameItem(left: SessionPanelActivityItem, right: SessionPanelActivityItem): boolean {
  if (left === right) return true
  return left.id === right.id
    && left.status === right.status
    && left.text === right.text
    && left.icon === right.icon
    && left.time === right.time
    && left.weight === right.weight
    && left.onStop === right.onStop
    && sameAction(left.action, right.action)
    && sameContextMenu(left.contextMenu, right.contextMenu)
    && sameDetails(left.details, right.details)
}

/**
 * Whether two activity item lists carry the same items, so an invalidation
 * with an unchanged list repaints nothing.
 * @param left - the list read before.
 * @param right - the list read now.
 * @returns whether both hold equivalent items in the same order.
 */
function sameItems(left: readonly SessionPanelActivityItem[], right: readonly SessionPanelActivityItem[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (!sameItem(left[index] as SessionPanelActivityItem, right[index] as SessionPanelActivityItem)) return false
  }
  return true
}

/** One activity's observed snapshot for one held Session. */
class Observation {
  /** The list last read from the activity's snapshot, with fallback state-change timestamps filled in. */
  items: readonly SessionPanelActivityItem[]
  /** Unsubscribes from the activity's snapshot for this Session. */
  readonly release: () => void
  /** Last observed status and fallback timestamp per item id. */
  private readonly tracked = new Map<string, { readonly status: SessionPanelActivityItemStatus; readonly at: number }>()

  /**
   * Start observing one activity for one held Session.
   * @param activity - the registered activity.
   * @param sessionId - Session the service holds.
   * @param changed - called after the snapshot invalidates with a list that differs from its last.
   */
  constructor(readonly activity: SessionPanelActivity, sessionId: SessionId, changed: () => void) {
    const snapshot = activity.observe(sessionId)
    // Subscribing first starts lazy streams before reading the initial snapshot;
    // callers notify once after storing every new observation, so synchronous
    // invalidations during subscribe are absorbed by the initial read below.
    let initializing = true
    this.release = snapshot.subscribe(() => {
      if (initializing) return
      const next = this.withFallbackTimestamps(snapshot.getSnapshot())
      if (sameItems(this.items, next)) return
      this.items = next
      changed()
    })
    this.items = this.withFallbackTimestamps(snapshot.getSnapshot())
    initializing = false
  }

  /** Stamp a stable fallback numeric `time` on any item whose activity omitted one (`undefined`); preserve explicit `null` and strings. */
  private withFallbackTimestamps(raw: readonly SessionPanelActivityItem[]): readonly SessionPanelActivityItem[] {
    const seen = new Set<string>()
    let needsCopy = false
    for (const item of raw) {
      seen.add(item.id)
      if (item.time === undefined) needsCopy = true
    }
    for (const id of this.tracked.keys()) {
      if (!seen.has(id)) this.tracked.delete(id)
    }
    if (!needsCopy) {
      for (const item of raw) {
        if (typeof item.time === 'number') this.tracked.set(item.id, { status: item.status, at: item.time })
        else this.tracked.delete(item.id)
      }
      return raw
    }
    const now = Date.now()
    return raw.map((item) => {
      if (item.time !== undefined) {
        if (typeof item.time === 'number') this.tracked.set(item.id, { status: item.status, at: item.time })
        else this.tracked.delete(item.id)
        return item
      }
      const previous = this.tracked.get(item.id)
      const at = previous !== undefined && previous.status === item.status ? previous.at : now
      this.tracked.set(item.id, { status: item.status, at })
      return { ...item, time: at }
    })
  }
}

/** One Session whose toggle or panel is mounted, and how many mounted holders watch it. */
interface Held {
  readonly sessionId: SessionId
  refs: number
  /** One observation per registered activity, by activity id, in registration order. */
  readonly observations: Map<string, Observation>
  /** Cached per-activity map for this Session; cleared only when this Session's observations change. */
  itemsCache: ReadonlyMap<string, readonly SessionPanelActivityItem[]> | undefined
}

/**
 * Provider of the `sessionPanelActivities` service and owner of registered
 * activities and per-Session observed item lists. Activities register for as
 * long as their plugin runs and are asked to report a Session only while a
 * toggle or panel holds it.
 */
export class SessionPanelActivityHub implements SessionPanelActivities {
  /** Registered activities in registration order; identity-stable between registrations. */
  readonly registeredActivities: ObservableSnapshot<readonly SessionPanelActivity[]>
  /** Current activity item lists by Session and activity id; identity-stable between changes. */
  readonly items: ObservableSnapshot<SessionPanelActivityItemsBySession>
  private readonly registryListeners = new Set<() => void>()
  private readonly itemListeners = new Set<() => void>()
  /** Registered activities by id, in registration order. */
  private readonly activities = new Map<string, SessionPanelActivity>()
  private readonly held = new Map<string, Held>()
  private activitiesCache: readonly SessionPanelActivity[] = []
  private activitiesDirty = false
  private itemsCache: SessionPanelActivityItemsBySession = new Map()
  private itemsDirty = false
  private disposed = false

  /** Create the activity hub. */
  constructor() {
    this.registeredActivities = {
      getSnapshot: () => this.readActivities(),
      subscribe: (listener) => {
        this.registryListeners.add(listener)
        return () => { this.registryListeners.delete(listener) }
      },
    }
    this.items = {
      getSnapshot: () => this.readItems(),
      subscribe: (listener) => {
        this.itemListeners.add(listener)
        return () => { this.itemListeners.delete(listener) }
      },
    }
  }

  register(activity: SessionPanelActivity): () => void {
    const { id } = activity
    if (this.activities.has(id)) {
      throw /* plain-error: duplicate plugin activity registration is a synchronous programmer invariant violation */ new Error(
        `sessionPanelActivities: activity "${id}" is already registered`,
      )
    }
    this.activities.set(id, activity)
    // An activity that joins while holders are mounted starts its own reports only.
    for (const held of this.held.values()) {
      this.observe(held, activity)
      held.itemsCache = undefined
    }
    this.registryChanged()
    let disposed = false
    return () => {
      if (disposed || this.activities.get(id) !== activity) return
      disposed = true
      this.activities.delete(id)
      for (const held of this.held.values()) {
        held.observations.get(id)?.release()
        held.observations.delete(id)
        held.itemsCache = undefined
      }
      this.registryChanged()
    }
  }

  /**
   * Hold one Session's activity items live while its toggle or panel is
   * mounted. Holds are counted, so several mounted views of one Session share
   * one report per activity, and the last release ends it.
   * @param sessionId - Session whose activities to hold.
   * @returns the idempotent release for this hold.
   */
  hold(sessionId: SessionId): () => void {
    if (this.disposed) return () => {}
    const key = String(sessionId)
    let held = this.held.get(key)
    const isNew = held === undefined
    if (held === undefined) {
      held = { sessionId, refs: 0, observations: new Map(), itemsCache: undefined }
      this.held.set(key, held)
      for (const activity of this.activities.values()) this.observe(held, activity)
    }
    held.refs += 1
    if (isNew) this.dataChanged()
    let released = false
    return () => {
      if (released || this.disposed) return
      released = true
      held.refs -= 1
      if (held.refs > 0) return
      for (const observation of held.observations.values()) observation.release()
      held.observations.clear()
      this.held.delete(key)
      this.dataChanged()
    }
  }

  /** Release every open report and clear listeners. */
  dispose(): void {
    this.disposed = true
    for (const held of this.held.values()) {
      for (const observation of held.observations.values()) observation.release()
      held.observations.clear()
    }
    this.held.clear()
    this.activities.clear()
    this.registryListeners.clear()
    this.itemListeners.clear()
  }

  /** Start one activity's reports for one held Session. */
  private observe(held: Held, activity: SessionPanelActivity): void {
    held.observations.set(activity.id, new Observation(activity, held.sessionId, () => {
      held.itemsCache = undefined
      this.dataChanged()
    }))
  }

  /** Notify roster and item listeners once after an activity joins or leaves. */
  private registryChanged(): void {
    this.activitiesDirty = true
    this.itemsDirty = true
    for (const listener of [...this.registryListeners]) listener()
    for (const listener of [...this.itemListeners]) listener()
  }

  /** Mark the item snapshot stale and notify subscribers. */
  private dataChanged(): void {
    this.itemsDirty = true
    for (const listener of [...this.itemListeners]) listener()
  }

  private readActivities(): readonly SessionPanelActivity[] {
    if (!this.activitiesDirty) return this.activitiesCache
    this.activitiesDirty = false
    this.activitiesCache = [...this.activities.values()]
    return this.activitiesCache
  }

  private readItems(): SessionPanelActivityItemsBySession {
    if (!this.itemsDirty) return this.itemsCache
    this.itemsDirty = false
    const next = new Map<SessionId, ReadonlyMap<string, readonly SessionPanelActivityItem[]>>()
    for (const held of this.held.values()) {
      let byActivity = held.itemsCache
      if (byActivity === undefined) {
        const built = new Map<string, readonly SessionPanelActivityItem[]>()
        for (const [id, observation] of held.observations) built.set(id, observation.items)
        byActivity = built
        held.itemsCache = byActivity
      }
      next.set(held.sessionId, byActivity)
    }
    this.itemsCache = next
    return this.itemsCache
  }
}
