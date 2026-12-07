/**
 * The state registry behind `ctx.sessionProjections`: the registration table
 * of state definitions and, per data view, one cell per key holding the state
 * and the seq of the last event folded into it.
 * @module @deepseek-ai/dsh-session-projection/state
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ZodType } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionSeqCursor } from '@deepseek-ai/dsh-session'
import type { ReadonlySessionData, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

/**
 * A state definition plus its optional persisted form. A registration that
 * carries `stateVersion` is persisted by the projection cache and restored on
 * open; `stateSchema` validates a stored state before it seeds the fold.
 */
export interface SessionStateRegistration<K extends string, S> extends SessionStateDefinition<K, S> {
  /** Non-negative persisted-form version; a registration without it is never persisted. */
  readonly stateVersion?: number
  /** Validates a stored state before it seeds the fold; paired with `stateVersion`. */
  readonly stateSchema?: ZodType<S>
}

/**
 * `HarnessError` code with which `register` refuses to share a key that is
 * live at another `stateVersion`.
 */
export const SESSION_PROJECTION_STATE_VERSION_CONFLICT = 'SESSION_PROJECTION_STATE_VERSION_CONFLICT'

/**
 * `HarnessError` code of a drive asked to fold across a seq the committed log
 * does not hold; the Session log invariant keeps it from firing.
 */
export const SESSION_PROJECTION_LOG_GAP = 'SESSION_PROJECTION_LOG_GAP'

/** Position and registration status of one served state. */
export interface SessionStateMeta {
  /** Seq of the last event folded into the state: the log end for a live key, the frozen point of a released one. */
  readonly seq: SessionSeqCursor
  /** The registration's `stateVersion`; `undefined` when it carries none. */
  readonly stateVersion: number | undefined
  /** Whether a live registration still advances this key; `false` after the final release. */
  readonly registered: boolean
  /**
   * Whether the key's transition threw on the event after {@link seq}. The key then stays at
   * `seq` for this data: its state is the prefix the transition accepted, and no later event
   * reaches it. The thrown value is the read's `error`.
   */
  readonly error: boolean
}

/**
 * One served state and its meta. A caller that treats a failed transition as its own
 * failure throws `error` when it is present; one that reads per key consults `meta.error`.
 */
export interface SessionStateEntry<S> {
  /** The state as the registry holds it; not frozen, treat it as read-only. */
  readonly value: S
  readonly meta: SessionStateMeta
  /** The value the key's transition threw, present exactly when `meta.error` is `true`. */
  readonly error?: unknown
}

/** One read's key selection: an explicit key list or a set, used as given. */
export type SessionStateKeySelection = readonly string[] | ReadonlySet<string>

/** One consistent read of several states of one data view. */
export interface SessionStateSnapshot {
  /** Seq of the last event the live states reflect; -1 for an empty log. */
  readonly asOfSeq: SessionSeqCursor
  /** State per served key. */
  readonly states: Record<string, unknown>
  /** Meta per served key. */
  readonly meta: Record<string, SessionStateMeta>
  /**
   * The value the first served key with `meta.error` threw, present exactly when a served key
   * failed; a caller that treats any failed transition as its own failure throws it.
   */
  readonly error?: unknown
}

/** A reader pinned to one generation; it keeps reading that generation after release. */
export interface SessionStateHandle<S> {
  /**
   * Read the current state of this handle's generation, also after release: the
   * cell advances through the subject's committed events. Do not mutate the value.
   * @param subject - Session or data whose events are folded.
   * @returns the state at the subject's log end.
   */
  stateOf(subject: Session | ReadonlySessionData): S
  /**
   * Create a reader bound to one subject without reading it.
   * @param subject - Session or data the reader folds.
   * @returns a synchronous callback with the same state and failures as `stateOf(subject)`.
   */
  readerFor(subject: Session | ReadonlySessionData): () => S
}

/** One key whose transition threw during an advance, reported once by the drive. */
export interface SessionStateFailure {
  readonly key: string
  /** Seq of the last event the key accepted; the failing event is the one after it. */
  readonly seq: SessionSeqCursor
  readonly error: unknown
}

