/**
 * Event-sourced session service: append-only session log, in-memory store, and
 * the derived LLM message history. Persistence is a plugin concern (subscribe
 * to `session/event`, drain on `session/flush`).
 *
 * @module @deepseek-ai/dsh-session-store
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { assertNever, deepFreeze, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import { scopeOf, scopeTarget } from '@deepseek-ai/dsh-scope'
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { Message, ToolHistory } from '@deepseek-ai/dsh-llm'
import {
  buildForkSeed,
  buildSessionHeader,
  checkSessionLog,
  needsInheritedSeedMarker,
  SessionForkError,
  SessionLogOffset,
  SessionSeq,
  validateSessionEventData,
} from '@deepseek-ai/dsh-session'
import type {
  CreateSessionOptions,
  EpochHeader,
  PluginRecord,
  PluginRecordMap,
  PluginRecordType,
  PrepareSessionOptions,
  RequestContext,
  SessionEvent,
  SessionEventInput,
  SessionEventMap,
  SessionEventType,
  SessionForkSource,
  SessionHeader,
  SessionId,
  SessionMessageProjection,
  SessionSeedEventState,
  SessionSurface,
  SurfaceEventType,
  SurfaceIntent,
} from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface, SessionStore as SessionStoreInterface } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData, SessionData } from '@deepseek-ai/dsh-session-data'
import { SurfaceManager } from './surface.ts'
import { requestContextStateDefinition, requestHeaderStateDefinition } from './request-header.ts'
import { snapshotToolHistory, toolHistoryStateDefinition } from './tool-history.ts'
import { replaySurfaceEvents } from './validation.ts'

export { SessionPreparation } from './preparation.ts'
export type { SessionPreparationOptions } from './preparation.ts'
export { foldSurface } from './surface.ts'
export { canonicalHeader, headerEquals } from './request-header.ts'
export { validateSessionLog } from './validation.ts'

type SessionCallback = (...args: unknown[]) => unknown

/** Resolve one listener snapshot, including Cordis's internal dispatch checks. */
function collectSessionCallbacks(ctx: Context, args: unknown[]): SessionCallback[] {
  return [...ctx.events.dispatch('emit', args)] as SessionCallback[]
}

/** Invoke one resolved observe-only listener snapshot with per-listener containment. */
function invokeContainedSessionObservers(
  ctx: Context,
  name: 'session/event' | 'session/disposed',
  id: SessionId,
  args: unknown[],
  callbacks: SessionCallback[],
): void {
  for (const callback of callbacks) {
    try {
      const returned: unknown = callback(...args)
      void Promise.resolve(returned).catch((error: unknown) => {
        ctx.logger.warn(`session "${id}": ${name} listener rejected: ${String(error)}`)
      })
    } catch (error: unknown) {
      ctx.logger.warn(`session "${id}": ${name} listener threw: ${String(error)}`)
    }
  }
}

/** All mutable lifecycle state for one exact store entry. */
interface SessionEntry {
  readonly id: SessionId
  readonly session: SessionInterface
  readonly carrier: Scoped<SessionInterface>
  readonly emitCtx: Context
  announcement: 'pending' | 'dispatching' | 'complete' | 'failed'
  appending: boolean
  detachRequested: boolean
  detach(): void
}

/** Store-owned Sessions retain a null entry while unentered; absent keys are independent. */
const attachments = new WeakMap<SessionInterface, SessionEntry | null>()

/**
 * Grammar of a {@link PluginRecordType}: `plugin:` followed by
 * slash-separated segments of lowercase letters, digits, `.`, `_`, and `-`,
 * each segment starting with a letter or digit.
 */
const PLUGIN_RECORD_TYPE = /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u

/**
 * Whether one event type name follows the plugin record grammar.
 * @param type - an event type name.
 * @returns whether the name is a {@link PluginRecordType}.
 */
function isPluginRecordType(type: string): type is PluginRecordType {
  return PLUGIN_RECORD_TYPE.test(type)
}

/**
 * Type one constructed plugin record as a log event after checking its type
 * against the plugin record grammar. A restored Session already holds events
 * whose types are outside `SessionEventMap` when they are marked ignorable;
 * a plugin record is such an event.
 * @param value - the frozen record envelope built by {@link Session}.
 * @throws when the record type is outside the plugin record grammar.
 */
function assertPluginRecordEvent(value: unknown): asserts value is SessionEvent {
  const { type } = value as { readonly type: string }
  if (!isPluginRecordType(type)) {
    throw new Error(`plugin record type "${type}" must be "plugin:" followed by lowercase slash-separated segments`)
  }
}

