/**
 * Session data: one Session's header, inherited cut, and event log, and the
 * service that creates and opens it.
 * @module @deepseek-ai/dsh-session-data
 */

import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import type { ZodType } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { buildForkSeed, buildSessionHeader, SessionForkError, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionHeaderMeta, SessionId, SessionSeq, SessionSeqCursor } from '@deepseek-ai/dsh-session'
import { SessionStateRegistry, viewOf } from './state.ts'
import type { StateEntry } from './state.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionData: SessionDataService
  }
}

/**
 * One state derived from a Session log: a key naming the state, the state of
 * the empty log, and a pure transition over committed events. A registered
 * definition ({@link SessionDataService.register}) is read by key with
 * {@link ReadonlySessionData.getState}.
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
  /** The state as the service holds it; not frozen, treat it as read-only. */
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

/**
 * The stored rows of one Session's persisted states as a provider hands them
 * to the State Map: per key, the `stateVersion` the row was written under, the
 * seq of the last event folded into it, and the stored state before validation.
 */
export type SessionStoredStateRows = Readonly<Record<string, {
  readonly ver: number
  readonly seq: SessionSeqCursor
  readonly val: unknown
}>>

/** An effect-owned registration with a reader that keeps its generation after release. */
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
  /**
   * Release this registration once; repeated calls are safe. The reader stays usable.
   * @returns a promise that resolves when the registration is released.
   */
  dispose(): Promise<void>
}

/**
 * The result of {@link SessionDataService.register}: the effect disposer of
 * the registration, so a composing effect adopts it, that also awaits to the
 * handle once the registration handoff completes.
 */
export type SessionStateRegistrationResult<S> = (() => Promise<void>) & Promise<SessionStateHandle<S>>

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
  /** Cancellation forwarded to child storage. */
  readonly signal?: AbortSignal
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
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Use a Projection state for derived Session data or {@link readEvents} for explicit event payloads.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @param seq - event sequence number.
   * @returns the event, or undefined beyond the log.
   */
  eventAt(seq: SessionSeq): SessionEvent | undefined
  /**
   * Transitional synchronous range read for the projection registry only.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * Use a Projection state for derived Session data or {@link readEvents} for explicit event payloads.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @param fromSeq - inclusive start; defaults to 0.
   * @param toSeqExclusive - exclusive end; defaults to {@link seq}.
   * @returns a frozen array; the full-log array is reused until the next append.
   */
  snapshotEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): readonly SessionEvent[]
  /**
   * Read one registered state at the current log end through the `sessionData`
   * service that created this data; see {@link SessionDataService.getState}.
   * @param key - the registered state key.
   * @returns the state and its meta, or `undefined` when the key is not registered
   *   or a released generation has no cell for this data.
   */
  getState(key: string): SessionStateEntry<unknown> | undefined
  /**
   * Read every selected registered state at the current log end through the
   * `sessionData` service that created this data; see {@link SessionDataService.getStates}.
   * @param keys - optional key selection; omitted reads every registered key.
   * @returns the states and meta per served key.
   */
  getStates(keys?: SessionStateKeySelection): SessionStateSnapshot
  /**
   * Create writable child data whose log inherits events `[0..at]`, marks the
   * inherited cut, and closes a turn left open at `at` with forked results.
   * Service-backed data creates the child through the `create` of the
   * `sessionData` service bound at its construction, with this Session as the
   * parent source, so storage commits the complete child log at creation; the
   * child binds that same service. The shared parent prefix ends at `at + 1`,
   * which is also the child's `inheritedEventCount`. The child inherits the
   * source header's `cwd` unless `options.meta.cwd` overrides it; other header
   * fields come only from `options.meta`. The service forwards `options.signal`
   * to storage. Cancellation rejects with the signal's reason and the service
   * closes any late writer. History already committed to storage remains.
   * @param childId - identity of the new child Session.
   * @param options - fork point, child header fields, and optional cancellation signal.
   * @returns writable child data. Pass it to `agents.createFromData` or close it when finished.
   * @throws {@link SessionForkError} with code `INVALID_BOUNDARY` when `at` is not a stored event of this data:
   *   it lies beyond the log, or at or beyond {@link ReadonlySessionData.persistedEventCount}, where data
   *   opened for reading holds interrupted-turn closers that storage does not.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} from array data, which does not implement
   *   fork, and when the bound service has expired; nothing is stored then.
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
 * `HarnessError` code with which `register` refuses a persisted form that is
 * invalid: `stateVersion` is not a non-negative integer, or `stateVersion` and
 * `stateSchema` are not given together.
 */
