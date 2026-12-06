/**
 * Service Definition and drive registry for the session-projection capability seam: the merge-extensible client-view type
 * table, the `ProjectionDefinition` state-driven computation unit contract,
 * and the `ctx.sessionProjections` registry that DRIVES every registered unit
 * forward eagerly over committed session events. Domain host plugins
 * contribute pure folds and optional client views; the framework owns the
 * subscription, the per-session watermark cache, and change notification;
 * carriers consume the snapshot read face and the change feed. Neither side
 * knows the other
 * (capability-seam three-way split). Design authority: the session-projection
 * RFC (.agents/notes/proposed/architecture/2026-07-27-session-projection-and-command-log.md).
 *
 * Whole-value event rule (load-bearing): a state-carrying log event MUST
 * carry the complete post-change state, never a bare delta — it keeps every
 * unit's transition trivially cheap and every served value self-describing.
 *
 * @module @deepseek-ai/dsh-session-projection
 */

import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import type { ZodType } from 'zod'
import { SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type {
  Session,
  SessionEvent,
  SessionHeader,
  SessionSeqCursor,
} from '@deepseek-ai/dsh-session'
import type { ReadonlySessionData } from '@deepseek-ai/dsh-session-data'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionProjections: SessionProjectionRegistry
  }
}

import type {
  SessionProjectionMap,
  SessionProjectionViewValue,
} from './types.ts'

export type {
  SessionProjectionMap,
  SessionProjectionSummaryExcluded,
  SessionProjectionSummaryExcludedKey,
  SessionProjectionSummaryValues,
  SessionProjectionViewValue,
  SessionProjectionViewValues,
} from './types.ts'

/** An effect-owned registration with a reader retained independently of registration. */
export interface ProjectionHandle<S> {
  /**
   * Read the current state, including after unregistering, by folding new
   * Session events with this handle's original unit. Do not mutate the live value.
   * After the final release, a read also advances the released cell that
   * `checkpoint(session)` serves, until the key registers again.
   * A unit whose transition threw stays at the prefix it accepted; reading it
   * throws that value.
   * @param session - Session whose committed events are folded.
   * @returns the projection state at the Session's current cursor.
   * @throws the value the unit's `apply` threw, once it has thrown for this Session.
   */
  stateOf(session: Session): S
  /**
   * Create a reader for one exact Session without reading state or preparing it.
   * The reader retains this unit after unregistration and owns no disposal.
   * @param session - Session whose committed events the bound reader folds.
   * @returns a synchronous callback with the same state and failures as `stateOf(session)`.
   */
  readerFor(session: Session): () => S
  /**
   * Unregister from global drives and snapshots without invalidating this reader.
   * @returns a promise that resolves when this registration is released.
   */
  dispose(): Promise<void>
}

/**
 * One domain's state-driven computation unit: a pure synchronous fold plus
 * declarations and an optional client view — never an opaque getter. The framework drives
 * `apply` on every committed session event; the domain holds no
 * subscriptions and owns only the computation. All functions MUST be
 * synchronous (an async unit would tear the carriers' consistency cut), and
 * `state` MUST be plain JSON (the persisted-cache precondition).
 */
export interface ProjectionDefinition<K extends string, S> {
  /** The projection key this unit owns. */
  key: K
  /** Validates persisted state before it seeds a fold. */
  stateSchema: ZodType<S>
  /**
   * State for the empty log and its immutable Session metadata.
   * @param header - immutable metadata for the Session being projected.
   * @param inheritedEventCount - exact fork-inherited prefix length.
   * @returns the initial state.
   */
  init(header: SessionHeader, inheritedEventCount: SessionLogOffset): NoInfer<S>
  /**
   * Pure transition: previous state + one committed event → next state. A
   * unit uninterested in an event MUST return the same state reference — an
   * unchanged reference (`Object.is`) produces zero downstream work.
   * @param state - the state covering all prior events.
   * @param event - the next committed session event.
   * @returns the next state (same reference when the event is not the unit's).
   */
  apply(state: NoInfer<S>, event: SessionEvent): NoInfer<S>
  /** Client view. Omit for host-only units. */
  wire?: K extends keyof SessionProjectionMap ? {
    /** Validates the wire payload before it leaves the host. */
    viewSchema: ZodType<SessionProjectionViewValue<SessionProjectionMap[K]>>
    /**
     * State → wire payload (the read-side projection). The live drive keeps
     * the two latest raw results and compares them with `Object.is`; an
     * object-valued view must reuse its reference to suppress publication
     * across internal-only state changes.
     * @param state - the current state.
     * @returns the whole current value for this unit's key.
     */
    view(state: NoInfer<S>): SessionProjectionViewValue<SessionProjectionMap[K]>
    /**
     * Whether a Session summary carries this unit; omitted means `true`.
     * Declare `false` on a key whose map entry carries the
     * `SessionProjectionSummaryExcluded` mark: the runtime key set follows this
     * field, while the client view type follows the mark.
     * @default true
     */
    summary?: boolean
  } : never
  /**
   * Non-negative persisted-cache invalidation version. Bump when state fields or fold
   * semantics change, except for optional additions whose absence preserves historical
   * meaning and whose old-checkpoint suffix replay matches full replay. Test that
   * equivalence before retaining a version; schema acceptance alone is insufficient.
   */
  stateVersion: number
}

/**
 * Change-feed listener: one unit's raw `view` result changed by `Object.is`
 * for one session, or this view pass compared the unit for the first time.
 * `value` is the schema-validated output; `seq` is the unit's watermark at
 * emission: the driven event's seq, the log position the value reflects through.
 */
export type ProjectionChangeListener = (
  session: Session,
  key: Extract<keyof SessionProjectionMap, string>,
  value: unknown,
  seq: SessionSeq,
) => void