/** Module-private access to {@link Session}'s record commit, assigned once by its static block. */
let commitPluginRecord: (session: Session, type: PluginRecordType, data: unknown) => SessionSeq

/**
 * Append one experimental plugin record: an event marked `ignorable` whose
 * type is declared in {@link PluginRecordMap}, outside {@link SessionEventMap}.
 * The plugin record catalog lists it separately from released event schemas.
 * A reader that does not recognize the type retains and skips the record, which never
 * enters the model-visible surface, and fork and resume carry it with the rest
 * of the log. A Session format migration retains records on a best-effort
 * basis, so a record holds plugin-owned state that its owner can lose without
 * changing how the rest of the log is interpreted.
 *
 * Only production source under `packages/experimental/` may call this
 * function; the `verify-plugin-record-callers` gate rejects any other
 * production caller in this repository. Read records back with
 * {@link pluginRecordOf}.
 * @param session - the Session whose log receives the record.
 * @param type - declared record name: `plugin:` followed by slash-separated
 *   segments of lowercase letters, digits, `.`, `_`, and `-`, each starting
 *   with a letter or digit.
 * @param data - JSON payload, snapshotted before it enters the log.
 * @returns the sequence number of the committed record.
 * @throws when a store-owned Session is unentered or its creation announcement
 *   has not completed, when `type` is outside
 *   that grammar, when `data` is not losslessly
 *   JSON-serializable, or when the call reenters another append's publication;
 *   a rejected record does not change the log.
 */
export function appendPluginRecord<K extends Extract<keyof PluginRecordMap, PluginRecordType>>(
  session: SessionInterface,
  type: K,
  data: NoInfer<PluginRecordMap[K]>,
): SessionSeq {
  return commitPluginRecord(session as Session, type, data)
}

/**
 * Read one committed event as a plugin record. The V3-to-V4 format edge also
 * renames each unknown ignorable V3 event into the `plugin:` namespace, so an
 * owner names its records under its own package name and validates `data`.
 * @param event - any committed Session event, live or restored.
 * @returns the record, or undefined when the event is not an ignorable event
 *   whose type follows the plugin record grammar.
 */
export function pluginRecordOf(event: SessionEvent): PluginRecord | undefined {
  const type: string = event.type
  if (event.ignorable !== true || !isPluginRecordType(type)) return undefined
  return { type, seq: event.seq, time: event.time, data: event.data }
}

/** Copy live append inputs before sequence assignment. */
function snapshotAppend(
  type: SessionEventType,
  data: SessionEventMap[SessionEventType] | undefined,
  opts: SurfaceIntent | undefined,
  subject: string,
) {
  const surfaceOp = opts?.surfaceOp
  const sourceEventSeqs = opts?.sourceEventSeqs
  const dataSnapshot = snapshotJsonValue(data)
  if (dataSnapshot === undefined) throw new Error(`${subject} carries non-JSON-serializable data`)
  const surface = snapshotJsonValue({
    ...sourceEventSeqs === undefined ? {} : { sourceEventSeqs },
    ...surfaceOp === undefined ? {} : { surfaceOp },
  })
  if (surface === undefined) throw new Error(`${subject} carries non-JSON-serializable surface metadata`)
  return { type, data: dataSnapshot, surface }
}

/** Construct and validate one live event from detached inputs. */
function createAppendEvent(snapshot: ReturnType<typeof snapshotAppend>, seq: SessionSeq): SessionEvent {
  const { type, data, surface } = snapshot
  const event = deepFreeze({ type, seq, time: Date.now(), data, ...surface } as SessionEvent)
  validateSessionEventData(event, `session event "${type}" at seq ${seq}`)
  return event
}

/**
 * An event-sourced session: an append-only log of {@link SessionEvent}s.
 *
 * Plain class (not a Service) — create live instances via
 * `ctx.sessions.create()` and detached instances via {@link create}.
 * Seeding with an existing event log replays/forks a session.
 */
export class Session implements SessionInterface {
  /**
   * Surface-accepted references to the data's events, read by the surface and
   * the incremental folds. Transitional: it holds the same event objects as the
   * data's log, and every append pushes to both.
   */
  private log: SessionEvent[] = []
  /** The data this Session was constructed from; every append and event read goes through it. */
  private readonly data: SessionData
  private batchPublication: SessionEvent | undefined
  /** Single incremental owner of surface acceptance and projection state. */
  private readonly surfaceManager: SurfaceManager

  get surface(): SessionSurface {
    return this.surfaceManager
  }

  readonly header: SessionHeader

  readonly inheritedEventCount: SessionLogOffset

  get id(): SessionId {
    return this.header.id
  }

  readonly firstLiveSeq: SessionLogOffset

