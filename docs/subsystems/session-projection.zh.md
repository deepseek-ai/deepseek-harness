# 会话投影

[English](session-projection.md) | 中文

会话投影 seam 是一项[能力 seam](../capability-seams.zh.md)：领域 host 插件经由它向客户端载体供给按会话的日志派生状态的当前全量值；三方分别是 Service Definition 与注册表（[dsh-session-projection](../../packages/session/session-projection)，`ctx.sessionProjections`）、领域贡献方（每个领域注册一个纯单元）与载体（[dsh-session-controller](../../packages/api/session-controller) 的历史尾页与 `session/projection` 推送帧）。Host 状态读取方在激活期间要求注册表存在。框架负责驱动，领域负责计算：注册表只订阅一次 `session/event`，并把每个已提交事件折叠进每个单元；领域不持有任何订阅，客户端也从不折叠领域事件——它们收到的是成品值。设计权威：[session-projection RFC](../../.agents/notes/proposed/architecture/2026-07-27-session-projection-and-command-log.zh.md)；驱动、缓存与变更流约定：[包 README](../../packages/session/session-projection/README.zh.md)。

源码：[`packages/session/session-projection/src/index.ts`](../../packages/session/session-projection/src/index.ts)

`ProjectionHandle` 在注销后仍保留同步 reader。`stateOf(session)` 用原有单元折叠新提交的事件，不会重新加入全局快照或通知。必须等待注册完成才能使用 handle。参见[注册生命周期](../../packages/session/session-projection/README.zh.md)。

```ts type-equiv
/** An effect-owned registration with a reader retained independently of registration. */
interface ProjectionHandle<S> {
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
```