/**
 * Event-level change-feed listener: one driven event changed the raw `view`
 * result of at least one client-visible unit by `Object.is`, or compared a
 * unit for the first time, for one session.
 * `changes` holds one entry per such unit in registration order, each with the
 * unit's `key` and its schema-validated view as `val`; `seq` is the seq of the
 * driven event, the log position the values reflect through.
 */
export type ProjectionEventChangeListener = (
  session: Session,
  changes: readonly { readonly key: Extract<keyof SessionProjectionMap, string>; readonly val: unknown }[],
  seq: SessionSeq,
) => void

/**
 * One read's client-visible key selection: an explicit key list, or a derived
 * set such as {@link SessionProjectionRegistry.summaryKeys}. A set is used as
 * given; only a list is copied into one.
 */
export type ProjectionKeySelection =
  | readonly Extract<keyof SessionProjectionMap, string>[]
  | ReadonlySet<Extract<keyof SessionProjectionMap, string>>

/**
 * Narrow one key selection to the set a read loop consults. A caller that
 * already holds a set (such as `summaryKeys()`) is served without a copy; only
 * an explicit list allocates.
 * @param keys - the caller's selection, or `undefined` for every key.
 * @returns the selection as a set, or `undefined` when no selection was given.
 */
function selectedKeys(keys: ProjectionKeySelection | undefined): ReadonlySet<string> | undefined {
  if (keys === undefined) return undefined
  return keys instanceof Set ? keys : new Set<string>(keys)
}

/**
 * Position and registration status of one key a {@link ProjectionSnapshot} read.
 */
export interface ProjectionStateMeta {
  /** Seq of the last event folded into the served state; for a stopped unit, the end of the prefix it accepted. */
  seq: SessionSeqCursor
  /** The unit's `stateVersion` that produced the state. */
  stateVersion: number
  /** Whether a live registration still advances this key. Always `true` here: a released unit appears in no snapshot. */
  registered: boolean
  /**
   * Whether the unit's transition threw on the event after {@link seq}. The key then stays at
   * `seq` for this Session: its state is the prefix the transition accepted, and no later event
   * reaches it. The thrown value is the read's `error`.
   */
  error: boolean
}

/**
 * One consistent read cut over one session. `asOfSeq` is the shared watermark —
 * the seq of the last event every live value reflects (`-1` for an empty log).
 * `values` holds the client-visible units only; `meta` covers every key the read
 * folded or decoded, so a selection-free fold also reports its host-only keys.
 */
export interface ProjectionSnapshot {
  /** Seq of the last event the values reflect; -1 for an empty log. A stopped key's value reflects only `meta[key].seq`. */
  asOfSeq: SessionSeqCursor
  /** Whole current client value per registered key. */
  values: Partial<SessionProjectionMap>
  /** Position and status per key the read folded or decoded; a superset of the `values` keys. */
  meta: Record<string, ProjectionStateMeta>
  /**
   * The value the first stopped key among those in `values` threw, present exactly when
   * such a key failed; a caller that treats any failed transition as its own failure throws
   * it. A Host-only key's stop shows in `meta` only, so a client-visible read never fails
   * for a unit it does not serve.
   */
  error?: unknown
}

/**
 * One unit's checkpoint: its internal state (plain JSON by the unit
 * contract), the seq of the last event folded into it, and the unit
 * `stateVersion` that produced it — the persisted projection-cache row
 * `(sessionId, key, ver, seq, val)` minus the two outer keys. A row is
 * never authoritative, only a fold shortcut: `restore` discards it on a
 * version mismatch or when it claims events past the stored log end.
 */
export interface ProjectionCheckpointRow {
  /** The registering unit's `stateVersion` at fold time. */
  ver: number
  /** Seq of the last event folded into `val`; -1 for the empty log. */
  seq: SessionSeqCursor
  /** The unit's internal state — plain JSON per the unit contract. */
  val: unknown
}

/** Checkpoint rows keyed by projection key (one session's persisted cache value). */
export type ProjectionCheckpoint = Record<string, ProjectionCheckpointRow>

/** Type-erased unit view the drive machinery works with (the registration contract already proved the typed form). */
interface ErasedDefinition {
  key: string
  stateSchema: { parse(value: unknown): unknown }
  init(header: SessionHeader, inheritedEventCount: SessionLogOffset): unknown
  apply(state: unknown, event: SessionEvent): unknown
  wire: {
    viewSchema: { parse(value: unknown): unknown }
    view(state: unknown): unknown
    /** Whether a Session summary carries this unit (false when the unit declared `summary: false`). */
    summary: boolean
  } | undefined
  stateVersion: number
}

/** Per-session per-unit watermark, the view pass's comparison point, and fixed live-drive view buffer. */
interface UnitCell {
  state: unknown
  /** Seq of the last event `apply` accepted (regardless of change). */
  observedSeq: SessionSeqCursor
  /**
   * The state reference `publishView` last compared; moved only by that pass. No construction site
   * sets it: an absent property means never compared, so a read cannot consume a publication and the
   * unit's first driven event publishes its current view.
   */
  previousState?: unknown
  /** `[previousView, currentView]`; undefined slots mean no cached comparison. */
  readonly views: [unknown, unknown]
  /** Set when `apply` threw on the event after `observedSeq`; the cell then folds nothing more. */
  failure?: { readonly error: unknown }
}

/**
 * One shared unit and its per-session cells. After the final release the entry
 * stays in the table as a released predecessor until its key registers again,
 * keeping its definition closures referenced; acquired readers retain it beyond
 * that replacement.
 *
 * `refs` exists because one unit definition already serves every session — the
 * cells are keyed by each session's data view — while registrants are per-session:
 * an agent preset mounts the same tool package once per agent, so N sessions
 * on one preset register the same key N times. Without a count the first
 * registrant would own the disposer, and its session ending would strip the
 * projection from every other live session.
 */