export const SESSION_STATE_INVALID_PERSISTED_FORM = 'SESSION_STATE_INVALID_PERSISTED_FORM'

/** `HarnessError` code of a kernel read whose state key is not registered on the data's service. */
export const SESSION_STATE_UNREGISTERED = 'SESSION_STATE_UNREGISTERED'

/**
 * `HarnessError` code of `create` and `open` called on a `sessionData` service
 * instance that has expired, and of the core array data's `fork`, which does
 * not create children through a service.
 */
export const SESSION_DATA_SERVICE_UNAVAILABLE = 'SESSION_DATA_SERVICE_UNAVAILABLE'

/** Options for {@link SessionDataService.create}. */
export interface SessionDataCreateOptions {
  /** Initial replay or fork events, contiguous from seq 0. */
  readonly seed?: readonly SessionEvent[]
  /** Exact fork-inherited prefix length; required when `header.isSeeded`. */
  readonly inheritedEventCount?: SessionLogOffset
  /** Fork parent: storage commits the complete child log, including the inherited marker, at creation. */
  readonly parentSource?: {
    /** Parent Session identity. */
    readonly sessionId: SessionId
    /** Exclusive parent prefix length within `seed`. */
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
 * `at + 1`, the child's `inheritedEventCount`. The child inherits
 * `source.header.cwd` unless `options.meta.cwd` overrides it.
 * @param source - fork source data.
 * @param childId - identity of the new child Session.
 * @param options - fork point, child header fields, and optional signal passed through to child creation.
 * @returns what the `sessionData` service creates the child from.
 * @throws {@link SessionForkError} with code `INVALID_BOUNDARY` when `at` is not a stored event of `source`.
 */
export function buildForkCreation(
  source: ReadonlySessionData,
  childId: SessionId,
  options: SessionForkOptions,
): BuildForkCreationResult {
  const { at, meta } = options
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  const events = source.snapshotEvents()
  if (at >= events.length) {
    throw new SessionForkError(
      `fork boundary ${at} does not exist in session "${source.header.id}" (last seq: ${events.at(-1)?.seq ?? 'none'})`,
      'INVALID_BOUNDARY',
    )
  }
  const stored = source.persistedEventCount
  if (stored !== undefined && at >= stored) {
    throw new SessionForkError(
      `fork boundary ${at} is not stored in session "${source.header.id}" (last stored seq: ${stored === 0 ? 'none' : stored - 1})`,
      'INVALID_BOUNDARY',
    )
  }
  if (events[at]?.seq !== at) {
    throw new SessionForkError(
      `fork boundary ${at} does not match a contiguous event seq in session "${source.header.id}"`,
      'INVALID_BOUNDARY',
    )
  }
  const endSeq = SessionLogOffset(at + 1)
  return {
    header: buildSessionHeader(childId, {
      ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
      ...meta,
      isSeeded: true,
    }),
    options: {
      seed: buildForkSeed(events, at),
      ...options.signal === undefined ? {} : { signal: options.signal },
      inheritedEventCount: endSeq,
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
 * Service (`ctx.sessionData`) that creates and opens {@link SessionData}. Data
 * binds the service instance that created it for its whole lifetime. Once this
 * instance expires, because its plugin unloads or restarts, it creates and opens
 * nothing more: `create` and a provider's `open` refuse with
 * {@link SESSION_DATA_SERVICE_UNAVAILABLE} before any storage access, so a fork
 * of data bound to an expired instance is refused and nothing is stored, as if
 * the Session's persistence had failed. A replacement service never adopts
 * existing data.
 * The service also holds the State Map: registered state definitions and, per
 * data view, one cell per key. A prepended `session/event` listener advances
 * every live registration to the committed event in registration order; a read
 * advances the read keys to the log end. A transition that throws stops its key
 * at the watermark before the failure for that data: the key keeps the accepted
 * prefix as its state, reports the thrown value through its meta, and folds no
 * later event; other keys are unaffected. The service warns once per failed key.
 */
export abstract class SessionDataService extends Service {
  protected readonly states = new SessionStateRegistry()
  /** Set when the plugin unloads or restarts; an expired instance creates and opens nothing. */
  private expired = false

  constructor(ctx: Context) {
    super(ctx, 'sessionData')
    ctx.effect(() => () => { this.expired = true }, 'sessionData.lifetime()')
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      for (const { key, seq, error } of this.states.advance(session.readonlyView(), event)) {
        this.ctx.logger.warn(`session "${session.id}" state ${JSON.stringify(key)} stopped at seq ${String(seq)}: ${String(error)}`)
      }
    }, { prepend: true })
  }

  /**
   * Register one state definition on the calling context's fiber. Registrants
   * sharing a key share the first definition and are counted; a `stateVersion`
   * different from the live generation's throws synchronously. The final
   * release keeps the generation's cells readable without advancing them until
   * the key registers again, which starts a new generation from `init`.
   * @param registration - key, initial state, transition, and persisted form.
   * @returns the registration's effect disposer, awaitable to the handle after the registration handoff.
   * @throws `HarnessError` with code {@link SESSION_STATE_INVALID_PERSISTED_FORM}, synchronously, when the persisted
   *   form is invalid (`stateVersion` is not a non-negative integer, or `stateVersion` and `stateSchema` are not given
   *   together), and with code `SESSION_STATE_VERSION_CONFLICT` when the key is live at another `stateVersion`.
   */
  register<K extends string, S>(registration: SessionStateRegistration<K, S>): SessionStateRegistrationResult<S> {
    const { key, stateVersion, stateSchema } = registration
    if (stateVersion === undefined) {
      if (stateSchema !== undefined) {
        throw new HarnessError(`session state ${JSON.stringify(key)} stateSchema requires a stateVersion`, SESSION_STATE_INVALID_PERSISTED_FORM)
      }
    } else {
      if (!Number.isSafeInteger(stateVersion) || stateVersion < 0) {
        throw new HarnessError(
          `session state ${JSON.stringify(key)} stateVersion must be a non-negative integer, got ${String(stateVersion)}`,
          SESSION_STATE_INVALID_PERSISTED_FORM,
        )
      }
      if (stateSchema === undefined) {
        throw new HarnessError(`session state ${JSON.stringify(key)} stateVersion ${String(stateVersion)} requires a stateSchema`, SESSION_STATE_INVALID_PERSISTED_FORM)
      }
    }
    const { entry, dispose } = this.states.retain(this.ctx, registration)
    /* jscpd:ignore-start -- the callable-registration result mirrors `sessionProjections.register`
       line for line, so the nested registration reads as one form during review. */
    const owner = this.ctx
    const ready = this.handoff<S>(entry, dispose)
    let observed = false
    // A caller may never observe the result. Report its rejection instead of leaving an
    // unhandled rejection once the current macrotask and its microtasks have had a chance to
    // observe it; an owner that is no longer loading or active cannot use the handle, so its
    // rejection is dropped.
    void ready.catch((error: unknown) => {
      setImmediate(() => {
        if (observed) return
        if (owner.fiber.state !== FiberState.LOADING && owner.fiber.state !== FiberState.ACTIVE) return
        owner.logger.error(error)
      })
    })
    const promise: Promise<SessionStateHandle<S>> = {
      then(onFulfilled, onRejected) {
        observed = true
        return ready.then(onFulfilled, onRejected)
      },
      catch(onRejected) {
        observed = true
        return ready.catch(onRejected)
      },
      finally(onFinally) {
        observed = true
        return ready.finally(onFinally)
      },
      [Symbol.toStringTag]: 'Promise',
    }
    // Return the effect disposer itself so a composing effect adopts it.
    // The assigned then() replaces the disposer's own awaitable disposal: awaiting yields the handle.
    // The toStringTag completes the Promise members, so Object.prototype.toString reports a Promise.
    return Object.assign(dispose, promise)
    /* jscpd:ignore-end */
  }

  /** Observe disposal during the asynchronous registration handoff before exposing a reader. */
  private async handoff<S>(entry: StateEntry, dispose: () => Promise<void>): Promise<SessionStateHandle<S>> {
    await Promise.resolve()
    this.ctx.fiber.assertActive()
    return this.states.handleFor<S>(entry, dispose)
  }

  /**
   * Read one registered state of `data` at its log end. A live key advances
   * first; a released key serves its existing cell without advancing.
   * @param data - the Session data, writable or view; cells are keyed by its view.
   * @param key - the registered state key.
   * @returns the state and its meta, or `undefined` when the key is not registered or a released generation has no cell for `data`.
   */
  getState(data: ReadonlySessionData, key: string): SessionStateEntry<unknown> | undefined {
    return this.states.getState(viewOf(data), key)
  }

  /**
   * Read every selected registered state of `data` as {@link getState} does.
   * @param data - the Session data, writable or view; cells are keyed by its view.
   * @param keys - optional key selection; omitted reads every registered key, released generations with a cell for `data` included.
   * @returns the states and meta per served key; `asOfSeq` is the log end.
   */
  getStates(data: ReadonlySessionData, keys?: SessionStateKeySelection): SessionStateSnapshot {
    return this.states.getStates(viewOf(data), keys)
  }

  /**
   * Read the stored states of a Session from the persisted cache: decodes the
   * stored rows for `header`; runs no transition and opens no log. The record
   * of `header.id` is accepted only when its lifecycle identity matches the
   * header, and each row is decoded through the registered `stateVersion` and
   * `stateSchema`. The base implementation serves nothing.
   * @param _header - the Session's header, the only identity witness.
   * @param _keys - optional key selection; omitted decodes every registered persisted key.
   * @param _options - `acceptLowerFormatVersion: true` also accepts a record written under a lower
   *   Session format version than the header's; omitted, the record must carry the header's.
   * @returns the decoded states with `asOfSeq` at the lowest served row, or `undefined` when no key decodes.
   */
  getStatesFromCache(
    _header: SessionHeader,
    _keys?: SessionStateKeySelection,
    _options?: { readonly acceptLowerFormatVersion?: boolean },
  ): SessionStateSnapshot | undefined {
    return undefined
  }

  /**
   * Validate a new Session's header and seed and create its storage.
   * Cancellation rejects with the signal's reason without waiting for storage.
   * The service closes any late writer. Its ID may remain occupied until then.
   * @param header - complete new header supplied by the caller.
   * @param options - seed, inherited cut, fork parent, and cancellation.
   * @returns writable data owned by the caller, not yet used to construct a Session.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} once this service instance expired,
   *   before any storage access; when validation or storage creation fails, nothing is left open.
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
    // Checked before anything else so that the refusal precedes every storage access.
    this.assertLive(typeof headerOrId === 'string' ? headerOrId : headerOrId.id)
    const header = typeof headerOrId === 'string'
      ? buildSessionHeader(headerOrId, metaOrOptions as SessionHeaderMeta | undefined)
      : headerOrId
    const creation = (typeof headerOrId === 'string' ? options : metaOrOptions as SessionDataCreateOptions | undefined) ?? {}
    const { signal } = creation
    signal?.throwIfAborted()
    return this.waitForWriter(header.id, this.createData(header, creation), signal)
  }

  /**
   * Stop waiting on cancellation and close a writer that storage returns afterwards.
   * @param id - Session whose writer is pending.
   * @param pending - provider operation that owns the writer until it resolves.
   * @param signal - cancellation forwarded to the provider.
   * @returns the writer if acquisition wins the race.
   */
  protected async waitForWriter(id: SessionId, pending: Promise<SessionData>, signal?: AbortSignal): Promise<SessionData> {
    if (!signal) return pending
    const cancelled = Promise.withResolvers<never>()
    const abort = (): void => { cancelled.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      // The provider can abort its caller before returning its promise.
      signal.throwIfAborted()
      return await Promise.race([pending, cancelled.promise])
    } catch (error) {
      void pending.then(data => data.close(), () => undefined).catch((closeError: unknown) => {
        this.ctx.logger.warn(`Failed to close cancelled Session "${id}": ${String(closeError)}`)
      })
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  /**
   * Refuse when this instance has expired. `create` calls it first; a provider's
   * `open` calls it before opening a handle, so the refusal precedes every
   * storage access.
   * @param id - the Session the caller asked for, named in the error.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} once the instance expired.
   */
  protected assertLive(id: SessionId): void {
    if (!this.expired) return
    throw new HarnessError(
      `session "${id}" data needs a live "sessionData" service; this one has unloaded`,
      SESSION_DATA_SERVICE_UNAVAILABLE,
    )
  }

  /**
   * Validate a complete header and create provider storage for its data.
   * @param header - complete new header to validate.
   * @param options - seed, inherited cut, fork parent, and cancellation.
   * @returns writable data owned by the caller, bound to this service.
   */
  protected abstract createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData>

  /**
   * Open a stored Session for writing, close an interrupted final turn, and store the closers.
   * @param id - stored Session identity.
   * @param options - access mode and cancellation.
   * @returns writable data owned by the caller.
   * @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} once this service instance expired,
   *   before any storage access; `SessionPersistenceNotFoundError` from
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