  readonly firstLifecycleSeq: SessionLogOffset

  /**
   * Create a detached session by validating and snapshotting borrowed seed
   * events and storage metadata.
   * @param id - session identity.
   * @param seed - optional borrowed replay or fork events.
   * @param header - optional borrowed storage metadata.
   * @param inheritedEventCount - exact fork-inherited prefix length for a seeded header.
   * @param projections - pure interpreters for plugin-owned message changes.
   * @returns a detached session.
   * @throws when a seed event requires a missing message interpreter or fails validation.
   */
  /* v8 ignore start -- legacy static construction factories have no in-repository callers */
  static create(
    id: SessionId,
    seed?: readonly SessionEvent[],
    header?: SessionHeader,
    inheritedEventCount?: SessionLogOffset,
    projections?: readonly SessionMessageProjection[],
  ): Session {
    return Session.fromData(new ArraySessionData(checkSessionLog(id, header, seed, inheritedEventCount, 'snapshot')), {
      mode: 'create',
      ...projections === undefined ? {} : { projections },
    })
  }

  /**
   * Restore a detached session by adopting an independently owned or deeply frozen seed.
   * Runtime-required event fields, event envelopes, sequence continuity, surface
   * transitions, and header fields are validated without copying or freezing events.
   * Embedded Assistant streams remain opaque until a stream consumer or storage
   * verifier reads them.
   * @param id - restored session identity.
   * @param seed - independently owned or deeply frozen events.
   * @param header - independently owned storage metadata.
   * @param inheritedEventCount - exact fork-inherited prefix length decoded from storage.
   * @param eventState - aliasing state carried from the operation that produced the seed.
   * @param projections - pure interpreters for plugin-owned message changes.
   * @returns a restored detached session.
   * @throws when a seed event requires a missing message interpreter or fails validation.
   */
  static fromRestore(
    id: SessionId,
    seed: readonly SessionEvent[],
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
    eventState: SessionSeedEventState,
    projections?: readonly SessionMessageProjection[],
  ): Session {
    return Session.fromData(new ArraySessionData(checkSessionLog(id, header, seed, inheritedEventCount, eventState)), {
      mode: 'restore',
      ...projections === undefined ? {} : { projections },
    })
  }
  /* v8 ignore stop */

  /**
   * Construct a detached Session over data that no other Session was
   * constructed from: replay its events through the surface and append the
   * marker that `mode` requires. Appends go through the data.
   * @param data - writable data whose header, events, and inherited cut are validated.
   * @param options.mode - `create` for new data, `restore` for opened stored data.
   * @param options.projections - pure interpreters for plugin-owned message changes.
   * @returns a detached session.
   * @throws when an event fails surface replay or requires a missing message interpreter.
   */
  static fromData(
    data: SessionData,
    options: {
      readonly mode: 'create' | 'restore'
      readonly projections?: readonly SessionMessageProjection[]
    },
  ): Session {
    return new Session(data, options.mode, options.projections)
  }

  private constructor(
    data: SessionData,
    mode: 'create' | 'restore',
    projections: readonly SessionMessageProjection[] = [],
  ) {
    this.data = data
    this.surfaceManager = new SurfaceManager(this.log, SessionLogOffset(0), projections)
    replaySurfaceEvents(data.snapshotEvents(), this.log, this.surfaceManager)
    this.firstLiveSeq = SessionLogOffset(this.log.length)
    this.header = data.header
    const inheritedEventCount = data.inheritedEventCount
    this.inheritedEventCount = inheritedEventCount
    this.firstLifecycleSeq = mode === 'create' && this.header.isSeeded ? inheritedEventCount : this.firstLiveSeq
    // A fresh seeded child always owns one tagged marker at its inherited cut,
    // even when the copied prefix already ends in an ancestor marker. Restore
    // retains that durable marker and appends only the ordinary resume marker,
    // also to an empty stored log. A creation without fork lineage marks the
    // end of non-empty data; empty data, from an empty seed or from none,
    // stays empty.
    if (mode === 'create' && needsInheritedSeedMarker(this.header, this.log, inheritedEventCount)) {
      this.append('session/end-seed', { inherited: true })
    } else if ((mode === 'restore' || (!this.header.isSeeded && !data.isEmpty)) && this.log.at(-1)?.type !== 'session/end-seed') {
      this.append('session/end-seed', {})
    }
  }

  /**
   * Return the immutable event stored at one exact sequence number.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @param seq - event sequence number.
   * @returns the accepted event, or undefined when the log does not contain it.
   */
  eventAt(seq: SessionSeq): SessionEvent | undefined {
    return this.data.eventAt(seq)
  }

