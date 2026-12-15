/**
 * Service Definition and drive registry for the session-projection capability seam: the merge-extensible client-view type
 * table, the `ProjectionDefinition` state-driven computation unit contract,
 * and the `ctx.sessionProjections` registry that DRIVES every registered unit
 * forward eagerly over committed session events. Domain host plugins
 * contribute pure folds and optional client views; the framework owns the
 * subscription, the per-session state cells (held by `sessionData`), and change notification;
 * carriers consume the snapshot read face and the change feed. Neither side
 * knows the other
 * (capability-seam three-way split). Design rationale: the session-projection
 * decision (.agents/notes/implemented/architecture/2026-07-27-session-projection-and-command-log.md).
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
import type { ReadonlySessionData, SessionStateRegistrationResult } from '@deepseek-ai/dsh-session-data'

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
   * `sessionData.getStates()` serves, until the key registers again.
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

/** Type-erased unit view the drive works with (the registration contract already proved the typed form). */
interface ErasedDefinition {
  key: string
  wire: {
    viewSchema: { parse(value: unknown): unknown }
    view(state: unknown): unknown
    /** Whether a Session summary carries this unit (false when the unit declared `summary: false`). */
    summary: boolean
  } | undefined
  stateVersion: number
}

/** Per-session per-unit comparison point of the view pass and fixed live-drive view buffer. */
interface ViewCell {
  /**
   * The state reference `publishView` last compared; moved only by that pass. No construction site
   * sets it: an absent property means never compared, so a read cannot consume a publication and the
   * unit's first driven event publishes its current view.
   */
  previousState?: unknown
  /** `[previousView, currentView]`; undefined slots mean no cached comparison. */
  readonly views: [unknown, unknown]
}

/**
 * One shared unit and its per-session view cells. After the final release the entry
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
interface ViewEntry {
  readonly def: ErasedDefinition
  readonly cells: WeakMap<ReadonlySessionData, ViewCell>
  /**
   * Live registrants sharing this unit. `0` marks a released predecessor whose
   * state generation `sessionData.getStates()` still serves.
   */
  refs: number
}

/**
 * The cell key of a Session or session data: its data's read-only view.
 * A view passed directly is its own key.
 * @param subject - a Session, writable data, or a view.
 * @returns the view the cells are keyed by.
 */
function viewOf(subject: Session | ReadonlySessionData): ReadonlySessionData {
  return 'readonlyView' in subject ? subject.readonlyView() : subject
}

/**
 * Convert a log offset to the inclusive cursor immediately before it.
 * @param offset - a log offset.
 * @returns the cursor of the event before `offset`; -1 for offset 0.
 */
function cursorBefore(offset: SessionLogOffset): SessionSeqCursor {
  return offset === 0 ? -1 : SessionSeq(offset - 1)
}

/**
 * `ctx.sessionProjections`: the projection unit table and its drive. Each
 * unit's state is registered on `sessionData`, whose prepended `session/event`
 * listener folds it over committed events before this service's own listener
 * runs; `publishView` then compares each client-visible unit's state with the
 * reference it last compared and notifies the change feed only when its raw
 * view changes by `Object.is`.
 * Cells build lazily — a unit registered after events flowed, or a session
 * older than the registry, folds `init` over the in-memory log on first
 * touch (event or read). Consumers declare `sessionProjections` as a required
 * injection, await registration during activation, and retain its ready handle.
 * A transition that throws stops its unit for that Session at the event
 * before the throw: the cell keeps the accepted prefix and folds nothing
 * more, while other units keep driving; `sessionData` warns once for a stop
 * met by its drive. Reads report the stopped unit through the snapshot's `meta`/`error`,
 * handle reads throw the value, and checkpoints keep its row at the stopped seq.
 * Registrants sharing a key share one unit and are counted. The last release
 * removes the unit from live drives and client snapshots, while
 * checkpoints keep each Session's last cell of it until the key registers
 * again and the new unit refolds the log; retained handles still fold new
 * events on demand using the original unit.
 */
export class SessionProjectionRegistry extends Service {
  static inject = ['sessionData']

