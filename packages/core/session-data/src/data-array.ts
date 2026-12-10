/**
 * Array-backed Session data and its read-only forwarding view.
 * @module @deepseek-ai/dsh-session-data/data-array
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import { needsInheritedSeedMarker, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { CheckSessionLogResult, SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { SESSION_DATA_READONLY, SESSION_DATA_SERVICE_UNAVAILABLE } from './data.ts'
import type {
  ReadonlySessionData, SessionData, SessionDataService, SessionForkOptions, SessionStateEntry, SessionStateKeySelection,
  SessionStateSnapshot,
} from './data.ts'

/**
 * Array-backed Session data holding all array behavior. The `writable` flag
 * alone separates read-only instances (this class) from {@link ArraySessionData}.
 * `flush` and `close` do nothing. The data binds the `sessionData` service it
 * is constructed with, the service that creates it, for its whole lifetime: a
 * service mounted later never adopts the data. State reads go to that service,
 * which holds the data's State Map: after it unloads, its registrations are
 * released and reads serve their last states with `registered: false`.
 */
export class ReadonlyArraySessionData implements ReadonlySessionData {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  /** The `sessionData` service the data was constructed with. */
  readonly #service: SessionDataService
  /** Accepted events; `append` grows them only on writable instances. */
  protected readonly events: SessionEvent[]
  /** Cached immutable full snapshot, reused until the next append. */
  protected eventsSnapshot: readonly SessionEvent[] | undefined
  private view: ReadonlySessionData | undefined

  /**
   * @param log - log from `checkSessionLog`; the data takes ownership of `log.events`.
   * @param service - the `sessionData` service the data binds: the service that creates it.
   */
  constructor(log: CheckSessionLogResult, service: SessionDataService) {
    this.header = log.header
    this.inheritedEventCount = log.inheritedEventCount
    this.events = log.events
    this.#service = service
  }

  /**
   * The bound `sessionData` service. A private field behind a getter keeps the
   * service out of structural comparisons of data, which would otherwise walk
   * into its Cordis proxy.
   */
  protected get service(): SessionDataService {
    return this.#service
  }

  get seq(): SessionLogOffset {
    return SessionLogOffset(this.events.length)
  }

  get isEmpty(): boolean {
    return this.events.length === 0
  }

  /**
   * Transitional synchronous random access for the projection registry only.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Use a Projection state or {@link ReadonlySessionData.readEvents}.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   */
  eventAt(seq: SessionSeq): SessionEvent | undefined {
    return this.events[seq]
  }

  /**
   * Transitional synchronous range read for the projection registry only.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Use a Projection state or {@link ReadonlySessionData.readEvents}.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   */
  snapshotEvents(
    fromSeq: SessionLogOffset = SessionLogOffset(0),
    toSeqExclusive: SessionLogOffset = this.seq,
  ): readonly SessionEvent[] {
    if (fromSeq === 0 && toSeqExclusive === this.events.length) {
      this.eventsSnapshot ??= Object.freeze([...this.events])
      return this.eventsSnapshot
    }
    return Object.freeze(this.events.slice(fromSeq, toSeqExclusive))
  }

  readEvents(
    fromSeq: SessionLogOffset = SessionLogOffset(0),
    toSeqExclusive: SessionLogOffset = this.seq,
  ): Promise<readonly SessionEvent[]> {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    return Promise.resolve(this.snapshotEvents(fromSeq, toSeqExclusive))
  }

  /**
   * Return this data's read-only view: a read-only instance itself, otherwise one cached forwarding view.
   * @returns the same object on every call.
   */
  readonlyView(): ReadonlySessionData {
    if (!this.writable) return this
    return this.view ??= new ReadonlySessionDataView(this)
  }

  getState(key: string): SessionStateEntry<unknown> | undefined {
    return this.service.getState(this, key)
  }

  getStates(keys?: SessionStateKeySelection): SessionStateSnapshot {
    return this.service.getStates(this, keys)
  }

  fork(_childId: SessionId, _options: SessionForkOptions): Promise<SessionData> {
    return Promise.reject(new HarnessError(
      `session "${this.header.id}" array data does not implement fork`,
      SESSION_DATA_SERVICE_UNAVAILABLE,
    ))
  }

  /** Whether this instance accepts `append`; writable subclasses override it to return true. */
  protected get writable(): boolean {
    return false
  }

  /**
   * Add committed events to the in-memory log; see {@link SessionData.append}.
   * @param events - validated, deeply frozen events at the next sequence numbers.
   * @throws `HarnessError` with code {@link SESSION_DATA_READONLY} on a read-only instance.
   */
  append(events: readonly SessionEvent[]): void {
    if (!this.writable) {
      throw new HarnessError(`session "${this.header.id}" data is read-only`, SESSION_DATA_READONLY)
    }
    for (const event of events) this.events.push(event)
    this.eventsSnapshot = undefined
  }

  /** Do nothing: array data owns no write handle; see {@link SessionData.flush}. */
  flush(): Promise<void> {
    return Promise.resolve()
  }

  /** Do nothing: array data owns no write handle; see {@link SessionData.close}. */
  close(): Promise<void> {
    return Promise.resolve()
  }
}

/** View that forwards every read to its source data. */
class ReadonlySessionDataView implements ReadonlySessionData {
  constructor(private readonly source: ReadonlyArraySessionData) {}

  get header(): SessionHeader {
    return this.source.header
  }

  get inheritedEventCount(): SessionLogOffset {
    return this.source.inheritedEventCount
  }

  get seq(): SessionLogOffset {
    return this.source.seq
  }

  get isEmpty(): boolean {
    return this.source.isEmpty
  }

  readEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): Promise<readonly SessionEvent[]> {
    return this.source.readEvents(fromSeq, toSeqExclusive)
  }

  /**
   * Transitional synchronous random access for the projection registry only.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Use a Projection state or {@link ReadonlySessionData.readEvents}.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   */
  eventAt(seq: SessionSeq): SessionEvent | undefined {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    return this.source.eventAt(seq)
  }

  /**
   * Transitional synchronous range read for the projection registry only.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Use a Projection state or {@link ReadonlySessionData.readEvents}.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   */
  snapshotEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): readonly SessionEvent[] {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    return this.source.snapshotEvents(fromSeq, toSeqExclusive)
  }

  getState(key: string): SessionStateEntry<unknown> | undefined {
    return this.source.getState(key)
  }

  getStates(keys?: SessionStateKeySelection): SessionStateSnapshot {
    return this.source.getStates(keys)
  }

  fork(childId: SessionId, options: SessionForkOptions): Promise<SessionData> {
    return this.source.fork(childId, options)
  }
}

/** Writable array-backed {@link SessionData} without a write handle: {@link ReadonlyArraySessionData} with its `writable` flag set. */
export class ArraySessionData extends ReadonlyArraySessionData implements SessionData {
  protected override get writable(): boolean {
    return true
  }
}

/**
 * Append the tagged inherited marker that constructing a fresh fork child would
 * append, so storage can receive the complete child log before the Session exists.
 * Does nothing for an unseeded header or when the event at the inherited cut is already that marker.
 * @param log - log from `checkSessionLog`; `log.events` grows in place.
 */
export function appendInheritedSeedMarker(log: CheckSessionLogResult): void {
  if (!needsInheritedSeedMarker(log.header, log.events, log.inheritedEventCount)) return
  const marker: SessionEvent<'session/end-seed'> = {
    type: 'session/end-seed',
    seq: SessionSeq(log.events.length),
    time: Date.now(),
    data: { inherited: true },
  }
  log.events.push(deepFreeze(marker))
}