  /**
   * Materialize an immutable snapshot of a half-open event sequence range.
   * A full current snapshot is reused until the next append; every previously
   * returned snapshot remains stable after later appends.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @param fromSeq - non-negative inclusive sequence number; defaults to the log start.
   * @param toSeqExclusive - non-negative exclusive sequence number; defaults to the current end.
   * @returns a frozen array of the selected deeply frozen events.
   */
  snapshotEvents(
    fromSeq: SessionLogOffset = SessionLogOffset(0),
    toSeqExclusive: SessionLogOffset = this.seq,
  ): readonly SessionEvent[] {
    return this.data.snapshotEvents(fromSeq, toSeqExclusive)
  }

  /**
   * Read an immutable snapshot of a half-open event sequence range.
   * The range is captured when the call starts; later appends do not change the result.
   * @param fromSeq - non-negative inclusive sequence number; defaults to the log start.
   * @param toSeqExclusive - non-negative exclusive sequence number; defaults to the current end.
   * @returns a frozen array of the selected deeply frozen events.
   */
  readEvents(
    fromSeq: SessionLogOffset = SessionLogOffset(0),
    toSeqExclusive: SessionLogOffset = this.seq,
  ): Promise<readonly SessionEvent[]> {
    return this.data.readEvents(fromSeq, toSeqExclusive)
  }

  /**
   * Return the read-only view of this Session's data: the same object on every
   * call, sharing the log and seeing later appends.
   * @returns the data's view.
   */
  readonlyView(): ReadonlySessionData {
    return this.data.readonlyView()
  }

  /**
   * Return this Session's events after its fork-inherited prefix.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @returns a fresh array containing child-owned events in log order.
   */
  ownEvents(): readonly SessionEvent[] {
    // oxlint-disable-next-line typescript/no-deprecated -- Deprecated reader delegates to the deprecated range read.
    return this.snapshotEvents(this.inheritedEventCount)
  }

  isOwnSeq(seq: SessionSeq): boolean {
    return seq >= this.inheritedEventCount && seq < this.seq
  }

  get seq(): SessionLogOffset {
    return this.data.seq
  }

  get currentBatchPublication(): SessionEvent | undefined {
    return this.batchPublication
  }

  append(inputs: readonly SessionEventInput[]): readonly SessionEvent[]