[兼容规则](../../packages/session/session-projection/README.zh.md#deprecated-plugin-compatibility)规定旧释放操作、按键读取及其每个键一次的弃用警告。

`ProjectionHandle.readerFor(session)` 为一个确切的 Session 返回 `() => S` 回调。调用它会读取原有单元，保留借用状态、就绪要求和同步失败。所有者可将多个读取函数组合成一个类型化对象；领域服务将它们保留在内部。参见[绑定多个状态](../../packages/session/session-projection/README.zh.md#bind-several-states-to-one-session)。

## 投影单元

`ProjectionDefinition<K, S>` 在各单元内部携带宿主状态类型；注册从 `stateSchema` 推导 `S`，并返回 `ProjectionHandle<S>`。只有客户端可见的 key 合并到 `SessionProjectionMap`，由它约束对应的全量值。`wire` 块使单元对客户端可见，渲染归 slot 体系管，永远不归本层：

```ts type-equiv
/**
 * One domain's state-driven computation unit: a pure synchronous fold plus
 * declarations and an optional client view — never an opaque getter. The framework drives
 * `apply` on every committed session event; the domain holds no
 * subscriptions and owns only the computation. All functions MUST be
 * synchronous (an async unit would tear the carriers' consistency cut), and
 * `state` MUST be plain JSON (the persisted-cache precondition).
 */
interface ProjectionDefinition<K extends string, S> {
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
```

每个对外投影值都是完整读模型。源事件可以携带完整值，也可以携带领域拥有的操作；单元的确定性 `apply` 负责回放，checkpoint 加前向 tail replay 会重建出同一状态。

## 快照与变更流

```ts type-equiv
/**
 * Position and registration status of one key a {@link ProjectionSnapshot} read.
 */
interface ProjectionStateMeta {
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
```

```ts type-equiv
/**
 * One consistent read cut over one session. `asOfSeq` is the shared watermark —
 * the seq of the last event every live value reflects (`-1` for an empty log).
 * `values` holds the client-visible units only; `meta` covers every key the read
 * folded or decoded, so a selection-free fold also reports its host-only keys.
 */
interface ProjectionSnapshot {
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
```

`getProjectionsFromCache(header, keys?, options?)` 把一个 header 所属生命周期的存储行视为同样的 block：`sessionData.getStatesFromCache` 解码持久化缓存的 `checkpointRowsForHeader(header, options)` 给出的行，`options.acceptLowerFormatVersion` 还接受更低 Session 格式版本写下的记录；更高版本的记录永远不返回。

```ts type-equiv
/** Options of {@link SessionProjectionCache.checkpointRowsForHeader}. */
interface CachedSnapshotOptions {
  /**
   * `true` accepts a record written under the header's Session format version
   * or a lower one; `false` or omitted requires the header's format version. A
   * record written under a higher format version is never served. A caller
   * that passes `true` names the keys whose meaning it trusts across the
   * format edge, since an omitted selection serves every row of the record
   * for the State Map to decode.
   * @default false
   */
  readonly acceptLowerFormatVersion?: boolean
}
```

```ts type-equiv
/**
 * Change-feed listener: one unit's raw `view` result changed by `Object.is`
 * for one session, or this view pass compared the unit for the first time.
 * `value` is the schema-validated output; `seq` is the unit's watermark at
 * emission: the driven event's seq, the log position the value reflects through.
 */
type ProjectionChangeListener = (
  session: Session,
  key: Extract<keyof SessionProjectionMap, string>,
  value: unknown,
  seq: SessionSeq,
) => void
```

```ts type-equiv
/**
 * Event-level change-feed listener: one driven event changed the raw `view`
 * result of at least one client-visible unit by `Object.is`, or compared a
 * unit for the first time, for one session.
 * `changes` holds one entry per such unit in registration order, each with the
 * unit's `key` and its schema-validated view as `val`; `seq` is the seq of the
 * driven event, the log position the values reflect through.
 */
type ProjectionEventChangeListener = (
  session: Session,
  changes: readonly { readonly key: Extract<keyof SessionProjectionMap, string>; readonly val: unknown }[],
  seq: SessionSeq,
) => void
```

`getProjections(subject, keys?)` 完全同步：载体在切出页面切片的同一 tick 内读取它，因此 `asOfSeq` 使两次读取使用同一个序号；`snapshot(session, keys?)` 与 `snapshotData(data, keys?)` 已弃用并转调它。它只返回客户端视图，并在返回前通过各单元的 `viewSchema` 校验。`apply` 抛错的单元在该 Session 上停在抛错前的事件并保留已接受的前缀；`getProjections` 返回这段前缀并置 `meta[key].error`、把抛出的值放在 `error` 里而不是抛出，`handle.stateOf(session)` 抛出它，持久化缓存把该单元的行保留在它停住的 seq。`handle.stateOf(session)` 可在不计算无关视图的情况下读取一份实时 host 状态；调用方不得修改这一借用引用。state 引用变化时，注册表计算并缓存一次原始 view；只有该结果通过 `Object.is` 判定为变化时才触发变更流，对象 view 若要在仅内部 state 变化时抑制发布就必须保留引用。一个已提交事件驱动完所有单元后，事件级变更流以该事件改变了视图的全部客户端可见 key 调用每个 `onEventChanged` 监听器一次；未改变任何客户端视图的事件不产生事件级调用。

## 摘要读取

Session 摘要包含每个已注册客户端视图，但排除 `SessionProjectionMap` 条目带 `SessionProjectionSummaryExcluded<T>` 标记的 key。标记没有运行时表示：它决定客户端视图类型，`wire.summary` 决定运行时键集合，省略即 `true`。map 条目带标记的 key 应声明 `wire.summary: false` 以保持一致；该字段是普通布尔值，类型层不做强制。

`summaryKeys()` 从实时注册派生该集合，并在注册或注销改变 key 表之前持续返回同一实例。摘要消费方把它传给既有的带 key 读取面 —— 实时 Session 用 `getProjections(session, keys)`，存储行用 `getProjectionsFromCache(header, keys)`，两者都直接使用 Set、不做复制 —— 因此不存在摘要专用读取面，集合也只有一处定义。

列表行携带的是这个摘要投影，绝不是全量投影：它只承诺摘要键集合，不承诺更多。`getProjections(session, keys)` 只计算它返回的单元。不传 key 子集时，`getProjections` 折叠每个已注册单元，返回每个客户端可见值，Host 专用单元只出现在 `meta` 里，`getProjectionsFromCache(header)` 把每个存储的 wire 行映射为视图，因此打开的 Session、其 follow 基线与控制基线携带每个投影值；`@` 引用只通过同一组带 key 的读取面读取其标签 key。

### 摘要词汇

以下声明构成摘要规则。标记、其剥离、被排除键的判定与摘要值类型声明在纯类型出口；两个读取面共同接受的 key 选择声明在服务模块。

```ts type-equiv
/**
 * One `SessionProjectionMap` entry excluded from Session summary payloads
 * (the Session list row and any other summary read). The mark is type-only;
 * `T` keeps its exact runtime value and wire representation. Wrap only the
 * excluded contributor's own map entry, and place a nullable entry's `null`
 * outside the wrapper (`SessionProjectionSummaryExcluded<Item[]> | null`) so
 * the required symbol cannot absorb that member.
 */
type SessionProjectionSummaryExcluded<T> = T & {
  readonly [sessionProjectionSummaryExcluded]: true
}
```

```ts type-equiv
/**
 * One map entry's client view value: the summary mark stripped. The
 * conditional distributes over a nullable entry's union, so a `| null` member
 * written outside the wrapper survives unchanged.
 */
type SessionProjectionViewValue<T> =
  T extends SessionProjectionSummaryExcluded<infer Value> ? Value : T
```

```ts type-equiv
/** Every client view value, keyed by projection key, with no summary mark. */
type SessionProjectionViewValues = {
  [K in keyof SessionProjectionMap]: SessionProjectionViewValue<SessionProjectionMap[K]>
}
```

```ts type-equiv
/**
 * Keys a Session summary omits: map entries whose non-nullish value carries
 * the summary mark. Nullish members are ignored, so a nullable entry is still
 * recognized when its `null` lives outside the wrapper.
 */
type SessionProjectionSummaryExcludedKey = {
  [K in keyof SessionProjectionMap]:
  NonNullable<SessionProjectionMap[K]> extends SessionProjectionSummaryExcluded<unknown> ? K : never
}[keyof SessionProjectionMap]
```

```ts type-equiv
/**
 * The client values a Session summary carries: every client view value except
 * {@link SessionProjectionSummaryExcludedKey}. A summary read returns these
 * keys only; an opened Session's full snapshot keeps every view value.
 */
type SessionProjectionSummaryValues =
  Omit<SessionProjectionViewValues, SessionProjectionSummaryExcludedKey>
```

```ts type-equiv
/**
 * One read's client-visible key selection: an explicit key list, or a derived
 * set such as {@link SessionProjectionRegistry.summaryKeys}. A set is used as
 * given; only a list is copied into one.
 */
type ProjectionKeySelection =
  | readonly Extract<keyof SessionProjectionMap, string>[]
  | ReadonlySet<Extract<keyof SessionProjectionMap, string>>
```

## 注册表：`ctx.sessionProjections`

`SessionProjectionRegistry`（[签名](#ctxsessionprojections--sessionprojectionregistry)）拥有视图阶段：`sessionData` 前置的 `session/event` 监听先折叠每个已注册单元的状态，注册表自己的监听再把每个客户端可见单元的状态与上次比较的引用比较并发布。状态 cell 在 `sessionData` 上，惰性构建：若单元在事件产生后才注册，或会话早于注册表存在，第一次访问（事件或读取）会从 `init` 开始折叠内存日志。领域在激活期间等待 `register(definition)`，并保留返回的 handle（句柄）。注册归调用 fiber 所有：最后一次释放会从全局驱动和快照中移除该 key，检查点仍保留每个会话中它的最后状态，直到该 key 再次注册，已有句柄仍可读取。同 key、同版本的注册者共享一个单元；版本不兼容时注册失败。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsessionprojectioncache--sessionprojectioncache"></a>

### `ctx.sessionProjectionCache` — `SessionProjectionCache`

The persisted projection cache service. Opens the `session_projcache` domain at init, checkpoints live sessions on a throttled write-behind (count/interval triggers from Config) plus three mandatory points — session creation, `turn/end`, and session disposal (the live-to-cold moment) — and serves the stored rows of a session id to the `sessionData` provider. `workspace/session-deleting` removes the records of permanently deleted Sessions. Every durable write is fail-soft: failures log a warning and the cache self-heals on the next write.

```ts cordis-catalog
/**
 * The stored rows that may seed the fold of `data`: the record of its
 * session id, accepted only when its bound identity carries the data's
 * lifecycle at the current Session format and its exact inherited cut
 * ({@link recordFor}). Synchronous from the domain's in-memory state.
 * @param data - the opened data whose header and inherited cut witness the identity.
 * @returns the record's rows, or `undefined` when no record exists or its identity differs.
 */
checkpointRowsFor(data: ReadonlySessionData): CheckpointRows | undefined

/**
 * The stored rows a header alone can claim, for a read that opens no log:
 * the record of `header.id`, accepted only when its bound identity carries
 * the header's lifecycle (`formatVersion`, `createdAt`, `cwd`, `isSeeded`)
 * at the header's Session format version, or at a lower one with
 * `acceptLowerFormatVersion: true`; a higher one is never served. The
 * inherited cut is not checked: within one
 * format generation it is fixed at fork time, so it distinguishes no
 * lifecycle the other fields do not, and a served row never seeds a fold.
 * The rows are not decoded here: the `sessionData` State Map checks each
 * row's version and schema against the registered definitions.
 * Synchronous from the domain's in-memory state, as {@link checkpointRowsFor}.
 * @param header - the Session's header, the only identity witness.
 * @param options - whether a record written under a lower Session format version is accepted too.
 * @returns the record's rows, or `undefined` when no record exists or its identity differs.
 */
checkpointRowsForHeader(header: SessionHeader, options?: CachedSnapshotOptions): CheckpointRows | undefined

/**
 * Durably checkpoint one live session NOW (all mandatory points call
 * this; tests and carriers may too). The state cut is read from
 * `sessionData` at this boundary: one row per key with a `stateVersion`,
 * released generations with a cell for this Session included, each `val` a
 * detached structured clone of the live state (plain JSON by the unit
 * contract). A key stopped by a failed transition keeps its row at the seq
 * it stopped at: the accepted prefix is exact up to there, so the zero-I/O
 * read serves it; a read open that seeds from it and meets the same failure
 * drops the seeded cell and refolds the key from `init`. Then the session's record is
 * replaced on the domain's write chain. NOT fail-soft — callers on the
 * fail-soft paths contain it.
 * @param session - the live session to checkpoint.
 * @returns resolution after durability and event emission.
 */
async write(session: Session): Promise<void>
```

Types: [ReadonlySessionData](session.zh.md) · [Session](session.zh.md) · [SessionHeader](persistence.zh.md)

Source: [`packages/session/session-projection-cache/src/index.ts`](../../packages/session/session-projection-cache/src/index.ts)

<a id="ctxsessionprojections--sessionprojectionregistry"></a>

### `ctx.sessionProjections` — `SessionProjectionRegistry`

`ctx.sessionProjections`: the projection unit table and its drive. Each unit's state is registered on `sessionData`, whose prepended `session/event` listener folds it over committed events before this service's own listener runs; `publishView` then compares each client-visible unit's state with the reference it last compared and notifies the change feed only when its raw view changes by `Object.is`. Cells build lazily — a unit registered after events flowed, or a session older than the registry, folds `init` over the in-memory log on first touch (event or read). Consumers declare `sessionProjections` as a required injection, await registration during activation, and retain its ready handle. A transition that throws stops its unit for that Session at the event before the throw: the cell keeps the accepted prefix and folds nothing more, while other units keep driving; `sessionData` warns once for a stop met by its drive. Reads report the stopped unit through the snapshot's `meta`/`error`, handle reads throw the value, and checkpoints keep its row at the stopped seq. Registrants sharing a key share one unit and are counted. The last release removes the unit from live drives and client snapshots, while checkpoints keep each Session's last cell of it until the key registers again and the new unit refolds the log; retained handles still fold new events on demand using the original unit.

```ts cordis-catalog
/**
 * Register one domain's unit on the calling context's fiber. Fiber or handle
 * disposal releases one reference; the final release removes live participation.
 * Retained handles remain readable after release.
 * Callers must await registration before publishing consumers; registration may perform asynchronous work.
 * @param definition - key, state schema, pure unit functions, and stateVersion.
 * @returns an awaitable yielding a ready handle; the callable runtime value is deprecated.
 */
register<K extends keyof SessionProjectionMap, S>( definition: Omit<ProjectionDefinition<K, S>, 'wire'> & { wire: NonNullable<ProjectionDefinition<K, S>['wire']> }, ): Promise<ProjectionHandle<S>>

/**
 * Register one host-only unit. Its state is omitted from client snapshots
 * and always checkpointed like every other unit.
 * Callers must await registration before publishing consumers; registration may perform asynchronous work.
 * @param definition - key, state schema, pure unit functions, and stateVersion.
 * @returns an awaitable yielding a ready handle; the callable runtime value is deprecated.
 */
register<K extends string, S>( definition: ProjectionDefinition<K, S> & { key: Exclude<K, keyof SessionProjectionMap> }, ): Promise<ProjectionHandle<S>>

/**
 * Subscribe to the change feed. The registration is an effect on the
 * calling context's fiber.
 * @param listener - called once per client-visible unit whose raw view changed by `Object.is` or that this pass
 *   compares for the first time, per driven event; `seq` is the driven event's seq, the watermark the value reflects through.
 * @returns the exact disposer that unsubscribes.
 */
onChanged(listener: ProjectionChangeListener): () => void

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
onEventChanged(listener: ProjectionEventChangeListener): () => void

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
getProjections(subject: Session | ReadonlySessionData, keys?: ProjectionKeySelection): ProjectionSnapshot

/**
 * The keys a Session summary carries: every registered client-visible key
 * whose unit does not declare `summary: false`. The returned set is stable —
 * the same instance on every call — until a registration or its disposal
 * changes the key table, so a consumer may hold it across rows. Callers pass
 * it to a key-taking read face such as `getProjections(session, summaryKeys())`
 * or `getProjectionsFromCache(header, summaryKeys())`; those faces use the set as-is.
 * @returns the current summary key set; do not mutate it.
 */
summaryKeys(): ReadonlySet<Extract<keyof SessionProjectionMap, string>>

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
getProjectionsFromCache( header: SessionHeader, keys?: ProjectionKeySelection, options?: { readonly acceptLowerFormatVersion?: boolean }, ): ProjectionSnapshot | undefined
```

Types: [ReadonlySessionData](session.zh.md) · [Session](session.zh.md) · [SessionHeader](persistence.zh.md)

Source: [`packages/session/session-projection/src/index.ts`](../../packages/session/session-projection/src/index.ts)
<!-- END GENERATED cordis-surface -->