interface Registration {
  readonly def: ErasedDefinition
  readonly cells: WeakMap<ReadonlySessionData, UnitCell>
  /**
   * Live registrants sharing this unit. `0` marks a released predecessor: only
   * `checkpoint()` reads its cells through the registry, while a retained handle
   * read can still advance them.
   */
  refs: number
}

/**
 * The registry key of a Session or session data: its data's read-only view.
 * A view passed directly is its own key.
 */
function viewOf(source: Session | ReadonlySessionData): ReadonlySessionData {
  return 'readonlyView' in source ? source.readonlyView() : source
}

/** Convert a log offset to the inclusive cursor immediately before it. */
function cursorBefore(offset: SessionLogOffset): SessionSeqCursor {
  return offset === 0 ? -1 : SessionSeq(offset - 1)
}

/** The meta of one live unit's cell. */
function metaOf(def: ErasedDefinition, cell: UnitCell): ProjectionStateMeta {
  return { seq: cell.observedSeq, stateVersion: def.stateVersion, registered: true, error: cell.failure !== undefined }
}

/**
 * `ctx.sessionProjections`: the projection unit table and its drive. The
 * service subscribes to `session/event` once and runs two passes: `deriveState`
 * folds every registered unit's state through the event, then `publishView`
 * compares each client-visible unit's state with the reference it last compared
 * and notifies the change feed only when its raw view changes by `Object.is`.
 * Cells build lazily — a unit registered after events flowed, or a session
 * older than the registry, folds `init` over the in-memory log on first
 * touch (event or read). Consumers declare `sessionProjections` as a required
 * injection, await registration during activation, and retain its ready handle.
 * A transition that throws stops its unit for that Session at the event
 * before the throw: the cell keeps the accepted prefix and folds nothing
 * more, while other units keep driving; a stop met by the state pass is
 * warned once. Reads report the stopped unit through the snapshot's `meta`/`error`,
 * handle reads throw the value, and checkpoints keep its row at the stopped seq.
 * Registrants sharing a key share one unit and are counted. The last release
 * removes the unit from live drives, restores, and client snapshots, while
 * checkpoints keep each Session's last cell of it until the key registers
 * again and the new unit refolds the log; retained handles still fold new
 * events on demand using the original unit.
 */
export class SessionProjectionRegistry extends Service {
  private readonly registrations = new Map<string, Registration>()
  /** Stable summary key set; dropped whenever the key table changes. */
  private summaryKeySet: ReadonlySet<Extract<keyof SessionProjectionMap, string>> | undefined
  private readonly listeners = new Set<ProjectionChangeListener>()
  private readonly eventListeners = new Set<ProjectionEventChangeListener>()
  /** Keys whose deprecated registry-level read has already been reported. */
  private readonly deprecatedStateOfKeys = new Set<string>()

