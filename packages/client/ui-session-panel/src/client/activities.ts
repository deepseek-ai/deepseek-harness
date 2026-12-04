/**
 * Session activities: the `sessionActivities` service through which plugins
 * report the work of a Session, and the Session island the panel's header
 * toggle draws from the work that is ongoing.
 */
import { shallowEqual, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComponentType } from 'react'
import type { SectionSource } from './sections.ts'
import type { SessionIsland, SessionIslandPart } from './slots.ts'

/** Where one activity is in its life. */
export type SessionActivityStatus =
  /** Accepted and waiting for something before it runs. */
  | 'queued'
  /** At work now. */
  | 'running'
  /** Asked to end and still winding down. */
  | 'stopping'
  /** Ended without a failure of its own, by finishing or on request. */
  | 'done'
  /** Ended in a failure. */
  | 'failed'
  /** Idle or not started: it neither runs nor waits to run. */
  | 'inactive'

/** One unit of a Session's work as its source reports it, such as one background job or one subagent. */
export interface SessionActivity {
  /** Identity within its source, the same for as long as the source lists the activity. */
  readonly id: string
  /** Where the activity is in its life. */
  readonly status: SessionActivityStatus
}

/**
 * One kind of work a plugin reports for Sessions. The source owns its icon, its
 * title, which activities it lists, and each one's status; the service owns
 * what the Session island shows of them.
 */
export interface SessionActivitySource {
  /**
   * Unique id of the source. A source whose work a Session panel section lists
   * uses that section's registration id, which puts its island part at the
   * section's place in the reader's order; any other source follows those.
   */
  readonly id: string
  /** Glyph from the shared icon set that stands for the work. */
  readonly icon: ComponentType<IconProps>
  /**
   * Name of the work, such as "Subagents".
   * @returns the name in the active locale.
   */
  readonly title: () => string
  /**
   * Set for work without a number, such as a single process: its island part
   * then shows the icon and title without a count.
   */
  readonly uncounted?: boolean | undefined
  /**
   * Return an observable snapshot of one Session's activities. The service
   * calls this once for each Session it holds (a Session whose header toggle
   * is mounted) and subscribes to the returned snapshot for as long as the
   * hold and source last, so a source keeps data live — such as a roster
   * stream — only while subscribed.
   * @param sessionId - Session whose activities to observe.
   * @returns an observable snapshot carrying the Session's complete current list of activities.
   */
  readonly observe: (sessionId: SessionId) => ObservableSnapshot<readonly SessionActivity[]>
}

/** The `sessionActivities` service: where plugins report the work of Sessions. */
export interface SessionActivities {
  /**
   * Register a source of activities; the caller holds the returned disposer
   * in its own `ctx.effect`, so the source lives as long as its plugin.
   * @param source - the kind of work to report.
   * @returns the idempotent disposer, which also releases the source's open reports.
   * @throws when a source with the same id is registered.
   */
  registerSource(source: SessionActivitySource): () => void
}

/**
 * Whether two activity lists carry the same activities, so an invalidation
 * with an unchanged list repaints nothing.
 * @param left - the list read before.
 * @param right - the list read now.
 * @returns whether both hold the same activities with the same statuses, in the same order.
 */
function sameActivities(left: readonly SessionActivity[], right: readonly SessionActivity[]): boolean {
  return left.length === right.length && left.every((activity, index) => shallowEqual(activity, right[index]))
}

/**
 * Whether two island snapshots show the same work, so a recomputation that
 * changed nothing keeps the published identity.
 * @param left - current snapshot.
 * @param right - recomputed snapshot.
 * @returns whether both carry the same parts for the same Sessions, in the same order.
 */
function sameIsland(left: SessionIsland, right: SessionIsland): boolean {
  if (left.size !== right.size) return false
  for (const [sessionId, parts] of left) {
    const other = right.get(sessionId)
    if (other?.length !== parts.length) return false
    if (!parts.every((part, index) => shallowEqual(part, other[index]))) return false
  }
  return true
}

/**
 * Whether the Session island counts an activity: only work that is ongoing
 * now, which leaves out what waits, what ended, and what is idle.
 * @param activity - one reported activity.
 * @returns whether it runs or winds down.
 */
function isOngoing(activity: SessionActivity): boolean {
  return activity.status === 'running' || activity.status === 'stopping'
}

/** One source's observed snapshot for one held Session. */
class Observation {
  /** The list last read from the source's snapshot. */
  activities: readonly SessionActivity[]
  /** Unsubscribes from the source's snapshot for this Session. */
  readonly release: () => void

  /**
   * Start observing one source for one held Session.
   * @param source - the registered source.
   * @param sessionId - Session the service holds.
   * @param changed - called after the snapshot invalidates with a list that differs from its last.
   */
  constructor(readonly source: SessionActivitySource, sessionId: SessionId, changed: () => void) {
    const snapshot = source.observe(sessionId)
    // Subscribing first starts lazy streams before reading the initial snapshot;
    // callers notify once after storing every new observation, so synchronous
    // invalidations during subscribe are absorbed by the initial read below.
    let initializing = true
    this.release = snapshot.subscribe(() => {
      if (initializing) return
      const next = snapshot.getSnapshot()
      if (sameActivities(this.activities, next)) return
      this.activities = next
      changed()
    })
    this.activities = snapshot.getSnapshot()
    initializing = false
  }