  append<T extends SessionEventType>(
    type: T,
    data: SessionEventMap[T],
    ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent<T>] : []
  ): SessionEvent<T>
  append(
    type: SessionEventType | readonly SessionEventInput[],
    data?: SessionEventMap[SessionEventType],
    ...opts: [opts?: SurfaceIntent]
  ): SessionEvent | readonly SessionEvent[] {
    if (typeof type !== 'string') return this.#appendEvents(type)
    this.publicationEntry()
    const snapshot = snapshotAppend(type, data, opts[0], `session event "${type}"`)
    // Payload getters can detach the Session while the snapshots are read.
    const entry = this.publicationEntry()
    const event = createAppendEvent(snapshot, SessionSeq(this.log.length))
    this.commit(event, entry)
    return event
  }

  /**
   * Validate and publish consecutive events together. Observers see the complete log.
   * @param inputs - event payloads and surface intents in commit order.
   * @returns immutable committed events in the same order.
   * @throws before changing the log if any candidate or synchronous dispatch validation fails.
   */
  #appendEvents(inputs: readonly SessionEventInput[]): readonly SessionEvent[] {
    this.publicationEntry()
    if (inputs.length === 0) return []
    const snapshots = Array.from({ length: inputs.length }, (_, index) => {
      const input = inputs.at(index)
      if (input === undefined) throw new Error(`session batch has an empty member at index ${index}`)
      const [type, data, surfaceOpts] = input
      return snapshotAppend(type, data, surfaceOpts, `session batch member ${index} ("${type}")`)
    })
    // Payload getters may append to or detach the Session.
    const entry = this.publicationEntry()
    const startSeq = this.log.length
    const events = snapshots.map((snapshot, index) => createAppendEvent(snapshot, SessionSeq(startSeq + index)))
    const acceptSurface = this.surfaceManager.prepareBatch(events)
    if (entry !== undefined) entry.appending = true
    try {
      const publications = entry === undefined ? [] : events.map((event) => {
        const args: unknown[] = [this, event]
        const callbacks = collectSessionCallbacks(entry.emitCtx, [entry.carrier, 'session/event', ...args])
        return { event, args, callbacks }
      })
      for (const event of events) this.log.push(event)
      this.data.append(events)
      acceptSurface()
      if (entry !== undefined) {
        for (const { event, args, callbacks } of publications) {
          this.batchPublication = event
          invokeContainedSessionObservers(entry.emitCtx, 'session/event', entry.id, args, callbacks)
        }
      }
    } finally {
      this.batchPublication = undefined
      if (entry !== undefined) {
        entry.appending = false
        if (entry.detachRequested) entry.detach()
      }
    }
    return events
  }

  static {
    commitPluginRecord = (session, type, data) => session.#appendRecord(type, data)
  }

  /**
   * Commit one plugin record; {@link appendPluginRecord} is the only caller.
   * @param type - record type, checked against the plugin record grammar.
   * @param data - JSON payload, snapshotted before it enters the log.
   * @returns the record's sequence number.
   */
  #appendRecord(type: PluginRecordType, data: unknown): SessionSeq {
    this.publicationEntry()
    const dataSnapshot = snapshotJsonValue(data)
    if (dataSnapshot === undefined) {
      throw new Error(`plugin record "${type}" carries non-JSON-serializable data`)
    }
    const entry = this.publicationEntry()
    const record: unknown = deepFreeze({
      type,
      seq: SessionSeq(this.log.length),
      time: Date.now(),
      data: dataSnapshot,
      ignorable: true,
    })
    assertPluginRecordEvent(record)
    this.commit(record, entry)
    return record.seq
  }

  /**
   * Require announced membership for store-owned Sessions and refuse reentrant publication.
   * @returns the current store attachment, or undefined for an independent Session.
   */
  private publicationEntry(): SessionEntry | undefined {
    const entry = attachments.get(this)
    if (entry === null) {
      throw new Error(`session "${this.id}" cannot append outside a SessionStore`)
    }
    if (entry !== undefined && entry.announcement !== 'complete') {
      throw new Error(`session "${this.id}" cannot append before session/created completes`)
    }
    if (entry?.appending) {
      throw new Error('session append cannot reenter while another append is being published')
    }
    return entry
  }

  /**
   * Accept one frozen candidate at the next sequence number, enter it into the
   * log, and notify `session/event` observers with per-listener containment.
   * @param event - the candidate built at the current log length.
   * @param entry - the attachment read before the candidate was built.
   */
  private commit(event: SessionEvent, entry: SessionEntry | undefined): void {
    this.surfaceManager.validateNext(event)

    if (entry !== undefined) entry.appending = true
    try {
      const callbackArgs: unknown[] = [this, event]
      const callbacks = entry === undefined
        ? undefined
        : collectSessionCallbacks(entry.emitCtx, [entry.carrier, 'session/event', ...callbackArgs])
      this.log.push(event)
      this.data.append([event])
      if (entry !== undefined && callbacks !== undefined) {
        invokeContainedSessionObservers(entry.emitCtx, 'session/event', entry.id, callbackArgs, callbacks)
      }
    } finally {
      if (entry !== undefined) {
        entry.appending = false
        if (entry.detachRequested && entry.announcement !== 'dispatching') entry.detach()
      }
    }
  }

  /** Header {@link requestHeader} froze last; the same object is not frozen again. */
  private frozenHeader: EpochHeader | undefined

  /**
   * The {@link EpochHeader} in force after the log's last header event — the
   * header the NEXT request will be compared against — or undefined before
   * the first `request/header` snapshot. Read by evaluating
   * `requestHeaderStateDefinition` over this Session's data, so each header
   * event is folded once.
   * @returns the immutable header, or undefined when no header event exists yet.
   */
  requestHeader(): EpochHeader | undefined {
    const header = this.data.evaluateState(requestHeaderStateDefinition) ?? undefined
    // Frozen before it is returned: the header is session state exposed by
    // reference — a consumer mutating it in place (instead of building a
    // replacement) would desync every later comparison against the log, so
    // mutation throws instead.
    if (header !== undefined && header !== this.frozenHeader) this.frozenHeader = deepFreeze(header)
    return header
  }

  /** Route metadata {@link requestContext} froze last; the same object is not frozen again. */
  private frozenContext: RequestContext | undefined

  /**
   * Return the latest resolved route metadata, or `undefined` before the first
   * `request/context` event. Read by evaluating `requestContextStateDefinition`
   * over this Session's data, so each event is folded once.
   * @returns the latest immutable route metadata.
   */
  requestContext(): RequestContext | undefined {
    const context = this.data.evaluateState(requestContextStateDefinition) ?? undefined
    if (context !== undefined && context !== this.frozenContext) this.frozenContext = deepFreeze(context)
    return context
  }

  /** Tool history {@link toolHistory} froze last; the same object is not frozen again. */
  private frozenToolHistory: ToolHistory | undefined

  /**
   * Return the capability-independent tool history for request projection.
   * Read by evaluating `toolHistoryStateDefinition` over this Session's data,
   * so each committed header and developer message is folded once.
   * @returns the immutable snapshot: the current series' active declarations
   * with the historical additions recorded by developer messages, or the
   * complete active declarations alone while the latest header lacks its
   * update record.
   */
  toolHistory(): ToolHistory {
    const snapshot = snapshotToolHistory(this.data.evaluateState(toolHistoryStateDefinition))
    if (snapshot !== this.frozenToolHistory) this.frozenToolHistory = deepFreeze(snapshot)
    return snapshot
  }

  /** The derived-message cache: frozen projections, extended per unseen node. */
  private derived: Message[] = []
  /** Surface position (nodes projected) the cache has reached. */
  private derivedNodes = 0
  /** {@link SurfaceManager.contentGeneration} the cache was built under. */
  private derivedGeneration = 0

  deriveMessages(): Message[] {
    const surface = this.surface
    const nodes = surface.nodes
    const generation = surface.contentGeneration
    if (generation !== this.derivedGeneration) {
      this.derived = []
      this.derivedNodes = 0
      this.derivedGeneration = generation
    }
    for (const seq of nodes.slice(this.derivedNodes)) {
      // Surface sequences are built from this.log — seq is always a valid
      // index by construction. The non-null assertion expresses that invariant.
      // oxlint-disable-next-line typescript/no-non-null-assertion
      const msg = this.deriveEventMessage(this.log[seq]!)
      // A surface node is one of the five message-producing types, but an
      // empty-content assistant/message (a max-tokens step that hosts only
      // usage) derives to null and must not enter the transcript.
      if (msg) this.derived.push(msg)
    }
    this.derivedNodes = nodes.length
    return [...this.derived]
  }

  deriveEventMessage(event: SessionEvent): Message | null {
    return this.surfaceManager.deriveEventMessage(event)
  }
}