/** Type-erased registration the registry drives (the registration contract already proved the typed form). */
export interface ErasedStateDefinition {
  key: string
  init(header: SessionHeader, inheritedEventCount: SessionLogOffset): unknown
  apply(state: unknown, event: SessionEvent): unknown
  stateVersion: number | undefined
  stateSchema: ZodType | undefined
}

/** Per-session per-key watermark cell. */
export interface StateCell {
  state: unknown
  /** Seq of the last event `apply` accepted (regardless of change). */
  observedSeq: SessionSeqCursor
  /** Set when `apply` threw on the event after `observedSeq`; the cell then folds nothing more. */
  failure?: { readonly error: unknown }
}

/**
 * One shared definition generation and its per-session cells. After the final
 * release the entry stays in the table as a released predecessor until its key
 * registers again, keeping its definition closures referenced; acquired
 * readers retain it beyond that replacement.
 *
 * `refs` exists because one definition already serves every session — the
 * cells are keyed by each session's data view — while registrants are per-session:
 * an agent preset mounts the same tool package once per agent, so N sessions
 * on one preset register the same key N times. Without a count the first
 * registrant would own the disposer, and its session ending would strip the
 * state from every other live session.
 */
export interface StateEntry {
  readonly def: ErasedStateDefinition
  readonly cells: WeakMap<ReadonlySessionData, StateCell>
  /**
   * Live registrants sharing this generation. `0` marks a released predecessor: the
   * registry no longer advances its cells and serves them frozen, with `registered`
   * false, while a retained handle read can still advance them.
   */
  refs: number
}

/**
 * The registry key of a Session or session data: its data's read-only view.
 * A view passed directly is its own key.
 * @param source - a Session, writable data, or a view.
 * @returns the view the cells are keyed by.
 */
export function viewOf(source: Session | ReadonlySessionData): ReadonlySessionData {
  return 'readonlyView' in source ? source.readonlyView() : source
}

/**
 * Convert a log offset to the inclusive cursor immediately before it.
 * @param offset - a log offset.
 * @returns the cursor of the event before `offset`; -1 for offset 0.
 */
export function cursorBefore(offset: SessionLogOffset): SessionSeqCursor {
  return offset === 0 ? -1 : SessionSeq(offset - 1)
}

/**
 * Narrow one key selection to the set a read loop consults.
 * @param keys - the caller's selection, or `undefined` for every key.
 * @returns the selection as a set, or `undefined` when no selection was given.
 */
function selectedKeys(keys: SessionStateKeySelection | undefined): ReadonlySet<string> | undefined {
  if (keys === undefined) return undefined
  return keys instanceof Set ? keys : new Set<string>(keys)
}

/** The meta of one generation's cell. */
function metaOf(def: ErasedStateDefinition, cell: StateCell, registered: boolean): SessionStateMeta {
  return { seq: cell.observedSeq, stateVersion: def.stateVersion, registered, error: cell.failure !== undefined }
}

/**
 * The registration table and the per-view cells of `ctx.sessionProjections`.
 * Cells build lazily — a key registered after events flowed, or a session
 * older than the registry, folds `init` over the in-memory log on first
 * touch (event or read). A transition that throws stops its key for that
 * data at the event before the throw: the cell keeps the accepted prefix and
 * folds nothing more, while other keys keep advancing; reads report the stop
 * through the entry's `meta`/`error`, and handle reads throw the value.
 * Registrants sharing a key share one generation and are counted. The last
 * release stops advancing the generation; `getState` and `getStates` keep
 * serving each data's existing cell of it frozen, with `registered` false, until
 * the key registers again and the new generation refolds the log; retained
 * handles still fold new events on demand using the original generation.
 */
export class ProjectionStateRegistry {
  /** The key table; `hydrate` and the deprecated `cachedSnapshot` of the same package read and seed its cells directly. */
  readonly entries = new Map<string, StateEntry>()