  /**
   * What the Session island shows for this source. A source with nothing
   * ongoing keeps a part that counts zero, so the toggle can show the part leave.
   * @returns the part under the source's id.
   */
  part(): SessionIslandPart {
    const { id, icon, title, uncounted } = this.source
    const ongoing = this.activities.filter(isOngoing).length
    return { id, icon, title: title(), count: uncounted === true && ongoing > 0 ? undefined : ongoing }
  }
}

/** One Session whose toggle is mounted, and how many mounted toggles hold it. */
interface Held {
  readonly sessionId: SessionId
  refs: number
  /** One observation per registered source, by source id, in registration order. */
  readonly observations: Map<string, Observation>
}

/**
 * Provider of the `sessionActivities` service and owner of the Session
 * island's state. Sources register for as long as their plugin runs and are
 * asked to report a Session only while its toggle holds it, so a source's
 * streams follow the toggle rather than the panel.
 */
export class SessionActivityHub implements SessionActivities {
  /** What each held Session's island shows; the snapshot keeps its identity until a part changes. */
  readonly island: ObservableSnapshot<SessionIsland>
  private readonly listeners = new Set<() => void>()
  /** Registered sources by id, in registration order. */
  private readonly sources = new Map<string, SessionActivitySource>()
  private readonly held = new Map<string, Held>()
  private readonly offSections: () => void
  private cache: SessionIsland = new Map()
  private dirty = true
  private disposed = false

  /**
   * Follow the section roster, which orders the island's parts.
   * @param sections - the roster in the reader's order; it also reports locale changes.
   */
  constructor(private readonly sections: SectionSource) {
    this.island = {
      getSnapshot: () => this.read(),
      subscribe: (listener) => {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
    }
    // The roster follows the reader's order and the locale; a locale change
    // also re-reads every title, since a source resolves its own copy per call.
    this.offSections = sections.subscribe(() => { this.changed() })
  }

  registerSource(source: SessionActivitySource): () => void {
    const { id } = source
    if (this.sources.has(id)) throw new Error(`sessionActivities: source "${id}" is already registered`)
    this.sources.set(id, source)
    // A source that joins while toggles are mounted starts its own reports only.
    for (const held of this.held.values()) this.observe(held, source)
    this.changed()
    let disposed = false
    return () => {
      if (disposed || this.sources.get(id) !== source) return
      disposed = true
      this.sources.delete(id)
      for (const held of this.held.values()) {
        held.observations.get(id)?.release()
        held.observations.delete(id)
      }
      this.changed()
    }
  }

  /**
   * Hold one Session's activities live while its toggle is mounted. Holds are
   * counted, so several mounted toggles of one Session share one report per
   * source, and the last release ends it.
   * @param sessionId - Session whose toggle shows the island.
   * @returns the idempotent release for this hold.
   */
  hold(sessionId: SessionId): () => void {
    if (this.disposed) return () => {}
    const key = String(sessionId)
    let held = this.held.get(key)
    if (held === undefined) {
      held = { sessionId, refs: 0, observations: new Map() }
      this.held.set(key, held)
      for (const source of this.sources.values()) this.observe(held, source)
    }
    held.refs += 1
    this.changed()
    let released = false
    return () => {
      if (released || this.disposed) return
      released = true
      held.refs -= 1
      if (held.refs > 0) return
      for (const observation of held.observations.values()) observation.release()
      held.observations.clear()
      this.held.delete(key)
      this.changed()
    }
  }

  /** Release every open report and stop following the roster. */
  dispose(): void {
    this.disposed = true
    this.offSections()
    for (const held of this.held.values()) {
      for (const observation of held.observations.values()) observation.release()
      held.observations.clear()
    }
    this.held.clear()
    this.sources.clear()
    this.listeners.clear()
  }

  /** Start one source's reports for one held Session. */
  private observe(held: Held, source: SessionActivitySource): void {
    held.observations.set(source.id, new Observation(source, held.sessionId, () => { this.changed() }))
  }

  /** Mark the snapshot stale and tell every subscribed toggle to re-read it. */
  private changed(): void {
    this.dirty = true
    for (const listener of [...this.listeners]) listener()
  }

  /** Recompute the island of every held Session, or return the cached snapshot. */
  private read(): SessionIsland {
    if (!this.dirty) return this.cache
    this.dirty = false
    const sections = this.sections.getSnapshot()
    const places = new Map(sections.map((section, index) => [section.id, index]))
    // A source without a section follows the ones that have one; the sort keeps registration order among equals.
    const place = (observation: Observation): number => places.get(observation.source.id) ?? sections.length
    const next = new Map<SessionId, SessionIslandPart[]>()
    for (const { sessionId, observations } of this.held.values()) {
      next.set(sessionId, [...observations.values()]
        .sort((left, right) => place(left) - place(right))
        .map(observation => observation.part()))
    }
    if (!sameIsland(this.cache, next)) this.cache = next
    return this.cache
  }
}