/**
 * In-memory session store (`ctx.sessions`).
 *
 * Persistence is intentionally not implemented here — the agent lifecycle
 * attaches a session-log writer to each published session's write handle;
 * a session published outside that lifecycle persists nothing.
 */
export class SessionStore extends Service implements SessionStoreInterface {
  private store = new Map<SessionId, SessionEntry>()
  private counter = 0
  private readonly projections: SessionMessageProjection[] = []

  get messageProjections(): readonly SessionMessageProjection[] {
    return this.projections
  }

  registerMessageProjection(projection: SessionMessageProjection): () => Promise<void> {
    if (this.projections.some(item => item.type === projection.type)) {
      throw new Error(`session message projection "${projection.type}" is already registered`)
    }
    return this.ctx.effect(() => {
      this.projections.push(projection)
      return () => { this.projections.splice(this.projections.indexOf(projection), 1) }
    }, 'sessions.registerMessageProjection()')
  }

  constructor(ctx: Context) {
    super(ctx, 'sessions')
    ctx.inject(['typert'], (typeCtx) => {
      typeCtx.typert.lookups.register('session', {
        parameter: 'session',
        wire: 'sessionId',
        resource: 'session',
        hostTypeSymbol: '@deepseek-ai/dsh-session#Session',
        wireTypeSymbol: '@deepseek-ai/dsh-session/types#SessionId',
        resolve: sessionId => this.get(sessionId),
      })
    })
  }

  /* v8 ignore start -- legacy id-based creation API has no in-repository callers */
  create(id?: SessionId, options?: CreateSessionOptions): SessionInterface {
    const session = this.prepare(id, options)
    // Single effect owned by the calling fiber. Yield the detach BEFORE
    // announcing so a throwing `session/created` listener rolls the attach back
    // (the generator effect disposes already-yielded disposers on a throw)
    // instead of leaking the store entry and its publication hooks.
    this.ctx.effect(function* (this: SessionStore) {
      yield this.enter(session)
      this.announce(session)
    }.bind(this), 'sessions.create()')
    return session
  }

  prepare(id?: SessionId, options?: PrepareSessionOptions): SessionInterface {
    let sessionId: SessionId
    if (id === undefined) {
      do sessionId = brandString<SessionId>(`session-${++this.counter}`)
      while (this.store.has(sessionId))
    } else {
      sessionId = brandString<SessionId>(id)
    }
    if (this.store.has(sessionId)) throw new Error(`session "${sessionId}" already exists`)
    if (options !== undefined) {
      const { eventState } = options
      switch (eventState) {
        case 'detached':
        case 'shared-frozen': {
          const session = Session.fromRestore(
            sessionId,
            options.seed,
            options.meta,
            options.inheritedEventCount,
            eventState,
            this.projections,
          )
          attachments.set(session, null)
          return session
        }
        case undefined:
          break
        /* v8 ignore next -- closed-union exhaustiveness guard */
        default:
          assertNever(eventState, 'SessionStore.prepare event state')
      }
    }
    const header = buildSessionHeader(sessionId, options?.meta)
    const session = Session.create(sessionId, options?.seed, header, options?.inheritedEventCount, this.projections)
    attachments.set(session, null)
    return session
  }
  /* v8 ignore stop */

