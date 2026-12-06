/**
 * Session data: one Session's header, inherited cut, and event log, and the
 * service that creates and opens it.
 * @module @deepseek-ai/dsh-session-data
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { buildForkSeed, buildSessionHeader, SessionForkError, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionHeaderMeta, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionData: SessionDataService
  }
}

/**
 * One state derived from a Session log: a key naming the state, the state of
 * the empty log, and a pure transition over committed events. Data evaluates a
 * definition with {@link ReadonlySessionData.evaluateState}, which keeps one
 * incremental fold per definition object.
 */
export interface SessionStateDefinition<K extends string, S> {
  /** Name of the state. */
  readonly key: K
  /**
   * State for the empty log and the Session's immutable metadata.
   * @param header - immutable metadata of the Session.
   * @param inheritedEventCount - exact fork-inherited prefix length.
   * @returns the initial state.
   */
  readonly init: (header: SessionHeader, inheritedEventCount: SessionLogOffset) => S
  /**
   * Pure transition from the state covering all prior events and one committed event to the next state.
   * @param state - the state covering all prior events.
   * @param event - the next committed event.
   * @returns the next state; the same reference when the event does not change it.
   */
  readonly apply: (state: S, event: SessionEvent) => S
}

/**
 * Child header fields a fork caller may set; the fork marks the child as
 * seeded, stamps its creation time, and inherits the source cwd unless `cwd`
 * is provided here. Other fields are never inherited from the source.
 */
export type SessionForkMeta = Pick<SessionHeaderMeta, 'cwd' | 'parentSession' | 'origin' | 'delegationDepth' | 'agentPreset'>

/** Inputs of {@link ReadonlySessionData.fork}. */
export interface SessionForkOptions {
  /** Inclusive fork point: the child inherits events `[0..at]`. */
  readonly at: SessionSeq
  /** Child header fields; omitted `cwd` inherits the source header's cwd. */
  readonly meta?: SessionForkMeta
}

/** Read-only access to one Session's header, inherited cut, and events. */
export interface ReadonlySessionData {
  /** Validated, deeply frozen header. */
  readonly header: SessionHeader
  /** Number of leading events inherited from the fork parent. */
  readonly inheritedEventCount: SessionLogOffset
  /** Sequence number of the next event, equal to the current event count. */
  readonly seq: SessionLogOffset
  /** Whether the data holds no event, that is, {@link seq} is 0. */
  readonly isEmpty: boolean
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
  /**
   * Evaluate one state definition over the committed events at the current log
   * end. The first call for a definition object starts from
   * `definition.init(header, inheritedEventCount)` and applies every committed
   * event in order; later calls with the same object apply only the events
   * appended since. Each data object keeps its own folds, a read-only view
   * shares the folds of the data that created it, and the definition object
   * itself identifies the fold, so no registration is required. This is the
   * interim main read of Session state; registered definitions read by key
   * will sit beside it.
   * @param definition - the state's key, initial state, and transition.
   * @returns the state at the log end as the reference the data holds internally,
   *   which is not frozen; treat it as read-only.
   */
  evaluateState<S>(definition: SessionStateDefinition<string, S>): S
  /**
   * Create writable child data whose log inherits events `[0..at]`, marks the
   * inherited cut, and closes a turn left open at `at` with forked results.
   * Service-backed data creates the child through the `create` of the
   * `sessionData` service bound at its construction, with this Session as the
   * parent source, so storage receives the complete child log at creation; the
   * child binds the service that `create` resolves from its context before
   * storing, which is the same service unless it was replaced meanwhile. The shared parent prefix ends at `at + 1`,
   * or at {@link ReadonlySessionData.persistedEventCount} when that is smaller.
   * The child inherits the source header's `cwd` unless `options.meta.cwd`
   * overrides it; other header fields come only from `options.meta`.
   * @param childId - identity of the new child Session.
   * @param options - fork point and child header fields.
   * @returns writable child data owned by the caller until handed to `agents.createFromData`.
   * @throws {@link SessionForkError} with code `INVALID_BOUNDARY` when `at` is not an event of this data.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} from array data, which does not implement
   *   fork, and when the bound service's context resolves no `sessionData` service for the child; nothing is stored then.
   */
  fork(childId: SessionId, options: SessionForkOptions): Promise<SessionData>
}