  /**
   * Retain one registration on `ctx`'s fiber: share the live generation of its
   * key, or start a new one. Conflicts throw synchronously inside the effect.
   * @param ctx - the registrant's context, whose fiber owns the effect.
   * @param registration - key, initial state, transition, and persisted form.
   * @returns the generation retained and the effect disposer releasing it.
   * @throws `HarnessError` with code {@link SESSION_PROJECTION_STATE_VERSION_CONFLICT}, synchronously, when the key is
   *   live at another `stateVersion`.
   */
  retain<K extends string, S>(
    ctx: Context,
    registration: SessionStateRegistration<K, S>,
  ): { entry: StateEntry; dispose: () => Promise<void> } {
    const erased: ErasedStateDefinition = {
      key: registration.key,
      init: (header, inheritedEventCount) => registration.init(header, inheritedEventCount),
      apply: (state, event) => registration.apply(state as S, event),
      stateVersion: registration.stateVersion,
      stateSchema: registration.stateSchema,
    }
    let entry!: StateEntry
    const dispose = ctx.effect(() => {
      const key = erased.key
      const existing = this.entries.get(key)
      if (existing === undefined || existing.refs === 0) {
        entry = { def: erased, cells: new WeakMap(), refs: 1 }
        this.entries.set(key, entry)
      } else {
        if (existing.def.stateVersion !== erased.stateVersion) {
          throw new HarnessError(
            `session projection key ${JSON.stringify(key)} is already registered at stateVersion ${String(existing.def.stateVersion)}; refusing to share it with stateVersion ${String(erased.stateVersion)}`,
            SESSION_PROJECTION_STATE_VERSION_CONFLICT,
          )
        }
        existing.refs += 1
        entry = existing
      }
      return () => {
        entry.refs -= 1
      }
    }, 'ProjectionStateRegistry.retain()')
    return { entry, dispose }
  }

  /**
   * Build the handle of one retained generation.
   * @param entry - the generation the handle reads.
   * @returns the handle.
   */
  handleFor<S>(entry: StateEntry): SessionStateHandle<S> {
    const handle: SessionStateHandle<S> = {
      stateOf: (subject) => {
        const cell = this.cellFor(entry, viewOf(subject))
        if (cell.failure !== undefined) throw cell.failure.error
        return cell.state as S
      },
      readerFor: subject => () => handle.stateOf(subject),
    }
    return handle
  }

  /**
   * Advance every live generation through one committed event in registration
   * order — lazily build or catch up its cell over the log prefix, then apply.
   * A transition that throws stops its key at the event before, records the
   * thrown value, and folds nothing more; the other keys still advance.
   * @param view - the data view whose events are folded.
   * @param event - the committed event every live cell reaches.
   * @returns the keys whose transition threw during this advance, with the seq they stopped at and the thrown values.
   */
  advance(view: ReadonlySessionData, event: SessionEvent): SessionStateFailure[] {
    const failures: SessionStateFailure[] = []
    for (const entry of this.entries.values()) {
      if (entry.refs === 0) continue
      let cell = entry.cells.get(view)
      if (cell?.failure !== undefined) continue
      if (cell === undefined) {
        // Late build mid-stream: fold history before this event (seq = log
        // index, so the prefix slice is exact), then apply this event below.
        cell = this.buildCell(
          entry.def,
          view.header,
          view.inheritedEventCount,
          view.snapshotEvents(SessionLogOffset(0), SessionLogOffset(event.seq)),
        )
        entry.cells.set(view, cell)
      } else {
        this.advanceCell(
          entry.def,
          cell,
          view,
          event.seq === 0 ? -1 : SessionSeq(event.seq - 1),
        )
      }
      try {
        // A stop during the prefix fold leaves this event unapplied too.
        if (cell.failure !== undefined) throw cell.failure.error
        // A read ahead of the drive may have folded this event already; the watermark guards the apply only.
        if (cell.observedSeq < event.seq) {
          cell.state = entry.def.apply(cell.state, event)
          cell.observedSeq = event.seq
        }
      } catch (error: unknown) {
        cell.failure ??= { error }
        failures.push({ key: entry.def.key, seq: cell.observedSeq, error })
      }
    }
    return failures
  }

  /**
   * Read one key's state at the log end: a live generation advances first; a
   * released generation serves its existing cell without advancing.
   * @param view - the data view whose state is read.
   * @param key - the state key.
   * @returns the state and its meta, or `undefined` when the key is not registered or a released generation has no cell for `view`.
   */
  getState(view: ReadonlySessionData, key: string): SessionStateEntry<unknown> | undefined {
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    return this.readEntry(entry, view)
  }