  /**
   * Construct a store-owned, unentered Session from data that no other Session
   * was constructed from, with the store's message interpreters. Pairs with
   * {@link enter} + {@link announce} like {@link prepare}.
   * @param data - writable data; the caller still owns it when this throws.
   * @param options.mode - `create` for new data, `restore` for opened stored data.
   * @returns the store-owned session, not yet entered and read-only until announced.
   * @throws if a session with the data's id already exists or surface replay fails.
   */
  prepareFromData(data: SessionData, options: { readonly mode: 'create' | 'restore' }): Session {
    const id = data.header.id
    if (this.store.has(id)) throw new Error(`session "${id}" already exists`)
    const session = Session.fromData(data, { mode: options.mode, projections: this.projections })
    attachments.set(session, null)
    return session
  }

  enter(session: SessionInterface): () => void {
    const id = session.id
    const carrier = scopeTarget(session, scopeOf(this.ctx))
    // This is the authoritative collision boundary after arbitrary unpublished
    // preparation. Only one exact same-id transaction can publish.
    if (this.store.has(id)) throw new Error(`session "${id}" already exists`)
    if (attachments.get(session) != null) throw new Error(`session "${id}" is already attached to a store`)
    const entry: SessionEntry = {
      id,
      session,
      carrier,
      emitCtx: this.ctx,
      announcement: 'pending',
      appending: false,
      detachRequested: false,
      detach: () => { this.detachEntered(entry) },
    }
    this.store.set(id, entry)
    attachments.set(session, entry)
    let entered = true
    const detach = (): void => {
      if (!entered) return
      entered = false
      // A lifecycle listener may own the advanced detach capability. Keep the
      // entry and its publication hooks live until synchronous creation or append
      // publication unwinds, then publish the paired disposal edge.
      if (entry.announcement === 'dispatching' || entry.appending) {
        entry.detachRequested = true
        return
      }
      entry.detach()
    }
    return detach
  }

  /** Remove one exact entered session and emit its paired disposal when announced. */
  private detachEntered(entry: SessionEntry): void {
    entry.detachRequested = false
    // A stale capability cannot remove observers or storage belonging to a
    // later same-id lifecycle.
    /* v8 ignore next -- enter() rejects replacement while this single-shot detach capability is live. */
    if (this.store.get(entry.id) !== entry) return
    this.store.delete(entry.id)
    attachments.set(entry.session, null)
    if (entry.announcement !== 'pending') this.emitDisposed(entry)
  }

  announce(session: SessionInterface): void {
    const entry = this.liveEntryFor(session)
    if (entry.announcement !== 'pending') {
      throw new Error(`session "${entry.id}" was already announced`)
    }
    // Partial creation dispatch still requires disposal on rollback; listeners
    // cannot recursively begin another announcement.
    const callbackArgs: unknown[] = [session]
    entry.announcement = 'dispatching'
    try {
      const callbacks = collectSessionCallbacks(this.ctx, [entry.carrier, 'session/created', session])
      for (const callback of callbacks) {
        // Synchronous throws intentionally propagate and veto publication; the
        // yielded detach then emits the paired disposal edge. An async function
        // is nevertheless assignable to a void listener, so observe its returned
        // promise: rejection is too late to roll back and must be logged instead
        // of becoming unhandled.
        const returned: unknown = callback(...callbackArgs)
        void Promise.resolve(returned).catch((error: unknown) => {
          this.ctx.logger.warn(`session "${entry.id}": session/created listener rejected: ${String(error)}`)
        })
      }
      entry.announcement = 'complete'
    } catch (error: unknown) {
      entry.announcement = 'failed'
      throw error
    } finally {
      if (entry.detachRequested) entry.detach()
    }
  }

  /** Emit the paired teardown notification with per-listener containment. */
  private emitDisposed(entry: SessionEntry): void {
    const callbackArgs: unknown[] = [entry.session]
    try {
      const callbacks = collectSessionCallbacks(this.ctx, [entry.carrier, 'session/disposed', entry.session])
      invokeContainedSessionObservers(this.ctx, 'session/disposed', entry.id, callbackArgs, callbacks)
    } catch (error: unknown) {
      // `emit()` aggregates listener failures; name their messages. Any other
      // thrown value keeps its own text so the containment log never throws.
      /* v8 ignore next -- the dispatch contract throws AggregateError */
      const members = error instanceof AggregateError ? ` [${error.errors.map(String).join('; ')}]` : ''
      this.ctx.logger.warn(`session "${entry.id}": session/disposed dispatch threw: ${String(error)}${members}`)
    }
  }

