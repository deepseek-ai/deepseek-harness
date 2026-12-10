/**
 * The State Map behind `ctx.sessionData`: the registration table of state
 * definitions and, per data view, one cell per key holding the state and the
 * seq of the last event folded into it.
 * @module @deepseek-ai/dsh-session-data/state
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ZodType } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionSeqCursor } from '@deepseek-ai/dsh-session'
import type {
  ReadonlySessionData,
  SessionStateEntry,
  SessionStateHandle,
  SessionStateKeySelection,
  SessionStateMeta,
  SessionStateRegistration,
  SessionStateSnapshot,
  SessionStoredStateRows,
} from './data.ts'

/**
 * `HarnessError` code with which `register` refuses to share a key that is
 * live at another `stateVersion`.
 */
export const SESSION_STATE_VERSION_CONFLICT = 'SESSION_STATE_VERSION_CONFLICT'

/**
 * `HarnessError` code of a drive asked to fold across a seq the committed log
 * does not hold; the Session log invariant keeps it from firing.
 */
export const SESSION_STATE_LOG_GAP = 'SESSION_STATE_LOG_GAP'

/** One key whose transition threw during an advance, reported once by the service. */
export interface SessionStateFailure {
  readonly key: string
  /** Seq of the last event the key accepted; the failing event is the one after it. */
  readonly seq: SessionSeqCursor
  readonly error: unknown
}

/** Type-erased registration the registry drives (the registration contract already proved the typed form). */
interface ErasedStateDefinition {
  key: string
  init(header: SessionHeader, inheritedEventCount: SessionLogOffset): unknown
  apply(state: unknown, event: SessionEvent): unknown
  stateVersion: number | undefined
  stateSchema: ZodType | undefined
}

/** Per-session per-key watermark cell. */
interface StateCell {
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

/** One stored row its key's live generation accepted: the validated state and the row's seq. */
interface DecodedRow {
  readonly entry: StateEntry
  readonly state: unknown
  readonly seq: SessionSeqCursor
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
 * The registration table and the per-view cells of one `sessionData` service.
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
export class SessionStateRegistry {
  private readonly entries = new Map<string, StateEntry>()