  /**
   * Create and install the registry as `ctx.sessionProjections`.
   * @param ctx - Cordis context that owns the service.
   */
  constructor(ctx: Context) {
    super(ctx, 'sessionProjections')
    ctx.on('session/created', (session: Session) => {
      if (session.seq !== 0) return
      const view = session.readonlyView()
      for (const registration of this.registrations.values()) {
        if (registration.refs === 0) continue
        if (registration.cells.has(view)) continue
        registration.cells.set(view, {
          state: registration.def.init(session.header, session.inheritedEventCount),
          observedSeq: -1,
          views: [undefined, undefined],
        })
      }
    })
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      this.deriveState(session, event)
      this.publishView(session, event)
    })
  }

  /**
   * Register one domain's unit on the calling context's fiber. Fiber or handle
   * disposal releases one reference; the final release removes live participation.
   * Retained handles remain readable after release.
   * Callers must await registration before publishing consumers; registration may perform asynchronous work.
   * @param definition - key, state schema, pure unit functions, and stateVersion.
   * @returns an awaitable yielding a ready handle; the callable runtime value is deprecated.
   */
  register<K extends keyof SessionProjectionMap, S>(
    definition: Omit<ProjectionDefinition<K, S>, 'wire'> & {
      wire: NonNullable<ProjectionDefinition<K, S>['wire']>
    },
  ): Promise<ProjectionHandle<S>>
  /**
   * Register one host-only unit. Its state is omitted from client snapshots
   * and always checkpointed like every other unit.
   * Callers must await registration before publishing consumers; registration may perform asynchronous work.
   * @param definition - key, state schema, pure unit functions, and stateVersion.
   * @returns an awaitable yielding a ready handle; the callable runtime value is deprecated.
   */
  register<K extends string, S>(
    definition: ProjectionDefinition<K, S> & { key: Exclude<K, keyof SessionProjectionMap> },
  ): Promise<ProjectionHandle<S>>
  /** Legacy runtime behavior: [plugin compatibility](../README.md#deprecated-plugin-compatibility). */
  register<K extends string, S>(
    definition: ProjectionDefinition<K, S>,
  ): Promise<ProjectionHandle<S>> {
    const owner = this.ctx
    // Replaced by the effect disposer unless registration fails before its effect exists.
    let dispose: () => Promise<void> = () => Promise.resolve()
    const ready = this.acquire(definition, (release) => { dispose = release })
    let observed = false
    // A legacy caller may never observe the result. Report its rejection instead of leaving an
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
    const promise: Promise<ProjectionHandle<S>> = {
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
    // Return the effect disposer itself, as the synchronous API did, so a composing effect adopts it.
    // The assigned then() replaces the disposer's own awaitable disposal: awaiting yields the handle.
    // The toStringTag completes the Promise members, so Object.prototype.toString reports a Promise.
    return Object.assign(dispose, promise)
  }

  /** Install one unit; `onEffect` receives its release before the asynchronous handoff. */
  private async acquire<K extends string, S>(
    definition: ProjectionDefinition<K, S>,
    onEffect: (release: () => Promise<void>) => void,
  ): Promise<ProjectionHandle<S>> {
    const wire = definition.wire as {
      viewSchema: ZodType
      view(state: S): unknown
      summary?: boolean
    } | undefined
    const erased: ErasedDefinition = {
      key: definition.key,
      stateSchema: definition.stateSchema,
      init: (header, inheritedEventCount) => definition.init(header, inheritedEventCount),
      apply: (state, event) => definition.apply(state as S, event),
      // The summary mark has no runtime representation: `wire.view` and
      // `viewSchema` are already typed with the mark stripped, so this erase
      // only widens the state type. `summary` carries the declared membership
      // into the erased unit, where the key set reads it.
      wire: wire === undefined
        ? undefined
        : { viewSchema: wire.viewSchema, view: state => wire.view(state as S), summary: wire.summary !== false },
      stateVersion: definition.stateVersion,
    }
    if (!Number.isSafeInteger(definition.stateVersion) || definition.stateVersion < 0) {
      throw new Error(`session projection ${JSON.stringify(definition.key)} stateVersion must be a non-negative integer, got ${String(definition.stateVersion)}`)
    }
    let registration!: Registration
    const dispose = this.ctx.effect(() => {
      const key = erased.key
      const existing = this.registrations.get(key)
      if (existing === undefined || existing.refs === 0) {
        registration = { def: erased, cells: new WeakMap(), refs: 1 }
        this.registrations.set(key, registration)
        this.summaryKeySet = undefined
      } else {
        if (existing.def.stateVersion !== erased.stateVersion) {
          throw new Error(`session projection key ${JSON.stringify(key)} is already registered at stateVersion ${String(existing.def.stateVersion)}; refusing to share it with stateVersion ${String(erased.stateVersion)}`)
        }
        if (existing.def.wire?.summary !== erased.wire?.summary) {
          throw new Error(`session projection key ${JSON.stringify(key)} is already registered with summary=${String(existing.def.wire?.summary)}; refusing to share it with summary=${String(erased.wire?.summary)}`)
        }
        existing.refs += 1
        registration = existing
      }
      return () => {
        registration.refs -= 1
        if (registration.refs === 0) {
          this.summaryKeySet = undefined
        }
      }
    }, 'sessionProjections.register()')
    onEffect(dispose)
    // Observe disposal during the asynchronous registration handoff before exposing a reader.
    await Promise.resolve()
    this.ctx.fiber.assertActive()
    const handle: ProjectionHandle<S> = {
      async dispose() {
        await dispose()
      },
      stateOf: (session) => {
        const cell = this.cellFor(registration, session.readonlyView())
        if (cell.failure !== undefined) throw cell.failure.error
        return cell.state as S
      },
      readerFor: session => () => handle.stateOf(session),
    }
    return handle
  }

  /**
   * Read a currently registered unit after materializing every registered
   * unit at the Session cursor. Unrelated wire views are not produced.
   * The returned state is live; do not mutate it. A released key has no value.
   * The first read of each key logs one deprecation warning per registry.
   * @param session - Session whose committed events are folded.
   * @param key - key of the registered projection.
   * @returns the current state, or `undefined` when the unit is not registered.
   * @throws the value the unit's `apply` threw, once it has thrown for this Session.
   * @deprecated Use an awaited registration's `handle.stateOf(session)` or the owning domain service.
   */
  stateOf(session: Session, key: string): unknown {
    if (!this.deprecatedStateOfKeys.has(key)) {
      this.deprecatedStateOfKeys.add(key)
      this.ctx.logger.warn(`sessionProjections.stateOf(session, ${JSON.stringify(key)}) is deprecated; read handle.stateOf(session) from an awaited registration, or use the owning domain service`)
    }
    const registration = this.registrations.get(key)
    if (registration === undefined || registration.refs === 0) return undefined
    const view = session.readonlyView()
    this.materializeCells(view)
    const cell = this.cellFor(registration, view)
    if (cell.failure !== undefined) throw cell.failure.error
    return cell.state
  }

  /**
   * Subscribe to the change feed. The registration is an effect on the
   * calling context's fiber.
   * @param listener - called once per client-visible unit whose raw view changed by `Object.is` or that this pass
   *   compares for the first time, per driven event; `seq` is the driven event's seq, the watermark the value reflects through.
   * @returns the exact disposer that unsubscribes.
   */
  onChanged(listener: ProjectionChangeListener): () => void {
    const dispose = this.ctx.effect(() => {
      this.listeners.add(listener)
      return () => {
        this.listeners.delete(listener)
      }
    }, 'sessionProjections.onChanged()')
    return () => void dispose()
  }

  /**
   * Subscribe to the event-level change feed. The registration is an effect on
   * the calling context's fiber. The listener runs synchronously inside the
   * committed event's `session/event` handling, once after every unit has been
   * driven and after every {@link onChanged} call for that event. If an
   * {@link onChanged} listener throws during that drive, the listener still
   * receives the changes made before the throw.
   * @param listener - called once per driven event that changed at least one client-visible unit's raw view by
   *   `Object.is`, or compared one for the first time; `seq` is that event's seq, the watermark the values reflect through.
   * @returns the exact disposer that unsubscribes.
   */
  onEventChanged(listener: ProjectionEventChangeListener): () => void {
    const dispose = this.ctx.effect(() => {
      this.eventListeners.add(listener)
      return () => {
        this.eventListeners.delete(listener)
      }
    }, 'sessionProjections.onEventChanged()')
    return () => void dispose()
  }

  /**
   * {@link snapshotData} for a Session's data.
   * @param session - the session whose projection values are read.
   * @param keys - optional key selection; only these units are computed.
   * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
   */
  snapshot(session: Session, keys?: ProjectionKeySelection): ProjectionSnapshot {
    return this.snapshotData(session.readonlyView(), keys)
  }

  /**
   * One consistent cut over the selected registered units for one session, read from
   * the watermark cache (missing cells fold lazily over the in-memory log).
   * Only the selected units are computed; a selection-free read folds every
   * registered unit, reporting Host-only units in `meta` without a value.
   * Fully synchronous — every value and `asOfSeq` reflect the same log
   * position. Each value passes its unit's `viewSchema` before leaving.
   * A unit whose transition threw does not fail the read: its value is the
   * view of the prefix it accepted, its `meta.error` is `true`, and the first
   * such client-visible unit's thrown value is the snapshot's `error`.
   * @param data - the session data's view (`readonlyView()`); state is keyed by it.
   * @param keys - optional key selection; only these units are computed.
   * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
   */
  snapshotData(
    data: ReadonlySessionData,
    keys?: ProjectionKeySelection,
  ): ProjectionSnapshot {
    const values: Record<string, unknown> = {}
    const meta: Record<string, ProjectionStateMeta> = {}
    let failure: UnitCell['failure']
    const selected = selectedKeys(keys)
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      if (selected !== undefined && !selected.has(registration.def.key)) continue
      const cell = this.cellFor(registration, data)
      meta[registration.def.key] = metaOf(registration.def, cell)
      if (registration.def.wire === undefined) continue
      failure ??= cell.failure
      values[registration.def.key] = this.viewCell(registration, cell)
    }
    return { asOfSeq: cursorBefore(data.seq), values, meta, ...failure }
  }

  /**
   * Read only already-materialized client-visible cells without folding history.
   * Values may trail the live Session and are therefore hints, not a complete
   * baseline. Missing cells are omitted.
   * @param session - attached Session whose cached cells are inspected.
   * @param keys - optional wire keys to view.
   * @returns the lowest common cached cut, or `undefined` when no wire cell exists.
   * @deprecated Returns only values another read already computed and may omit keys; never use it to decide behavior.
   *   Use snapshot(session, keys) for complete values, or a retained handle for host state.
   */
  cachedSnapshot(
    session: Session,
    keys?: ProjectionKeySelection,
  ): ProjectionSnapshot | undefined {
    const values: Record<string, unknown> = {}
    const meta: Record<string, ProjectionStateMeta> = {}
    let failure: UnitCell['failure']
    let asOfSeq: SessionSeqCursor | undefined
    const selected = selectedKeys(keys)
    const view = session.readonlyView()
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      if (registration.def.wire === undefined) continue
      if (selected !== undefined && !selected.has(registration.def.key)) continue
      const cell = registration.cells.get(view)
      if (cell === undefined) continue
      values[registration.def.key] = this.viewCell(registration, cell)
      meta[registration.def.key] = metaOf(registration.def, cell)
      failure ??= cell.failure
      if (asOfSeq === undefined || cell.observedSeq < asOfSeq) {
        asOfSeq = cell.observedSeq
      }
    }
    return asOfSeq === undefined ? undefined : { asOfSeq, values, meta, ...failure }
  }

  /**
   * The keys a Session summary carries: every registered client-visible key
   * whose unit does not declare `summary: false`. The returned set is stable —
   * the same instance on every call — until a registration or its disposal
   * changes the key table, so a consumer may hold it across rows. Callers pass
   * it to a key-taking read face such as `snapshot(session, summaryKeys())`
   * or `viewCheckpoint(rows, summaryKeys())`; those faces use the set as-is.
   * @returns the current summary key set; do not mutate it.
   */
  summaryKeys(): ReadonlySet<Extract<keyof SessionProjectionMap, string>> {
    this.summaryKeySet ??= this.deriveSummaryKeys()
    return this.summaryKeySet
  }

  /** Rebuild the summary key set from the current registrations. */
  private deriveSummaryKeys(): ReadonlySet<Extract<keyof SessionProjectionMap, string>> {
    const keys = new Set<Extract<keyof SessionProjectionMap, string>>()
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      if (registration.def.wire === undefined || !registration.def.wire.summary) continue
      keys.add(registration.def.key as Extract<keyof SessionProjectionMap, string>)
    }
    return keys
  }

  /**
   * State-level checkpoint of every persisted unit for one session, read
   * from the watermark cache (missing cells fold lazily over the in-memory
   * log). This is the write side of the persisted projection cache: the
   * returned rows are the `(key → {ver, seq, val})` part of the durable
   * `(sessionId, key, ver, seq, val)`
   * rows. Every `val` is a DETACHED structured clone — never the live
   * cell reference: the watermark cache is this registry's authoritative
   * mutable state, and a caller reaching the live reference could corrupt
   * every subsequent snapshot and frame through it (plain JSON by the unit
   * contract, so the clone is total).
   * A released unit contributes the Session's last cell. The registry no
   * longer advances that cell, while a retained handle read still advances it
   * forward, so a writer running after a plugin unloads keeps that unit's
   * latest state; a Session that has no cell of it gets no row. {@link restore}
   * folds only live units, so its refreshed rows omit released units.
   * A unit whose transition threw keeps its row at the seq it stopped at:
   * the accepted prefix is exact up to there, and a later fold seeded from it
   * stops at the same event.
   * @param session - the session whose unit states are checkpointed.
   * @returns one row per registered key, plus one per released key with a cell for this Session.
   */
  checkpoint(session: Session): ProjectionCheckpoint {
    const rows: ProjectionCheckpoint = {}
    const view = session.readonlyView()
    for (const registration of this.registrations.values()) {
      const cell = registration.refs === 0
        ? registration.cells.get(view)
        : this.cellFor(registration, view)
      if (cell === undefined) continue
      rows[registration.def.key] = {
        ver: registration.def.stateVersion,
        seq: cell.observedSeq,
        val: structuredClone(cell.state),
      }
    }
    return rows
  }

  /**
   * The stored seq a {@link restore} tail read over `checkpoint` must start
   * at: one event BELOW the lowest usable watermark (a row is usable when
   * its `ver` matches the live unit's `stateVersion`; an absent or mismatched row
   * pulls the floor to `0` — that key must refold the full log). The
   * one-below anchor is load-bearing: the tail then proves how far the
   * stored log still extends, so {@link restore} can detect a log that
   * shrank below a row's watermark (crash-repair truncation) instead of
   * serving the stale row as current — an empty tail read from the anchor
   * yields an end below every watermark and the restore rejects for a full
   * re-read.
   * @param checkpoint - persisted rows for one session (possibly stale or empty).
   * @returns the offset for the stored-log suffix read (`SessionHandle.read`),
   *   or `undefined` when no live unit is registered (released predecessors do not count; no read needed —
   *   {@link restore} would serve empty values regardless).
   */
  restoreFloor(checkpoint: ProjectionCheckpoint): SessionLogOffset | undefined {
    let floor: number | undefined
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      const row = checkpoint[registration.def.key]
      const need = row !== undefined && row.ver === registration.def.stateVersion
        ? Math.max(row.seq + 1, 0)
        : 0
      floor = floor === undefined ? need : Math.min(floor, need)
    }
    return floor === undefined ? undefined : SessionLogOffset(Math.max(floor - 1, 0))
  }

  /**
   * View a checkpoint's rows without any log read: for every registered
   * client-visible unit whose row's `ver` matches, serve the schema-validated
   * `view` of the schema-validated stored state; mismatched, malformed, or absent rows leave their key
   * absent (a cold or listing consumer treats it as not-yet-available and a
   * fuller read path refolds it). The zero-I/O rung of the read ladder —
   * values are as stale as their rows, never wrong.
   * @param checkpoint - persisted rows for one session (possibly stale or empty).
   * @param keys - optional wire keys to view.
   * @returns whole values per key with a usable row; empty when none.
   */
  viewCheckpoint(
    checkpoint: ProjectionCheckpoint,
    keys?: ProjectionKeySelection,
  ): Partial<SessionProjectionMap> {
    const values: Record<string, unknown> = {}
    const selected = selectedKeys(keys)
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      const def = registration.def
      if (def.wire === undefined) continue
      if (selected !== undefined && !selected.has(def.key)) continue
      const row = checkpoint[def.key]
      if (row === undefined || row.ver !== def.stateVersion) continue
      let state: unknown
      try {
        state = def.stateSchema.parse(row.val)
      } catch {
        continue
      }
      values[def.key] = def.wire.viewSchema.parse(def.wire.view(state))
    }
    return values
  }

  /**
   * Cold read: fold every persisted unit over a stored log suffix, seeding
   * each from its checkpoint row when usable — the one read recipe (cached
   * state + forward tail replay + `view`) applied without a live `Session`.
   * Call with the stored events at or past `restoreFloor(checkpoint)` (a
   * `SessionHandle.read` slice) and that same floor as
   * `baseSeq`; the floor's one-below anchor makes the supplied end honest,
   * so a shrunk log is detected here. A row is usable iff its
   * `ver` matches the live unit's `stateVersion`, it does not predate `baseSeq`
   * (`seq >= baseSeq - 1`), and it does not claim events past the
   * supplied end (`seq <= endSeq`); an unusable row is discarded
   * and its key refolds from `init` — which is only sound over the full
   * log, so a discarded row with `baseSeq > 0` throws (the caller re-reads
   * from seq 0, e.g. after a crash-repair truncation shrank the log below
   * a row's watermark). Over the full log a row the unit's `stateSchema`
   * rejects or that its transition cannot fold through is discarded the same
   * way, key by key. A transition that throws while folding from `init`
   * stops that key at the prefix it accepted, as a live fold would: the
   * snapshot reports it through `meta`/`error`, serves the accepted prefix,
   * and the refreshed row sits at the stopped seq. A row whose folded result
   * the `viewSchema` rejects is discarded the same way over the full log; a
   * rejected view of the `init`-folded state, or any rejection over a suffix,
   * still throws.
   * @param checkpoint - persisted rows for one session (possibly stale or empty).
   * @param events - the stored events with `seq >= baseSeq`, in seq order.
   * @param baseSeq - the seq `events` starts at (its first event's seq when non-empty).
   * @param header - immutable metadata for the Session being restored.
   * @param inheritedEventCount - exact fork-inherited prefix length supplied to unit initialization.
   * @returns the snapshot cut at the supplied log end (`asOfSeq` is the last
   *   supplied event's seq, `baseSeq - 1` for an empty tail) plus the
   *   refreshed checkpoint rows at that cut, ready for a durable write-back.
   *   The rows cover live units only: a released unit has no cell for a log
   *   folded without a live `Session`, so a write-back of them omits it.
   */
  restore(
    checkpoint: ProjectionCheckpoint,
    events: readonly SessionEvent[],
    baseSeq: SessionLogOffset,
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
  ):
  { snapshot: ProjectionSnapshot; checkpoint: ProjectionCheckpoint } {
    const endSeq: SessionSeqCursor = events.at(-1)?.seq ?? cursorBefore(baseSeq)
    const beforeBase = cursorBefore(baseSeq)
    const values: Record<string, unknown> = {}
    const meta: Record<string, ProjectionStateMeta> = {}
    let failure: UnitCell['failure']
    const refreshed: ProjectionCheckpoint = {}
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      const def = registration.def
      const row = checkpoint[def.key]
      const usable = row !== undefined
        && row.ver === def.stateVersion
        && row.seq >= beforeBase
        && row.seq <= endSeq
      if (!usable && baseSeq > 0) {
        throw new Error(
          `session projection ${JSON.stringify(def.key)} cannot restore from seq ${baseSeq}: `
          + 'its checkpoint row is missing, version-mismatched, or beyond the supplied log end; re-read from seq 0',
        )
      }
      let seeded = usable
      let state: unknown
      try {
        state = usable ? def.stateSchema.parse(row.val) : def.init(header, inheritedEventCount)
      } catch (error: unknown) {
        // Over a suffix the row is the only start; over the full log the key starts from `init` instead.
        if (!usable || baseSeq > 0) throw error
        seeded = false
        state = def.init(header, inheritedEventCount)
      }
      const from = usable ? row.seq : beforeBase
      let observedSeq: SessionSeqCursor = seeded ? from : beforeBase
      let stop: UnitCell['failure']
      let view: unknown
      for (let index = observedSeq - baseSeq + 1; index <= events.length; index++) {
        const event = events[index]
        const expectedSeq = SessionSeq(baseSeq + index)
        if (event === undefined && index < events.length || event !== undefined && event.seq !== expectedSeq) {
          throw new Error(`session projection ${JSON.stringify(def.key)} cannot restore across missing seq ${String(expectedSeq)}`)
        }
        try {
          // The step past the last event views the folded state; a view the schema rejects is a bad result too.
          if (event === undefined) view = def.wire === undefined ? undefined : def.wire.viewSchema.parse(def.wire.view(state))
          else state = def.apply(state, event)
        } catch (error: unknown) {
          // A row the unit cannot fold or view through the full log is discarded like a rejected one: start over from `init`.
          if (seeded && baseSeq === 0) {
            seeded = false
            state = def.init(header, inheritedEventCount)
            observedSeq = beforeBase
            index = beforeBase - baseSeq
            continue
          }
          if (event === undefined) throw error
          stop = { error }
          break
        }
        if (event !== undefined) observedSeq = expectedSeq
      }
      const cell: UnitCell = { state, observedSeq, views: [undefined, undefined], ...stop === undefined ? {} : { failure: stop } }
      if (def.wire !== undefined) {
        values[def.key] = stop === undefined ? view : this.viewCell(registration, cell)
        failure ??= stop
      }
      meta[def.key] = metaOf(def, cell)
      refreshed[def.key] = { ver: def.stateVersion, seq: observedSeq, val: state }
    }
    return {
      snapshot: { asOfSeq: endSeq, values, meta, ...failure },
      checkpoint: refreshed,
    }
  }

  /**
   * Restore an exact cut as {@link restore} does and install its states on the
   * supplied prepared Session, a unit {@link restore} stopped included, stopped
   * at the same prefix. A later publication reuses these cells; ordinary live
   * reads and event drive advance any constructor-owned suffix exactly once.
   * A cell is served as it is when it represents the cut: a live cell at the
   * cut's seq, or a stopped cell whose failing event lies inside the cut.
   * @param session - exact prepared Session or read-only session data that owns the restored log prefix;
   *   states are keyed by its data's view.
   * @param checkpoint - persisted rows for this Session lifecycle.
   * @param events - exact events at the observation cut.
   * @param baseSeq - first supplied event sequence.
   * @returns all projection values at the supplied cut, with `meta`/`error` as {@link restore} reports them.
   */
  hydrate(
    session: Session | ReadonlySessionData,
    checkpoint: ProjectionCheckpoint,
    events: readonly SessionEvent[],
    baseSeq: SessionLogOffset,
  ): ProjectionSnapshot {
    const endSeq: SessionSeqCursor = events.at(-1)?.seq ?? cursorBefore(baseSeq)
    const view = viewOf(session)
    let complete = true
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      const current = registration.cells.get(view)
      // A stopped cell represents the cut only when the event it stopped on lies inside it.
      const atCut = current !== undefined
        && (current.failure === undefined ? current.observedSeq === endSeq : current.observedSeq < endSeq)
      if (!atCut) {
        complete = false
        break
      }
    }
    if (complete) {
      const values: Record<string, unknown> = {}
      const meta: Record<string, ProjectionStateMeta> = {}
      let failure: UnitCell['failure']
      for (const registration of this.registrations.values()) {
        if (registration.refs === 0) continue
        const current = registration.cells.get(view) as UnitCell
        meta[registration.def.key] = metaOf(registration.def, current)
        if (registration.def.wire === undefined) continue
        failure ??= current.failure
        values[registration.def.key] = this.viewCell(registration, current)
      }
      return { asOfSeq: endSeq, values, meta, ...failure }
    }
    const restored = this.restore(
      checkpoint,
      events,
      baseSeq,
      view.header,
      view.inheritedEventCount,
    )
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      const row = restored.checkpoint[registration.def.key]
      /* v8 ignore next -- restore() writes a row for every registration in the same synchronous pass. */
      if (row === undefined) continue
      const current = registration.cells.get(view)
      if (current !== undefined && current.observedSeq > row.seq) continue
      const cell: UnitCell = { state: row.val, observedSeq: row.seq, views: [undefined, undefined] }
      registration.cells.set(view, cell)
      // A stopped unit's row ends at the event before the throw: meet it again so the cell records the stop.
      if (restored.snapshot.meta[registration.def.key]?.error === true) this.advanceCell(registration.def, cell, view, endSeq)
    }
    return restored.snapshot
  }

  /** Materialize every registered unit cell at the Session's current cursor. */
  private materializeCells(view: ReadonlySessionData): void {
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      this.cellFor(registration, view)
    }
  }

  /** Fold one unit from init over `events`, producing a cell watermarked at the last accepted event. */
  private buildCell(
    def: ErasedDefinition,
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
    events: readonly SessionEvent[],
  ): UnitCell {
    let state = def.init(header, inheritedEventCount)
    let observedSeq: SessionSeqCursor = -1
    for (const event of events) {
      try {
        state = def.apply(state, event)
      } catch (error: unknown) {
        return { state, observedSeq, views: [undefined, undefined], failure: { error } }
      }
      observedSeq = event.seq
    }
    return { state, observedSeq, views: [undefined, undefined] }
  }

  /** Read (or lazily build, folding the full in-memory log) one unit's cell. */
  private cellFor(registration: Registration, view: ReadonlySessionData): UnitCell {
    let cell = registration.cells.get(view)
    if (cell === undefined) {
      cell = this.buildCell(
        registration.def,
        view.header,
        view.inheritedEventCount,
        view.snapshotEvents(),
      )
      registration.cells.set(view, cell)
    } else {
      this.advanceCell(registration.def, cell, view, cursorBefore(view.seq))
    }
    return cell
  }

  /** Advance one existing cell through a contiguous Session prefix; a stopped cell stays where it is. */
  private advanceCell(
    def: ErasedDefinition,
    cell: UnitCell,
    view: ReadonlySessionData,
    throughSeq: SessionSeqCursor,
  ): void {
    if (cell.failure !== undefined || cell.observedSeq >= throughSeq) return
    for (let seq = cell.observedSeq + 1; seq <= throughSeq; seq++) {
      const event = view.eventAt(SessionSeq(seq))
      /* v8 ignore next 3 -- throughSeq never exceeds the committed log, whose seqs are contiguous by the Session invariant. */
      if (event === undefined || event.seq !== seq) {
        throw new Error(`session projection ${JSON.stringify(def.key)} cannot advance across missing seq ${String(seq)}`)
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

  /**
   * State pass of the eager drive: fold every registered unit through the
   * committed event — lazily build or catch up its cell over the log prefix,
   * then apply — advancing only `state` and `observedSeq`; `previousState` and
   * `views` belong to {@link publishView}. A unit whose transition throws stops
   * at the event before, is warned once, and folds nothing more.
   */
  private deriveState(session: Session, event: SessionEvent): void {
    const view = session.readonlyView()
    for (const registration of this.registrations.values()) {
      if (registration.refs === 0) continue
      let cell = registration.cells.get(view)
      if (cell?.failure !== undefined) continue
      if (cell === undefined) {
        // Late build mid-stream: fold history before this event (seq = log
        // index, so the prefix slice is exact), then apply this event below.
        cell = this.buildCell(
          registration.def,
          session.header,
          session.inheritedEventCount,
          view.snapshotEvents(SessionLogOffset(0), SessionLogOffset(event.seq)),
        )
        registration.cells.set(view, cell)
      } else {
        this.advanceCell(
          registration.def,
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
          cell.state = registration.def.apply(cell.state, event)
          cell.observedSeq = event.seq
        }
      } catch (error: unknown) {
        cell.failure ??= { error }
        this.ctx.logger.warn(`session "${session.id}" projection ${JSON.stringify(registration.def.key)} stopped at seq ${String(cell.observedSeq)}: ${String(error)}`)
      }
    }
  }

  /**
   * View pass of the eager drive: compare each client-visible unit's state
   * with the reference this pass last compared — a unit without one publishes
   * its current view once — notify per-key listeners on each changed raw view
   * reference, then event listeners once. It runs only on the event whose seq
   * is the log's folded watermark, so a published seq is the watermark its
   * values reflect through. Stopped units publish nothing and are not warned
   * again. When a per-key listener throws, event listeners still receive the
   * changes collected before the throw, and the error then propagates.
   */
  private publishView(session: Session, event: SessionEvent): void {
    // A batch enters the log whole before its members publish in order: earlier
    // members dispatch while a read may already have folded the state past
    // them, so only the event at the log watermark labels a frame.
    if (event.seq !== session.seq - 1) return
    const observed = this.listeners.size > 0 || this.eventListeners.size > 0
    const changes: { key: Extract<keyof SessionProjectionMap, string>; val: unknown }[] = []
    const view = session.readonlyView()
    try {
      for (const registration of this.registrations.values()) {
        if (registration.refs === 0) continue
        const cell = registration.cells.get(view)
        /* v8 ignore next -- deriveState installs a cell for every live registration on the same event. */
        if (cell === undefined) continue
        if (cell.failure !== undefined) continue
        const state = cell.state
        // A property check, not `=== undefined`: the state itself may be undefined.
        const changed = !Object.hasOwn(cell, 'previousState') || !Object.is(state, cell.previousState)
        cell.previousState = state
        const wire = registration.def.wire
        if (changed && wire !== undefined) {
          const views = cell.views
          views[0] = views[1]
          if (observed) {
            views[1] = wire.view(state)
            if (!Object.is(views[0], views[1])) {
              const key = registration.def.key as Extract<keyof SessionProjectionMap, string>
              const value = wire.viewSchema.parse(views[1])
              changes.push({ key, val: value })
              for (const listener of this.listeners) {
                listener(session, key, value, event.seq)
              }
            }
          } else {
            views[1] = undefined
          }
        }
        // An unchanged state keeps its current view as the valid comparison
        // value for the next state change.
      }
    } finally {
      if (changes.length > 0) {
        for (const listener of this.eventListeners) {
          listener(session, changes, event.seq)
        }
      }
    }
  }

  /** Return one schema-validated wire value. */
  private viewCell(registration: Registration, cell: UnitCell): unknown {
    const wire = registration.def.wire
    /* v8 ignore next -- every caller filters to units with wire before calling viewCell. */
    if (wire === undefined) throw new Error(`session projection ${JSON.stringify(registration.def.key)} has no wire view`)
    return wire.viewSchema.parse(wire.view(cell.state))
  }
}

export default SessionProjectionRegistry
