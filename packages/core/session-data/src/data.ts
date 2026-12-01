/**
 * Session data: one Session's header, inherited cut, and event log, and the
 * service that creates and opens it.
 * @module @deepseek-ai/dsh-session-data
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionData: SessionDataService
  }
}

/** Read-only access to one Session's header, inherited cut, and events. */
export interface ReadonlySessionData {
  /** Validated, deeply frozen header. */
  readonly header: SessionHeader
  /** Number of leading events inherited from the fork parent. */
  readonly inheritedEventCount: SessionLogOffset
  /** Sequence number of the next event, equal to the current event count. */
  readonly seq: SessionLogOffset
  /** Events read from storage, excluding in-memory interrupted-turn closers; only data opened for reading has it. */
  readonly persistedEventCount?: SessionLogOffset
  /**
   * Read an immutable snapshot of a half-open event range.
   * @param fromSeq - inclusive start; defaults to 0.
   * @param toSeqExclusive - exclusive end; defaults to {@link seq}.
   * @returns a frozen array of deeply frozen events.
   */
  readEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): Promise<readonly SessionEvent[]>
  /**
   * Transitional synchronous random access for the projection registry only.
   * @param seq - event sequence number.
   * @returns the event, or undefined beyond the log.
   */
  eventAt(seq: SessionSeq): SessionEvent | undefined
  /**
   * Transitional synchronous range read for the projection registry only.
   * @param fromSeq - inclusive start; defaults to 0.
   * @param toSeqExclusive - exclusive end; defaults to {@link seq}.
   * @returns a frozen array; the full-log array is reused until the next append.
   */
  snapshotEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): readonly SessionEvent[]
}

/** Writable Session data: the event log plus the write handle it owns. */
export interface SessionData extends ReadonlySessionData {
  /**
   * Add committed events to the in-memory log. Only `Session.append` calls this, after validation.
   * @param events - validated, deeply frozen events at the next sequence numbers.
   */
  append(events: readonly SessionEvent[]): void
  /** Write appended events that storage has not received; called only before the Session enters the store. */
  flush(): Promise<void>
  /** Release the write handle; idempotent. The view stays readable. */
  close(): Promise<void>
  /**
   * Return this data's read-only view.
   * @returns the same object on every call; it shares the events and sees later appends.
   */
  readonlyView(): ReadonlySessionData
}

/** `HarnessError` code with which a read open rejects a stored log that fails Session validation; `cause` is the validation error. */
export const SESSION_DATA_CORRUPT = 'SESSION_DATA_CORRUPT'

/** `HarnessError` code with which read-only Session data rejects `append`. */
export const SESSION_DATA_READONLY = 'SESSION_DATA_READONLY'

/** Options for {@link SessionDataService.create}. */
export interface SessionDataCreateOptions {
  /** Initial replay or fork events, contiguous from seq 0. */
  readonly seed?: readonly SessionEvent[]
  /** Exact fork-inherited prefix length; required when `header.isSeeded`. */
  readonly inheritedEventCount?: SessionLogOffset
  /** Fork parent: storage receives the complete child log, including the inherited marker, at creation. */
  readonly parentSource?: {
    /** Parent Session identity. */
    readonly sessionId: SessionId
    /** Exclusive parent prefix length within `seed`, excluding read-time repairs. */
    readonly endSeq: SessionLogOffset
  }
  /** Cancellation forwarded to storage. */
  readonly signal?: AbortSignal
}

/** Options for opening stored Session data for writing. */
export interface SessionDataWriteOptions {
  /** Write access: the data owns the stored Session's write handle. */
  readonly mode: 'write'
  /** Cancellation forwarded to storage open, read, and repair write. */
  readonly signal?: AbortSignal
}

/** Options for opening stored Session data for reading. */
export interface SessionDataReadOptions {
  /** Read access: the data is a snapshot taken at open and owns no handle. */
  readonly mode: 'read'
  /** Cancellation forwarded to storage open and read. */
  readonly signal?: AbortSignal
}

/** Service (`ctx.sessionData`) that creates and opens {@link SessionData}. */
export abstract class SessionDataService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionData')
  }

  /**
   * Validate a new Session's header and seed and create its storage.
   * @param header - new header, usually from `buildSessionHeader`.
   * @param options - seed, inherited cut, fork parent, and cancellation.
   * @returns writable data owned by the caller, not yet used to construct a Session.
   * @throws when validation or storage creation fails; nothing is left open.
   */
  abstract create(header: SessionHeader, options?: SessionDataCreateOptions): Promise<SessionData>

  /**
   * Open a stored Session for writing, close an interrupted final turn, and store the closers.
   * @param id - stored Session identity.
   * @param options - access mode and cancellation.
   * @returns writable data owned by the caller.
   * @throws `SessionPersistenceNotFoundError` from `@deepseek-ai/dsh-session-persistence` when no stored
   *   Session has `id` or no persistence backend is mounted; other storage and validation errors unchanged.
   */
  abstract open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  /**
   * Open a stored Session for reading: read its complete log, release the read
   * handle, and close an interrupted final turn in memory without storing the closers.
   * @param id - stored Session identity.
   * @param options - access mode and cancellation.
   * @returns a snapshot taken at open.
   * @throws `SessionPersistenceNotFoundError` as for write opens; `HarnessError` with code
   *   {@link SESSION_DATA_CORRUPT} when the stored log fails Session validation; other storage errors unchanged.
   */
  abstract open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
}