  /**
   * Retain one registration on `ctx`'s fiber: share the live generation of its
   * key, or start a new one. Conflicts throw synchronously inside the effect.
   * @param ctx - the registrant's context, whose fiber owns the effect.
   * @param registration - key, initial state, transition, and persisted form.
   * @returns the generation retained and the effect disposer releasing it.
   * @throws `HarnessError` with code {@link SESSION_STATE_VERSION_CONFLICT}, synchronously, when the key is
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
            `session state key ${JSON.stringify(key)} is already registered at stateVersion ${String(existing.def.stateVersion)}; refusing to share it with stateVersion ${String(erased.stateVersion)}`,
            SESSION_STATE_VERSION_CONFLICT,
          )
        }
        existing.refs += 1
        entry = existing
      }
      return () => {
        entry.refs -= 1
      }
    }, 'sessionData.register()')
    return { entry, dispose }
  }

  /**
   * Build the handle of one retained generation.
   * @param entry - the generation the handle reads.
   * @param dispose - the effect disposer releasing the registration.
   * @returns the handle.
   */
  handleFor<S>(entry: StateEntry, dispose: () => Promise<void>): SessionStateHandle<S> {
    const handle: SessionStateHandle<S> = {
      async dispose() {
        await dispose()
      },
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
          // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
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
   * Decode stored rows through the registration table: a row is served when
   * its key is live, its `ver` equals the generation's `stateVersion`, and its
   * `val` passes the generation's `stateSchema`; any other row is skipped.
   * @param rows - stored rows keyed by state key.
   * @param keys - optional key selection; omitted decodes every row.
   * @returns the decoded states with `asOfSeq` at the lowest served row, or `undefined` when no row decodes.
   */
  decodeCheckpoint(rows: SessionStoredStateRows, keys?: SessionStateKeySelection): SessionStateSnapshot | undefined {
    const states: Record<string, unknown> = {}
    const meta: Record<string, SessionStateMeta> = {}
    let asOfSeq: SessionSeqCursor | undefined
    for (const { entry, state, seq } of this.decodeRows(rows, keys)) {
      states[entry.def.key] = state
      meta[entry.def.key] = { seq, stateVersion: entry.def.stateVersion, registered: true, error: false }
      if (asOfSeq === undefined || seq < asOfSeq) asOfSeq = seq
    }
    return asOfSeq === undefined ? undefined : { asOfSeq, states, meta }
  }

  /**
   * Install the rows {@link decodeCheckpoint} accepts as the starting cells of
   * `data`, then fold each seeded key to the log end to validate its row. A row
   * past the log end, or one whose key already has a cell past the row, is
   * skipped. A row whose key cannot be folded through the log (its transition
   * throws) is discarded, and the key folds from `init` on its first read like
   * a key without a row; a key without a row is not folded here. Nothing
   * throws: a failure met while folding from `init` is reported through that
   * read's meta. The State Map checks only `stateSchema` and `apply`; a
   * definition's own view of the state is its own responsibility, and a view
   * that rejects the restored state fails where it is viewed.
   * @param data - a Session, writable data, or a view; cells are keyed by the data's view, as every read resolves them.
   * @param rows - stored rows keyed by state key.
   */
  restoreFromCheckpoint(data: Session | ReadonlySessionData, rows: SessionStoredStateRows): void {
    const view = viewOf(data)
    const end = cursorBefore(view.seq)
    for (const { entry, state, seq } of this.decodeRows(rows, undefined)) {
      if (seq > end) continue
      const cell = entry.cells.get(view)
      /* v8 ignore next -- providers restore before any read or event builds a cell for the opened data. */
      if (cell !== undefined && cell.observedSeq > seq) continue
      const seededCell: StateCell = { state, observedSeq: seq }
      entry.cells.set(view, seededCell)
      this.advanceCell(entry.def, seededCell, view, end)
      // The stored row does not fold through this log: the key folds from `init` on its first read.
      if (seededCell.failure !== undefined) entry.cells.delete(view)
    }
  }

  /** The selected rows a live generation accepts, in row order; see {@link decodeCheckpoint}. */
  private decodeRows(rows: SessionStoredStateRows, keys: SessionStateKeySelection | undefined): DecodedRow[] {
    const selected = selectedKeys(keys)
    const decoded: DecodedRow[] = []
    for (const [key, row] of Object.entries(rows)) {
      if (selected !== undefined && !selected.has(key)) continue
      const entry = this.entries.get(key)
      if (entry === undefined || entry.refs === 0) continue
      const { stateSchema } = entry.def
      if (stateSchema === undefined || row.ver !== entry.def.stateVersion) continue
      let state: unknown
      try {
        state = stateSchema.parse(row.val)
      } catch {
        // A row the generation's schema rejects is unusable; its key folds from `init`.
        continue
      }
      decoded.push({ entry, state, seq: row.seq })
    }
    return decoded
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
        // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
        view.snapshotEvents(),
      )
      entry.cells.set(view, cell)
    } else {
      this.advanceCell(entry.def, cell, view, cursorBefore(view.seq))
    }
    return cell
  }

  /** Advance one existing cell through a contiguous Session prefix; a stopped cell stays where it is. */
  private advanceCell(
    def: ErasedStateDefinition,
    cell: StateCell,
    view: ReadonlySessionData,
    throughSeq: SessionSeqCursor,
  ): void {
    if (cell.failure !== undefined || cell.observedSeq >= throughSeq) return
    for (let seq = cell.observedSeq + 1; seq <= throughSeq; seq++) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event = view.eventAt(SessionSeq(seq))
      /* v8 ignore next 3 -- throughSeq never exceeds the committed log, whose seqs are contiguous by the Session invariant. */
      if (event === undefined || event.seq !== seq) {
        throw new HarnessError(`session state ${JSON.stringify(def.key)} cannot advance across missing seq ${String(seq)}`, SESSION_STATE_LOG_GAP)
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