  /**
   * Read every selected key as {@link getState} does.
   * @param view - the data view whose states are read.
   * @param keys - optional key selection; omitted reads every key in the table. A released
   *   generation is served either way, frozen, when it has a cell for `view`.
   * @returns the states and meta per served key at the log end.
   */
  getStates(view: ReadonlySessionData, keys?: SessionStateKeySelection): SessionStateSnapshot {
    const selected = selectedKeys(keys)
    const states: Record<string, unknown> = {}
    const meta: Record<string, SessionStateMeta> = {}
    let failure: StateCell['failure']
    for (const entry of this.entries.values()) {
      if (selected !== undefined && !selected.has(entry.def.key)) continue
      const read = this.readEntry(entry, view)
      if (read === undefined) continue
      states[entry.def.key] = read.value
      meta[entry.def.key] = read.meta
      if (read.meta.error) failure ??= { error: read.error }
    }
    return { asOfSeq: cursorBefore(view.seq), states, meta, ...failure }
  }

  /**
   * Materialize every live generation's cell at the view's current cursor.
   * @param view - the data view whose cells are built or advanced.
   */
  materializeCells(view: ReadonlySessionData): void {
    for (const entry of this.entries.values()) {
      if (entry.refs === 0) continue
      this.cellFor(entry, view)
    }
  }

  /** Read one generation for `view`; see {@link getState}. A released generation is read without advancing. */
  private readEntry(entry: StateEntry, view: ReadonlySessionData): SessionStateEntry<unknown> | undefined {
    const registered = entry.refs > 0
    const cell = registered ? this.cellFor(entry, view) : entry.cells.get(view)
    if (cell === undefined) return undefined
    const meta = metaOf(entry.def, cell, registered)
    return cell.failure === undefined ? { value: cell.state, meta } : { value: cell.state, meta, error: cell.failure.error }
  }

  /** Fold one generation from init over `events`, producing a cell watermarked at the last accepted event. */
  private buildCell(
    def: ErasedStateDefinition,
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
    events: readonly SessionEvent[],
  ): StateCell {
    let state = def.init(header, inheritedEventCount)
    let observedSeq: SessionSeqCursor = -1
    for (const event of events) {
      try {
        state = def.apply(state, event)
      } catch (error: unknown) {
        return { state, observedSeq, failure: { error } }
      }
      observedSeq = event.seq
    }
    return { state, observedSeq }
  }

  /** Read (or lazily build, folding the full in-memory log) one generation's cell. */
  private cellFor(entry: StateEntry, view: ReadonlySessionData): StateCell {
    let cell = entry.cells.get(view)
    if (cell === undefined) {
      cell = this.buildCell(
        entry.def,
        view.header,
        view.inheritedEventCount,
        view.snapshotEvents(),
      )
      entry.cells.set(view, cell)
    } else {
      this.advanceCell(entry.def, cell, view, cursorBefore(view.seq))
    }
    return cell
  }

  /**
   * Advance one existing cell through a contiguous Session prefix; a stopped cell stays where it is.
   * `hydrate` of the same package calls it to let a seeded cell meet the stop its row ends before.
   * @param def - the generation's definition.
   * @param cell - the cell folded in place.
   * @param view - the data view whose events are folded.
   * @param throughSeq - inclusive seq the cell reaches unless a transition throws first.
   */
  advanceCell(
    def: ErasedStateDefinition,
    cell: StateCell,
    view: ReadonlySessionData,
    throughSeq: SessionSeqCursor,
  ): void {
    if (cell.failure !== undefined || cell.observedSeq >= throughSeq) return
    for (let seq = cell.observedSeq + 1; seq <= throughSeq; seq++) {
      const event = view.eventAt(SessionSeq(seq))
      /* v8 ignore next 3 -- throughSeq never exceeds the committed log, whose seqs are contiguous by the Session invariant. */
      if (event === undefined || event.seq !== seq) {
        throw new HarnessError(`session projection ${JSON.stringify(def.key)} cannot advance across missing seq ${String(seq)}`, SESSION_PROJECTION_LOG_GAP)
      }
      try {
        cell.state = def.apply(cell.state, event)
      } catch (error: unknown) {
        cell.failure = { error }
        return
      }
      cell.observedSeq = SessionSeq(seq)
    }
  }
}