/** Writable Session data: the event log plus the write handle it owns. */
export interface SessionData extends ReadonlySessionData {
  /**
   * Add committed events to the in-memory log. Only `Session.append` calls this, after validation.
   * @param events - validated, deeply frozen events at the next sequence numbers.
   */
  append(events: readonly SessionEvent[]): void
  /**
   * Write the buffered prefix that storage has not received yet: seed events,
   * inherited or resume markers, and synthetic recovery closers. Call this
   * before handing the data to the Session Store and entering its Session. Once
   * the Session is in the store, the persistence backend's `session/event`
   * listener writes live events directly into the same handle; calling
   * `flush()` then can append the same events a second time.
   */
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

/**
 * `HarnessError` code of `create` and `open` called from a context that
 * resolves no `sessionData` service, and of the core array data's `fork`,
 * which does not create children through a service.
 */
export const SESSION_DATA_SERVICE_UNAVAILABLE = 'SESSION_DATA_SERVICE_UNAVAILABLE'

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

/** Header and creation options of a fork child, as {@link SessionDataService.create} receives them. */
export interface BuildForkCreationResult {
  /** Seeded child header. */
  readonly header: SessionHeader
  /** Child log, inherited cut, and parent source. */
  readonly options: SessionDataCreateOptions
}

/**
 * Compute the child of {@link ReadonlySessionData.fork} from the source data:
 * validate the fork point, build the seeded child header and the child log
 * (`buildForkSeed`), and the parent source whose shared prefix ends at
 * `at + 1`, or at `source.persistedEventCount` when that is smaller. The child
 * inherits `source.header.cwd` unless `options.meta.cwd` overrides it.
 * @param source - fork source data.
 * @param childId - identity of the new child Session.
 * @param options - fork point and child header fields.
 * @returns what the `sessionData` service creates the child from.
 * @throws {@link SessionForkError} with code `INVALID_BOUNDARY` when `at` is not an event of `source`.
 */
export function buildForkCreation(
  source: ReadonlySessionData,
  childId: SessionId,
  options: SessionForkOptions,
): BuildForkCreationResult {
  const { at, meta } = options
  const events = source.snapshotEvents()
  if (at >= events.length) {
    throw new SessionForkError(
      `fork boundary ${at} does not exist in session "${source.header.id}" (last seq: ${events.at(-1)?.seq ?? 'none'})`,
      'INVALID_BOUNDARY',
    )
  }
  if (events[at]?.seq !== at) {
    throw new SessionForkError(
      `fork boundary ${at} does not match a contiguous event seq in session "${source.header.id}"`,
      'INVALID_BOUNDARY',
    )
  }
  const endSeq = SessionLogOffset(Math.min(at + 1, source.persistedEventCount ?? at + 1))
  return {
    header: buildSessionHeader(childId, {
      ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
      ...meta,
      isSeeded: true,
    }),
    options: {
      seed: buildForkSeed(events, at),
      inheritedEventCount: SessionLogOffset(at + 1),
      parentSource: { sessionId: source.header.id, endSeq },
    },
  }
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

/**
 * Service (`ctx.sessionData`) that creates and opens {@link SessionData}. The
 * data it returns binds the `sessionData` service the calling context resolves
 * when the call starts, normally this service: `create` and a provider's `open`
 * resolve it through {@link resolveService} before any storage access and
 * refuse when there is none, so the data is constructed with a service in hand
 * and storage is never written for data that could not be constructed.
 */
export abstract class SessionDataService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionData')
  }

  /**
   * Validate a new Session's header and seed and create its storage.
   * @param header - complete new header supplied by the caller.
   * @param options - seed, inherited cut, fork parent, and cancellation.
   * @returns writable data owned by the caller, not yet used to construct a Session.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} when the calling context resolves
   *   no `sessionData` service, before any storage access; when validation or storage creation fails, nothing is left open.
   */
  create(header: SessionHeader, options?: SessionDataCreateOptions): Promise<SessionData>
  /**
   * Create new Session data from its identity and optional storage metadata;
   * the service builds the current-format header internally.
   * @param id - new Session identity.
   * @param meta - caller-supplied storage metadata folded into the header.
   * @param options - seed, inherited cut, fork parent, and cancellation.
   * @returns writable data owned by the caller, not yet used to construct a Session.
   * @throws as the header overload.
   */
  create(id: SessionId, meta?: SessionHeaderMeta, options?: SessionDataCreateOptions): Promise<SessionData>
  async create(
    headerOrId: SessionHeader | SessionId,
    metaOrOptions?: SessionHeaderMeta | SessionDataCreateOptions,
    options?: SessionDataCreateOptions,
  ): Promise<SessionData> {
    // Resolved before anything else so that the refusal precedes every storage access.
    const service = this.resolveService(typeof headerOrId === 'string' ? headerOrId : headerOrId.id)
    if (typeof headerOrId === 'string') {
      return await this.createData(
        buildSessionHeader(headerOrId, metaOrOptions as SessionHeaderMeta | undefined),
        options ?? {},
        service,
      )
    }
    return await this.createData(headerOrId, (metaOrOptions as SessionDataCreateOptions | undefined) ?? {}, service)
  }

  /**
   * The `sessionData` service the calling context resolves now, which the data
   * of this call binds. Resolving it first keeps every fallible step ahead of
   * storage access: a provider's `open` calls it before opening a handle.
   * @param id - the Session the caller asked for, named in the error.
   * @returns the resolved service.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} when the context resolves none.
   */
  protected resolveService(id: SessionId): SessionDataService {
    const service = this.ctx.get('sessionData')
    if (service !== undefined) return service
    throw new HarnessError(
      `session "${id}" data needs a "sessionData" service in its context`,
      SESSION_DATA_SERVICE_UNAVAILABLE,
    )
  }

  /**
   * Validate a complete header and create provider storage for its data.
   * @param header - complete new header to validate.
   * @param options - seed, inherited cut, fork parent, and cancellation.
   * @param service - the resolved service the data binds.
   * @returns writable data owned by the caller.
   */
  protected abstract createData(header: SessionHeader, options: SessionDataCreateOptions, service: SessionDataService): Promise<SessionData>

  /**
   * Open a stored Session for writing, close an interrupted final turn, and store the closers.
   * @param id - stored Session identity.
   * @param options - access mode and cancellation.
   * @returns writable data owned by the caller.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} when the calling context resolves no
   *   `sessionData` service, before any storage access; `SessionPersistenceNotFoundError` from
   *   `@deepseek-ai/dsh-session-persistence` when no stored Session has `id` or no persistence backend is mounted;
   *   other storage and validation errors unchanged.
   */
  abstract open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  /**
   * Open a stored Session for reading: read its complete log, release the read
   * handle, and close an interrupted final turn in memory without storing the closers.
   * @param id - stored Session identity.
   * @param options - access mode and cancellation.
   * @returns a snapshot taken at open.
   * @throws `SESSION_DATA_SERVICE_UNAVAILABLE` and `SessionPersistenceNotFoundError` as for write opens; `HarnessError` with code
   *   {@link SESSION_DATA_CORRUPT} when the stored log fails Session validation; other storage errors unchanged.
   */
  abstract open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
}