  async flush(session: SessionInterface): Promise<boolean> {
    const { carrier } = this.liveEntryFor(session)
    const callbackArgs: unknown[] = [session]
    const callbacks = collectSessionCallbacks(this.ctx, [carrier, 'session/flush', session])
    const results = await Promise.allSettled(callbacks.map((callback) => {
      try {
        return callback(...callbackArgs)
      } catch (error: unknown) {
        // Preserve the listener's exact rejection value; flush is a caller-owned
        // failure boundary, and Cordis listeners may throw arbitrary values.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(error)
      }
    }))
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failure !== undefined) throw failure.reason
    return callbacks.length > 0
  }

  /** Return the exact live entry; detached/prepared objects reject. */
  private liveEntryFor(session: SessionInterface): SessionEntry {
    const entry = attachments.get(session)
    if (entry == null || this.store.get(entry.id) !== entry) {
      throw new Error(`session "${session.id}" is not live in this store`)
    }
    return entry
  }

  get(id: SessionId): SessionInterface | undefined {
    return this.store.get(id)?.session
  }

  list(): SessionInterface[] {
    return [...this.store.values()].map(entry => entry.session)
  }

  /* v8 ignore start -- legacy fork API has no in-repository callers; data-backed construction owns fork semantics */
  fork(source: SessionForkSource, boundary?: SessionSeq, childSessionId?: SessionId): SessionInterface {
    if (childSessionId !== undefined && this.get(childSessionId) !== undefined) {
      throw new SessionForkError(`session "${childSessionId}" already exists`, 'SESSION_ALREADY_EXISTS')
    }
    const liveSource = this._resolveForkSource(source)
    // oxlint-disable-next-line typescript/no-deprecated -- Existing fork snapshot read; migration deferred.
    const events = liveSource.snapshotEvents()
    const resolved = this._forkBoundary(liveSource.id, events, boundary)
    const seed = resolved === undefined ? [] : buildForkSeed(events, resolved)
    return this.create(childSessionId, {
      seed,
      inheritedEventCount: SessionLogOffset(resolved === undefined ? 0 : resolved + 1),
      meta: {
        ...liveSource.header.cwd !== undefined ? { cwd: liveSource.header.cwd } : {},
        isSeeded: true,
      },
    })
  }

  private _forkBoundary(
    sessionId: SessionId, events: readonly SessionEvent[], requestedBoundary: SessionSeq | undefined,
  ): SessionSeq | undefined {
    const lastEvent = events.at(-1)
    let boundary: SessionSeq
    if (requestedBoundary !== undefined) {
      boundary = requestedBoundary
    } else {
      if (lastEvent === undefined) return undefined
      boundary = lastEvent.seq
    }
    if (!Number.isSafeInteger(boundary) || boundary < 0) {
      throw new SessionForkError(
        `fork boundary for session "${sessionId}" must be a non-negative safe integer, got ${String(boundary)}`,
        'INVALID_BOUNDARY',
      )
    }
    if (boundary >= events.length) {
      const lastSeq = lastEvent?.seq
      throw new SessionForkError(
        `fork boundary ${boundary} does not exist in session "${sessionId}" (last seq: ${lastSeq ?? 'none'})`,
        'INVALID_BOUNDARY',
      )
    }

    const boundaryEvent = events[boundary]
    if (boundaryEvent === undefined || boundaryEvent.seq !== boundary) {
      throw new SessionForkError(
        `fork boundary ${boundary} does not match a contiguous event seq in session "${sessionId}"`,
        'INVALID_BOUNDARY',
      )
    }
    return boundary
  }

  private _resolveForkSource(source: SessionForkSource): SessionInterface {
    if (typeof source === 'string') {
      const session = this.get(source)
      if (session === undefined) throw new SessionForkError(`session "${source}" not found`, 'SESSION_NOT_FOUND')
      return session
    }

    const live = this.get(source.id)
    if (live === undefined) {
      throw new SessionForkError(`session "${source.id}" not found`, 'SESSION_NOT_FOUND')
    }
    if (live !== source) throw new SessionForkError(`session "${source.id}" is not the live store instance`, 'SESSION_NOT_LIVE')
    return source
  }
  /* v8 ignore stop */

}

export default SessionStore