  private readonly viewCells = new Map<string, ViewEntry>()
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
      for (const registration of this.viewCells.values()) {
        if (registration.refs === 0) continue
        // The empty log builds the unit's `init` cell.
        view.getState(registration.def.key)
      }
    })
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      // `sessionData`'s prepended listener folded the state before this one ran, and that fold
      // is the only state access until the batch-tail publication: a read here would advance
      // the cell past the driven event over a batch append, and a transition that throws there
      // would stop in a read instead of `sessionData`'s drive, which warns.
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
    /* jscpd:ignore-start -- `sessionData.register` mirrors this callable-registration result
       line for line, so the nested registration reads as one form during review. */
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
    /* jscpd:ignore-end */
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
    let registration!: ViewEntry
    let state!: SessionStateRegistrationResult<S>
    const dispose = this.ctx.effect(() => {
      const key = erased.key
      const existing = this.viewCells.get(key)
      if (existing !== undefined && existing.refs > 0 && existing.def.wire?.summary !== erased.wire?.summary) {
        throw new Error(`session projection key ${JSON.stringify(key)} is already registered with summary=${String(existing.def.wire?.summary)}; refusing to share it with summary=${String(erased.wire?.summary)}`)
      }
      // Registers the state synchronously; the result is its effect disposer and the
      // handle's thenable. A `stateVersion` conflict throws here, before the view table moves.
      state = this.ctx.sessionData.register(definition)
      if (existing === undefined || existing.refs === 0) {
        registration = { def: erased, cells: new WeakMap(), refs: 1 }
        this.viewCells.set(key, registration)
        this.summaryKeySet = undefined
      } else {
        existing.refs += 1
        registration = existing
      }
      // Both disposers belong to this effect: Cordis adopts them and drops the
      // state registration from the fiber, so an owner that adopts this effect's
      // disposer releases the state when it releases the view.
      return [state, () => {
        registration.refs -= 1
        if (registration.refs === 0) {
          this.summaryKeySet = undefined
        }
      }]
    }, 'sessionProjections.register()')
    onEffect(dispose)
    // The state registration's handoff observes disposal before exposing its reader.
    const stateHandle = await state
    const handle: ProjectionHandle<S> = {
      async dispose() {
        await dispose()
      },
      stateOf: session => stateHandle.stateOf(session),
      readerFor: session => stateHandle.readerFor(session),
    }
    return handle
  }

  /**
   * Read a currently registered unit at the Session cursor. Unrelated wire
   * views are not produced.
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
    const registration = this.viewCells.get(key)
    if (registration === undefined || registration.refs === 0) return undefined
    const view = session.readonlyView()
    const entry = view.getState(key)
    /* v8 ignore next -- a live view entry always has a live state entry: the two register and release in one effect. */
    if (entry === undefined) return undefined
    if (entry.meta.error) throw entry.error
    return entry.value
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
   * One consistent cut over the selected registered units for one Session or
   * session data, read from the `sessionData` state cells (missing cells fold
   * lazily over the in-memory log). Only the selected units are computed; a
   * selection-free read folds every registered unit, reporting Host-only units
   * in `meta` without a value. Fully synchronous — every value and `asOfSeq`
   * reflect the same log position. Each value passes its unit's `viewSchema`
   * before leaving. A unit whose transition threw does not fail the read: its
   * value is the view of the prefix it accepted, its `meta.error` is `true`, and
   * the first such client-visible unit's thrown value is the snapshot's `error`.
   * @param subject - the Session or its data, writable or view; state is keyed by the data's view.
   * @param keys - optional key selection; only these units are computed.
   * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
   */
  getProjections(subject: Session | ReadonlySessionData, keys?: ProjectionKeySelection): ProjectionSnapshot {
    const data = viewOf(subject)
    const values: Record<string, unknown> = {}
    const meta: Record<string, ProjectionStateMeta> = {}
    let failure: { readonly error: unknown } | undefined
    const selected = selectedKeys(keys)
    for (const registration of this.viewCells.values()) {
      if (registration.refs === 0) continue
      if (selected !== undefined && !selected.has(registration.def.key)) continue
      const entry = data.getState(registration.def.key)
      /* v8 ignore next -- a live view entry always has a live state entry: the two register and release in one effect. */
      if (entry === undefined) continue
      meta[registration.def.key] = { ...entry.meta, stateVersion: registration.def.stateVersion }
      if (registration.def.wire === undefined) continue
      if (entry.meta.error) failure ??= { error: entry.error }
      values[registration.def.key] = this.viewCell(registration, entry.value)
    }
    return { asOfSeq: cursorBefore(data.seq), values, meta, ...failure }
  }

  /**
   * {@link getProjections} for a Session.
   * @param session - the session whose projection values are read.
   * @param keys - optional key selection; only these units are computed.
   * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
   * @deprecated Use `getProjections(session, keys)`.
   */
  snapshot(session: Session, keys?: ProjectionKeySelection): ProjectionSnapshot {
    return this.getProjections(session, keys)
  }

  /**
   * {@link getProjections} for session data.
   * @param data - the session data's view (`readonlyView()`); state is keyed by it.
   * @param keys - optional key selection; only these units are computed.
   * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
   * @deprecated Use `getProjections(data, keys)`.
   */
  snapshotData(
    data: ReadonlySessionData,
    keys?: ProjectionKeySelection,
  ): ProjectionSnapshot {
    return this.getProjections(data, keys)
  }

  /**
   * The keys a Session summary carries: every registered client-visible key
   * whose unit does not declare `summary: false`. The returned set is stable —
   * the same instance on every call — until a registration or its disposal
   * changes the key table, so a consumer may hold it across rows. Callers pass
   * it to a key-taking read face such as `getProjections(session, summaryKeys())`
   * or `getProjectionsFromCache(header, summaryKeys())`; those faces use the set as-is.
   * @returns the current summary key set; do not mutate it.
   */
  summaryKeys(): ReadonlySet<Extract<keyof SessionProjectionMap, string>> {
    this.summaryKeySet ??= this.deriveSummaryKeys()
    return this.summaryKeySet
  }

  /** Rebuild the summary key set from the current registrations. */
  private deriveSummaryKeys(): ReadonlySet<Extract<keyof SessionProjectionMap, string>> {
    const keys = new Set<Extract<keyof SessionProjectionMap, string>>()
    for (const registration of this.viewCells.values()) {
      if (registration.refs === 0) continue
      if (registration.def.wire === undefined || !registration.def.wire.summary) continue
      keys.add(registration.def.key as Extract<keyof SessionProjectionMap, string>)
    }
    return keys
  }

  /**
   * The zero-I/O read: runs each unit's `view` on the decoded state; runs no
   * transition and opens no log. The states come from `sessionData`'s
   * persisted cache for the header's lifecycle (`sessionData.getStatesFromCache`),
   * for every selected registered unit with a usable stored state. `values` holds the
   * client-visible units; `meta` covers every registered unit whose row
   * decoded, Host-only units included, each at its row's own seq with
   * `error: false` (a row holds no stop), so a selection without a
   * client-visible unit returns empty `values` beside its `meta`. Values are
   * as stale as their rows, never wrong, and never from an unrelated log;
   * `asOfSeq` is the stored record's own position, which the header cannot
   * relate to the log a caller later opens.
   * @param header - the Session's header, the only identity witness.
   * @param keys - optional key selection; only these units are read.
   * @param options - `acceptLowerFormatVersion: true` also accepts a record written under a lower
   *   Session format version than the header's; omitted, the record must carry the header's.
   * @returns the viewed block, or `undefined` when `sessionData` serves no stored state for the selection.
   */
  getProjectionsFromCache(
    header: SessionHeader,
    keys?: ProjectionKeySelection,
    options?: { readonly acceptLowerFormatVersion?: boolean },
  ): ProjectionSnapshot | undefined {
    const states = this.ctx.sessionData.getStatesFromCache(header, keys, options)
    if (states === undefined) return undefined
    const values: Record<string, unknown> = {}
    const meta: Record<string, ProjectionStateMeta> = {}
    for (const registration of this.viewCells.values()) {
      if (registration.refs === 0) continue
      const key = registration.def.key
      const row = states.meta[key]
      if (row === undefined || !Object.hasOwn(states.states, key)) continue
      meta[key] = { seq: row.seq, stateVersion: registration.def.stateVersion, registered: true, error: false }
      if (registration.def.wire === undefined) continue
      values[key] = this.viewCell(registration, states.states[key])
    }
    return { asOfSeq: states.asOfSeq, values, meta }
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
      for (const registration of this.viewCells.values()) {
        if (registration.refs === 0) continue
        const entry = view.getState(registration.def.key)
        if (entry === undefined || entry.meta.error) continue
        const state = entry.value
        let cell = registration.cells.get(view)
        if (cell === undefined) {
          cell = { views: [undefined, undefined] }
          registration.cells.set(view, cell)
        }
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
  private viewCell(registration: ViewEntry, state: unknown): unknown {
    const wire = registration.def.wire
    /* v8 ignore next -- every caller filters to units with wire before calling viewCell. */
    if (wire === undefined) throw new Error(`session projection ${JSON.stringify(registration.def.key)} has no wire view`)
    return wire.viewSchema.parse(wire.view(state))
  }
}

export default SessionProjectionRegistry
