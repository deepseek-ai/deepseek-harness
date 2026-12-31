# 会话

[English](session.md) | 中文

[dsh-session](../../packages/core/session) 的内存事件溯源模型。`Session` 是一份由类型化 `SessionEvent` 组成的**仅追加日志**，是 agent（智能体）完整交互历史的唯一真源。LLM（大语言模型）消息历史从日志*派生*而来，从不单独存储；回放即从同一组事件重新派生。日志如何实现**持久化**（持久化 seam、后端、崩溃恢复）是兄弟文档 [persistence.md](persistence.zh.md) 的关注点。

源码：[`packages/core/session/src/types.ts`](../../packages/core/session/src/types.ts)

## `SessionEventMap`：事件词汇

仅追加的事件类型。可通过声明合并扩展：插件通过 declaration merging 声明额外的事件类型。例如[压缩（compaction） seam](compaction.zh.md) 添加了 `compaction/start` / `compaction/summary` / `compaction/end`，`@deepseek-ai/dsh-hook-protocol` 为钩子桥接添加了仅记录日志的 `hook/invoked` / `hook/result` 记录。与 `compaction/*` 一样，这些都不是 `SurfaceEventType`（没有 `surfaceOp`）。生成的[持久化日志事件目录](../persistence-catalog.zh.md)列举了所有成员（核心与合并扩展的），包含其 payload、surface 标记与声明位置。

```ts type-equiv
/** A user-role specialization of the shared message representation. */
interface UserMessage extends MessageBase {
  readonly role: 'user'
}
```

```ts type-equiv
/**
 * The merge-extensible, append-only source of truth for an agent interaction.
 * Message history is derived from this log. Every event is lossless JSON and
 * sequence numbers stay contiguous. Assistant attempt events embed their exact
 * compact raw streams so persistence stores one durable settlement per attempt.
 */
interface SessionEventMap {
  /**
   * Opens turn `turn` before the loop claims queued input or runs pre-step.
   * Rejection, empty input, cancellation, or failure may close it with no
   * step; otherwise the following identified `user/message` event or batch
   * records the messages entering the step.
   */
  'turn/start': { turn: number }
  /**
   * Closes turn `turn` with the {@link TurnEndReason} that ended it. A turn
   * with no entered step has no `step/start` or `step/end`. The loop does not await a
   * flush at turn boundaries: `dsh-session-checkpoint-policy` owns the
   * per-request durability checkpoint, and consumers that read storage after
   * `whenIdle()` flush themselves. Success commits the turn; rejection is
   * reported live and does not prevent later work.
   */
  'turn/end': { turn: number; reason: TurnEndReason }
  /** Opens step `step` of turn `turn` — one model call plus the tool executions it requested. */
  'step/start': { turn: number; step: number }
  /** Closes step `step` of turn `turn`. */
  'step/end': { turn: number; step: number }
  /**
   * A user-role message on the model-visible surface: a direct human prompt
   * (the queued message claimed for this turn), a synthetic `agent.inject()`
   * context (file-change notices, subdir AGENTS.md, skill content, cron
   * notifications, …), or an entered goal continuation round. All three
   * project their `content` verbatim; `source` tells them apart.
   */
  'user/message': UserMessage
  /** An incremental agent session change admitted at the named turn and step. */
  'developer/message': {
    turn: number
    step: number
    message: DeveloperMessage
    /** Earlier request/header defining every tool addition; required exactly when additions are present. */
    headerSeq?: SessionSeq
  }
  /**
   * System instructions and notices on the model-visible surface. The first
   * accepted assembly reserves node 0, even with empty content. Later admissions
   * append new or changed sections independently of the route's capabilities.
   * Source metadata identifies canonical text and notices; retired records remove
   * a source from committed state. Empty active text withdraws its instructions
   * while preserving the source. Earlier messages retain their positions.
   * `source.reset` replaces committed state, including when compaction rebuilds
   * the initial system node from current instructions.
   * Empty system nodes remain in the surface but produce no model message.
   */
  'system/message': { turn: number; step: number; message: SystemMessage }
  /**
   * Assembled assistant message for one step (derived history uses this).
   * Carries the step's `usage` when the adapter reported token accounting, so
   * the model output and its accounting travel together (there is no separate
   * usage record). `usage` is absent when the adapter reported none. A turn
   * cancelled mid-stream finalizes its delivered text/reasoning prefix as this
   * event with `interrupted: true`; undispatched tool calls are absent. The
   * marker distinguishes that prefix without re-deriving interruption from turn
   * boundaries. An aborted turn with no such event streamed no visible content.
   */
  'assistant/message': {
    turn: number
    step: number
    message: AssistantMessage
    /** Exact timed model stream, compacted without joining delta boundaries. */
    stream: AssistantStreamRecord[]
    usage?: TokenUsage
    interrupted?: true
  }
  /**
   * One model attempt that committed no surface message. The embedded stream
   * preserves a failed, retried, cancelled, or stream-error attempt that
   * reached settlement without fabricating model-visible history.
   */
  'assistant/attempt': { turn: number; step: number; stream: AssistantStreamRecord[] }
  /**
   * The model requested one tool invocation: `name` with the raw `arguments`
   * JSON string exactly as the model produced it (unparsed). `callId` pairs the
   * call with its `tool/result`.
   */
  'tool/call': { turn: number; step: number; callId: ToolCallId; name: string; arguments: string }
  /**
   * A completed tool call's model-facing result, optional internal failure
   * identity and user-facing reason, and optional tool-private `meta`
   * presentation payload. The reason remains outside the model-facing message.
   * `meta` is
   * opaque to the core (the producing tool owns its shape and reads it back in
   * `presentResult`) but MUST be JSON-serializable: `Session.append`
   * runtime-validates all event data with `isJsonValue`, so a non-serializable
   * `meta` is rejected at the source, and the durable log reproduces the
   * identical card on replay. Absent
   * unless the tool attaches one (e.g. `dsh-tool-fs` carries its result-time
   * contextual diff here).
   */
  'tool/result': {
    turn: number
    step: number
    message: ToolResultMessage
    /**
     * Optional failure identity and raw user-facing reason, outside model content;
     * allowed only when the message has `isError: true`.
     */
    error?: { name: string; code: string; reason?: string }
    meta?: JsonValue
  }
  /**
   * Full header for the next request, appended inside its step before dispatch.
   * It is log-only; the latest snapshot reconstructs the request header.
   */
  'request/header': {
    header: EpochHeader
    reason: RequestHeaderReason
    /** This request begins a distinct model-message series, independently of the header reason. */
    startsSeries?: true
  }
  /**
   * Route metadata for the next request, logged only when the route, capacity,
   * or system prompt update mode changes. It does not participate in request
   * reconstruction, header equality, or system-section admission. The bound
   * prepared call's capabilities determine adapter representation.
   */
  'request/context': RequestContext
  /**
   * Separates inherited or restored history from later lifecycle-owned work.
   * This log-only marker need not be at {@link Session.firstLiveSeq}: a fork
   * seed can already contain its tagged marker and child-owned synthetic
   * closers before construction.
   *
   * A fresh fork child owns one `{ inherited: true }` marker at its exact
   * inherited-prefix cut, even when that prefix ends in an ancestor marker.
   * `buildForkSeed` appends that marker before any synthetic closers; the
   * `Session` constructor supplies it when given only the inherited prefix.
   * The last tagged marker is the current Session's cut; untagged markers
   * keep ordinary restore and replay lifecycle boundaries.
   *
   * Only the `Session` constructor and `buildForkSeed` may create this marker.
   * Session append does not reject other writers, so a plugin appending one
   * would silently classify every live bracket before it as seed history.
   *
   * An owner of a standalone open/close bracket (`compaction/start` …
   * `compaction/end`) reads it because seed history and live work are otherwise
   * byte-identical: an unmatched opening marker before this event belongs to
   * an ended lifecycle, whatever ended it. NOT a liveness signal about other
   * writers — a concurrently live session holds its own boundary elsewhere,
   * so tolerating concurrent writers needs a signal beyond the log.
   */
  'session/end-seed': { inherited?: true }
}
```

`UserMessage` 是普通提示词、注入上下文、steering（中途引导）与实时收件箱事件共享的带标识且冻结的 user-role 值。事件包装层只会增加事件本地的位置或结果事实；条目待处理期间，loop 只额外附加驱动器自有的路由状态。

<a id="the-request-header-event-requestheader"></a>

### 请求头事件：`request/header`

请求信封（即 `EpochHeader`：调用配置 + 适配器所提供默认值的标记 + 已组装的工具 schema）会作为会话状态写入日志，因此每个对话请求都是日志的纯函数（见可重建性 Agent Note）。渲染后的系统提示词不属于请求头：它是派生历史，即 surface 第 0 号节点上的 `system/message` 事件以及任何后续的历史内系统节点，因此普通提示词变更追加系统节点，而请求头保持不变。带有 reason `'initial'` 或 `'resume'` 的完整 `request/header` 快照记录每个 agent loop 实例的边界；请求变化时会追加 reason 为 `'change'` 的快照；未变的信封显式开启消息序列或跟随 surface 替换时，会追加 reason 为 `'series'` 的快照。如果 `'initial'`、`'resume'` 或 `'change'` 快照所属请求同时开启序列，它会携带 `startsSeries: true`；reason `'series'` 已记录这一事实。普通的仅追加后续 Turn，以及同一模型消息序列内的后续 Step 与重试沿用最新快照。`requestHeaderStateDefinition.apply` 通过选择最新快照重建请求头；`session.requestHeader()` 返回这一状态。该事件不是 `SurfaceEventType`，不产生 LLM 消息。

```ts type-equiv
/**
 * Logged request state outside derived history: call config and tools. The
 * system prompt is derived history — the initial and subsequent `system/message` nodes.
 * The latest full `request/header` snapshot reconstructs the header; canonical
 * empty optional fields are absent.
 */
interface EpochHeader {
  /** The conversation's call configuration (provider, model, reasoning effort, and sampling scalars). */
  config: LlmCallConfig
  /** Effective config fields materialized from the exact adapter rather than proposed by a caller. */
  adapterDefaults?: LlmCallConfigAdapterDefaults
  /** Assembled tool schemas; absent for a tool-less request. */
  tools?: ToolSchema[]
  /** Retired request text; system prompts belong to system/message events.
   * @persistenceReserved
   */
  system?: never
}
```

当前事件接纳要求 `request/header.header` 为规范形式：禁止任何 `system` 字段，必须省略 `tools: []` 与 `adapterDefaults: {}`。仅含空白的系统消息内容、`config.stop: []` 与嵌套扩展保持不变。seed、append 与当前持久化读取拒绝非规范 header，而不会静默规范化；[V2 到 V3 迁移包](../../packages/session/session-format-v2-to-v3/README.zh.md)负责历史转换。包含旧版 `request/header-delta` 事件或完整快照原因为 `fallback` 的旧版 v0 日志，会被拒绝，而不会以不完整方式回放。

### 路由容量事件：`request/context`

路由上下文元数据是独立的已记录状态，仅在提供方、模型、容量或 `systemPromptUpdate` 变化时，于同一步骤内紧随 `request/header` 追加。这些字段描述已准备路由，位于 `EpochHeader` 之外；它们不选择系统准入，也不产生 LLM 消息。`session.requestContext()` 返回最新记录，即 `requestContextStateDefinition` 的状态。缺失的 `contextWindow` 或 `systemPromptUpdate` 会清除上一条路由的对应值。

```ts type-equiv
/** Registration-bound metadata for one resolved model route. */
interface RequestContext {
  /** Registered provider route the metadata belongs to. */
  provider: string
  /** Provider-owned model id the metadata belongs to. */
  model: string
  /** Maximum combined request and response context in tokens, when advertised. */
  contextWindow?: number
  /** `'in-history'` when the route reads the latest `system` message at any position as the effective system prompt. */
  systemPromptUpdate?: SystemPromptUpdate
}
```

## `SessionEvent<T>`：一条日志条目

基于 `type` 的真正可辨识联合（而非独立的 `type`/`data` 联合），因此 `switch (event.type)` 能直接收窄 `event.data`，无需类型断言。`seq` 是日志中的单调递增位置（`seq = log.length`）；`time` 为 epoch 毫秒。

```ts type-equiv
/** Sequence number of one existing event in a Session log. */
type SessionSeq = BrandedNumber<'SessionSeq'>
```

```ts type-equiv
/** A Session log gap, prefix length, or read offset, which may equal the event count. */
type SessionLogOffset = BrandedNumber<'SessionLogOffset'>
```

```ts type-equiv
/** Inclusive Session event watermark, or `-1` before any event exists. */
type SessionSeqCursor = SessionSeq | -1
```

```ts type-equiv
/** One existing Session event position, or explicit absence. */
type OptionalSessionSeq = SessionSeq | null
```

`SessionSeq(value)` 与 `SessionLogOffset(value)` 只接纳非负安全整数，并拒绝负零。它们仅添加编译期品牌，不改变序列化后的数值；算术会返回普通 `number`，调用方必须按结果的预期角色通过对应构造器重新接纳。

```ts type-equiv
/**
 * One immutable entry in the session log.
 *
 * A proper discriminated union over `type` (not independent `type`/`data`
 * unions), so `switch (event.type)` narrows `event.data` without casts.
 *
 * The {@link sourceEventSeqs} and {@link surfaceOp} fields are conditional:
 * they only exist on {@link SurfaceEventType} variants (`system/message`, `user/message`,
 * `assistant/message`, `tool/result`).
 * Non-surface events (boundary markers, attempts, errors) never carry
 * surface metadata — the compiler enforces this at `Session.append()`
 * call sites.
 */
type SessionEvent<T extends SessionEventType = SessionEventType> = {
  [K in SessionEventType]: {
    type: K
    /** Monotonic sequence number within the session. */
    seq: SessionSeq
    /** Unix epoch milliseconds. */
    time: number
    data: SessionEventMap[K]
    /**
     * Marks an event a reader may safely skip when it does not recognize
     * `type`. Absent means required: a reader meeting an unrecognized type
     * without this marker MUST refuse to reconstruct the session instead of
     * silently dropping the event, because an unrecognized required event may
     * change how the rest of the log is interpreted. A writer sets `true` only
     * on purely informational records whose loss cannot affect reconstruction;
     * defaulting to required means a forgotten marker over-refuses (an
     * inconvenience) rather than silently resuming a gutted session.
     */
    ignorable?: true
  } & (K extends SurfaceEventType ? SurfaceIntent<K> : {
    surfaceOp?: never
    sourceEventSeqs?: never
  })
}[T]
```

`SessionEventType = keyof SessionEventMap`。由于 `SessionEventMap` 可通过合并扩展，对 `SessionEvent` 的 switch 语句禁止使用 `assertNever`：插件添加的变体是合法的未知值；处理已知 case 后在 `default` 中放行。

每个 surface 事件都要求 `surfaceOp`；已知仅日志事件禁止两个 surface 元数据字段。原生未知或已退役的可忽略信封保持不透明。`assistant/message` 嵌入其提供方 stream，并禁止 `sourceEventSeqs`。System、user 与 tool surface 事件可以在来源归属或替换覆盖需要时引用完整、非空且唯一的较早事件集合。`tool/result` 仅在消息带有 `isError: true` 时可以携带 `data.error`；失败结果的失败身份仍可省略。

<a id="surface-types"></a>

## Surface 类型

产生消息的类型（`SurfaceEventType`：`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result`）声明其在有序派生 surface 中的位置。系统消息包含段更新和完整重置；[system-prompt 包](../../packages/core/system-prompt/README.zh.md) 规定其含义。第 0 号节点的系统消息只允许系统消息恰好替换该节点；后续系统节点可以被压缩遮蔽。

### `SurfaceEventType`：事件类型中产生消息的子集

```ts type-equiv
/**
 * The subset of {@link SessionEventType} values whose events produce LLM
 * messages and are eligible to appear on the ordered surface. Only these
 * event types may carry {@link SurfaceOp}; system, user, and tool events may also cite
 * earlier sources through {@link SessionEvent.sourceEventSeqs}.
 */
type SurfaceEventType =
  | 'system/message'
  | 'developer/message'
  | 'user/message'
  | 'assistant/message'
  | 'tool/result'
```

### `SurfaceOp`：事件如何进入 surface

```ts type-equiv
/**
 * How a session event entered the ordered surface. Only valid on
 * {@link SurfaceEventType} events.
 *
 * - `'append'`: added to the tail — normal path for user/assistant/tool
 *   messages.
 * - `{ op: 'replace', startSeq, endSeq }`: replaces surface nodes from `startSeq`
 *   (inclusive) through `endSeq` (inclusive) with this node. Both must exist as
 *   surface nodes in the current surface. `startSeq === endSeq` replaces a single
 *   node. The node's {@link SessionEvent.sourceEventSeqs} must include every
 *   shadowed surface node. Used by compaction; any surface-replacing producer
 *   may use it.
 */
type SurfaceOp =
  | 'append'
  | { op: 'replace'; startSeq: SessionSeq; endSeq: SessionSeq }
```

`'append'` 在尾部追加。`replace` 恰好包含 `op`、`startSeq` 和 `endSeq`；它遮蔽两个当前 surface 节点之间的闭区间，并在原位置插入新事件。相同端点仅替换一个条目。所有引用的事件都必须在日志中早于新事件。位置按 surface 顺序而非数值序号顺序确定。

### `SurfaceIntent`：`session.append()` 的参数

```ts type-equiv
/**
 * Surface placement and cited source-event seqs for {@link Session.append}. Required on
 * message-producing events and forbidden on log-only events.
 */
type SurfaceIntent<T extends SurfaceEventType = SurfaceEventType> = {
  surfaceOp: SurfaceOp
} & (T extends 'assistant/message' ? {
  /** Assistant messages embed their provider stream instead of citing source events. */
  sourceEventSeqs?: never
} : {
  /** Complete non-empty set of known earlier source-event seqs. */
  sourceEventSeqs?: SessionSeq[]
})
```

对 `SurfaceEventType` 事件必填：每个产生消息的事件都必须声明它如何加入 surface（派生模型历史的唯一来源）。面向人类的 transcript（文本记录）是另一个投影，读取的是日志中追加来源的事件，因为 surface 会有意遮蔽替换所概括的范围（见 [dsh-session](../../packages/core/session/README.zh.md) 的 `isAppendSurfaceEvent`）。非 surface 类型在编译期拒绝此参数。

`assistant/message` 不能携带 `sourceEventSeqs`；它的 `stream` 拥有精确 provider 证据。其他 surface event 不引用较早 event 时省略该字段，需要引用时使用完整非空 list。

<a id="plugin-owned-message-projections"></a>
### 插件拥有的消息投影

修改内容的插件用 `@messageProjection` 标记事件声明，并通过 `ctx.sessions.registerMessageProjection()` 注册纯处理器。Session 在提交前通过处理器校验完整决策，应用其不可变消息更新，并推进 `contentGeneration`。缺少处理器时拒绝操作，包括恢复和独立折叠，卸载已经使用的处理器后也会拒绝读取缓存。独立读取器将处理器显式传给 `foldSurface(events, projections)`，并通过 `deriveEventMessage()` 应用 `projectedMessages`。当前格式目录为离线读取器装配第一方处理器。[图片省略插件](compaction.zh.md#image-offload)拥有图片专用的事件及解释逻辑。

```ts type-equiv
/** Readonly history immediately before a message-projection event. */
interface SessionMessageProjectionContext {
  /** Current message-producing event sequences in model-visible order. */
  nodes: readonly SessionSeq[]
  /** Contiguous event window; entries at or beyond the candidate seq are not committed inputs. */
  events: readonly SessionEvent[]
  /** Absolute sequence of the window's first event. */
  baseSeq: SessionLogOffset
  /** Previously projected messages keyed by their original event sequences. */
  messages: ReadonlyMap<SessionSeq, Message>
}
```

```ts type-equiv
/** Pure interpretation of one plugin-owned event that changes existing message content. */
interface SessionMessageProjection<T extends SessionEventType = SessionEventType> {
  /** Event interpreted by this definition; declare it with `@messageProjection` in SessionEventMap. */
  type: T
  /**
   * Validate the complete durable decision before returning any updates. Preserve
   * message identities and publish immutable copies without mutating the input.
   * @param event - candidate event, not yet applied to the supplied history.
   * @param context - history preceding this decision.
   * @returns changed current messages keyed by their original sequences.
   * @throws when the durable decision cannot be applied to this history.
   */
  project(event: SessionEvent<T>, context: SessionMessageProjectionContext): ReadonlyMap<SessionSeq, Message>
}
```

### `SessionSurface`：实时只读 surface 投影

`Session.surface` 返回会话稳定的 `SessionSurface` 视图。同一个增量管理器在提交前校验追加候选事件，并根据已提交事件推进该投影；调用方可以观察成员关系和替换代次，但不能调用校验。

`SurfaceManager(log, baseSeq?, projections?)` 也可以折叠一个连续的已加载窗口，其第一个事件的绝对序号为 `baseSeq`。每个事件在该绝对序号空间中仍保持连续；如果替换跨过窗口头部，由于其声明的范围并不存在，该替换会失败。

```ts type-equiv
/** One system node on the current surface, including an empty head. */
interface SystemSurfaceNode {
  readonly seq: SessionSeq
  /** Whether the logged content array has no blocks; a node with empty text blocks is not empty. */
  readonly isEmpty: boolean
}
```

```ts type-equiv
/** Readonly live projection of the message-producing session events. */
interface SessionSurface {
  /** Current surface event sequences in model-visible order. */
  readonly nodes: readonly SessionSeq[]
  /** Current system nodes in surface order, scanned from the surface on each read; citations do not affect membership. */
  readonly systemNodes: readonly SystemSurfaceNode[]
  /** Monotonic count of committed positional replacements. */
  readonly replaceGeneration: number
  /** Monotonic count of committed replacements and plugin-owned message changes. */
  readonly contentGeneration: number
}
```

### `SurfaceFoldReplacement` 与 `SurfaceFoldResult`：完整的 surface 回放

`foldSurface(events, projections)` 返回一份独立的当前事件 seq 列表，以及每个声明的替换范围实际遮蔽的 seq。实时管理器复用同一套状态转换，但不保留替换历史。每提交一次替换，其 `replaceGeneration` 就递增一次，使增量消费方能够区分纯尾部增长与重写。

```ts type-equiv
/** One replacement operation observed while folding a session surface. */
interface SurfaceFoldReplacement {
  /** Seq of the event that replaced the prior surface range. */
  seq: SessionSeq
  /** Declared inclusive start seq of the replaced surface range. */
  start: SessionSeq
  /** Declared inclusive end seq of the replaced surface range. */
  end: SessionSeq
  /** Actual surface entries removed by the operation, in surface order. */
  shadowedSeqs: SessionSeq[]
}
```

```ts type-equiv
/** Complete result of replaying the surface operations in a session log. */
interface SurfaceFoldResult {
  /** Current surface event sequences in model-visible order. */
  nodes: SessionSeq[]
  /** Replacement operations in event order. */
  replacements: SurfaceFoldReplacement[]
  /** Immutable projected messages, keyed by their original event sequences. */
  projectedMessages: ReadonlyMap<SessionSeq, Message>
}
```

## `Session` 公共 API

### `SessionEventInput`：一个候选事件

```ts type-equiv
/** One positional event call proposed for append, without assigned sequence or time. */
type SessionEventInput = {
  [K in SessionEventType]: readonly [type: K, data: SessionEventMap[K], ...opts: K extends SurfaceEventType ? [opts: SurfaceIntent<K>] : []]
}[SessionEventType]
```

数组中的每个成员将事件类型与对应载荷配对，且仅对产生消息的事件要求surface意图。

`Session` 是所有 Session 类型参数、事件 payload 以及 `ctx.sessions` 返回值使用的接口。`@deepseek-ai/dsh-session` 声明该接口，包含状态访问器、append 方法和历史投影。

```ts type-equiv
/**
 * An event-sourced session: an append-only log of {@link SessionEvent}s with
 * its storage header, and the request state and message history derived from
 * that log. The Session Store package declares the implementing class over
 * Session data, and plugins reach live instances through `ctx.sessions`.
 * @typert object
 */
interface Session {
  /** The ordered surface over this session's event log. */
  readonly surface: SessionSurface

  /**
   * Detached, deep-frozen creation metadata (format version, cwd, lineage,
   * and whether fork history exists). Supplied by the Session data the
   * implementation is constructed over. Kept out of the event log — it is a
   * storage concern, not replayable conversation state.
   */
  readonly header: SessionHeader

  /** Number of leading events inherited from this Session's fork parent. */
  readonly inheritedEventCount: SessionLogOffset

  /** The session identity, derived from its durable header's single copy. */
  readonly id: SessionId

  /**
   * The constructor seed length (0 without one), before any marker appended
   * during construction. Seed events never publish on `session/event`. A
   * marker appended before the store attaches occupies this seq without
   * publishing either; otherwise this seq is available for the next append.
   *
   * This in-process offset is not persisted. A fork seed can already contain
   * the child's inherited marker and synthetic closers, so its child-owned
   * history starts at {@link inheritedEventCount}, before this offset. A
   * resumed Session's seed contains its full stored log, while its inherited
   * count keeps the durable fork cut. Consumers needing complete canonical
   * history start at seq 0.
   */
  readonly firstLiveSeq: SessionLogOffset

  /**
   * First event produced for this object lifecycle. A new fork includes its
   * child-owned seed marker and closers; a restored Session starts after its
   * complete stored prefix. This in-process capture offset is not persisted.
   */
  readonly firstLifecycleSeq: SessionLogOffset

  /**
   * Return the immutable event stored at one exact sequence number.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @param seq - event sequence number.
   * @returns the accepted event, or undefined when the log does not contain it.
   */
  eventAt(seq: SessionSeq): SessionEvent | undefined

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
  snapshotEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): readonly SessionEvent[]

  /**
   * Read an immutable snapshot of a half-open event sequence range.
   * The range is captured when the call starts; later appends do not change the result.
   * @param fromSeq - non-negative inclusive sequence number; defaults to the log start.
   * @param toSeqExclusive - non-negative exclusive sequence number; defaults to the current end.
   * @returns a frozen array of the selected deeply frozen events.
   */
  readEvents(fromSeq?: SessionLogOffset, toSeqExclusive?: SessionLogOffset): Promise<readonly SessionEvent[]>

  /**
   * Return this Session's events after its fork-inherited prefix.
   * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
   * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
   * @returns a fresh array containing child-owned events in log order.
   */
  ownEvents(): readonly SessionEvent[]

  /**
   * Whether one existing event position is outside the fork-inherited prefix.
   * @param seq - event position in this Session.
   * @returns true when the event belongs to this Session rather than its parent.
   */
  isOwnSeq(seq: SessionSeq): boolean

  /** The next event's sequence number — always the log length (the `seq = log.length` contiguity contract). */
  readonly seq: SessionLogOffset

  /** Current event while synchronously notifying a batch's observers. */
  readonly currentBatchPublication: SessionEvent | undefined

  /**
   * Append consecutive events together after validating every candidate.
   * Observers read the complete committed log and final message surface.
   * Listener registration changes during publication take effect on the next append.
   * Persistence listeners retain their own durability rules.
   * @param inputs - event payloads and surface intents in commit order. An empty array records no events.
   * @returns immutable committed events in the same order.
   * @throws if the Session cannot accept writes, including an empty append, or
   *   any candidate fails validation. For a store-owned, announced Session,
   *   every frozen candidate is checked synchronously through the owner
   *   carrier's `session/before-append` bail before any member is written: the
   *   first returned `Error` rejects the whole group, and an unexpected throw
   *   propagates unchanged without changing the log.
   */
  append(inputs: readonly SessionEventInput[]): readonly SessionEvent[]

  /**
   * Append one typed event to the log and synchronously notify observers via
   * the store-owned, module-private publication hooks. The hot path never blocks
   * on I/O — persistence plugins buffer asynchronously. Once the event enters
   * the log, the append is committed: observer failures are logged and
   * contained per listener, so they do not change the return value or prevent
   * later listeners from observing the same accepted event.
   * Independent Sessions append without notifying store observers. Once a store
   * prepares or enters the instance, writes require a completed creation
   * announcement and remain disabled after removal.
   *
   * @param type - The event type (key of {@link SessionEventMap}).
   * @param data - The event payload; must be JSON-serializable.
   * @param opts - Surface metadata: `surfaceOp` controls how the event enters
   *   the ordered surface; `sourceEventSeqs` lists the seq numbers of earlier
   *   events this one derives from. REQUIRED for
   *   {@link SurfaceEventType} events (every message-producing event must
   *   declare how it joins the surface, the sole source of derived model
   *   history) and
   *   rejected by the compiler for non-surface types like `turn/start` or
   *   `assistant/attempt`. Assistant messages embed their exact provider
   *   stream and cannot cite top-level source events.
   * @returns the logged event — its assigned `seq`/`time` plus the SNAPSHOT of
   *   `data` that entered the log, so reading `event.data` back sees the logged
   *   value, never the caller's still-mutable input.
   * @throws if a store-owned Session is unentered or its creation announcement
   *   has not completed, or if `data` or surface
   *   metadata is not losslessly JSON-serializable
   *   (BigInt, function, symbol, undefined, negative zero, non-finite number,
   *   circular reference, sparse array, or an exotic object such as
   *   Map/Set/Date/class instance), or when the candidate violates the
   *   request-header empty-field or tool-error consistency rules, or the
   *   canonical surface contract (marker shape and eligibility, unique
   *   earlier source-event references, positional replacement validity, and complete
   *   shadowed-node coverage). One iterative pass reads, validates, and
   *   copies each nested value once, so a stateful getter cannot supply one value
   *   to validation and another to storage. The event log is the durable source
   *   of truth, so a bad event fails at the append site rather than later during
   *   a backend flush. For a store-owned, announced Session, the frozen
   *   candidate is checked synchronously through the owner carrier's
   *   `session/before-append` bail before the log changes: the first returned
   *   `Error` rejects the append, and an unexpected throw propagates unchanged.
   *   An append reentered while this acceptance/publication boundary is open
   *   also rejects before the log changes. An array append checks every frozen
   *   candidate first, so one rejection rejects the whole batch.
   */
  append<T extends SessionEventType>(
    type: T,
    data: SessionEventMap[T],
    ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent<T>] : []
  ): SessionEvent<T>

  /**
   * The {@link EpochHeader} in force after the log's last header event — the
   * header the NEXT request will be compared against — or undefined before
   * the first `request/header` snapshot. The Session implementation maintains
   * it incrementally: each header event is folded once, when first seen, so a
   * per-step read costs O(new events).
   * @returns the canonical folded header, or undefined when no header event exists yet.
   */
  requestHeader(): EpochHeader | undefined

  /**
   * Return the latest resolved route metadata, or `undefined` before the first
   * `request/context` event. The Session implementation folds each event once.
   * @returns the latest immutable route metadata.
   */
  requestContext(): RequestContext | undefined

  /**
   * Fold unseen committed events into capability-independent tool history.
   * Initial access reconstructs inherited history; later reads consume only new events.
   * @returns an immutable snapshot for LLM request projection, including historical addition definitions.
   */
  toolHistory(): ToolHistory

  /**
   * Derive the LLM message history by walking the ordered sequences of
   * message-producing events maintained by `surfaceOp` markers. The
   * surface is the single source of derived history: every message-producing
   * append records its `surfaceOp`, so a raw event with no marker (a chunk, a
   * turn boundary) is correctly absent, and a compaction `replace` deletes the
   * shadowed nodes from the derivation. The projection rules are
   * {@link deriveEventMessage}, with logged message projections applied
   * without changing node membership or message identity.
   *
   * CACHED: pure tail growth costs O(new nodes); a replacement or message projection
   * ({@link SessionSurface.contentGeneration}) rebuilds. The returned array is
   * a fresh snapshot per call (later appends never grow an array a caller
   * already holds); the `Message` objects in it are SHARED and **deep-frozen**.
   * Unchanged content reuses frozen event data; projected blocks are frozen
   * derived copies. Consumers cannot mutate the log through either form.
   * @returns a fresh array of the shared, frozen derived history.
   */
  deriveMessages(): Message[]

  /**
   * Project one event with all committed message projections applied.
   * The original durable event remains unchanged.
   * @param event - the event to project.
   * @returns the derived message, or null when the event produces none.
   */
  deriveEventMessage(event: SessionEvent): Message | null
}
```

`@deepseek-ai/dsh-session-store` 声明实现该接口的类。去除方法体的声明与源码保持同步，保留 `Session.fromData` 构造入口与数据成员，包括 `dsh-session-data` 通过模块增强贡献的 `readonlyView` 成员。存储操作仍由生成的 [`ctx.sessions` 小节](#ctxsessions--sessionstore)记录。

```ts public-api
/**
 * An event-sourced session: an append-only log of {@link SessionEvent}s.
 *
 * Plain class (not a Service) — instances are constructed over session data,
 * and plugins reach live instances through `ctx.sessions`.
 */
declare class Session implements SessionInterface {
  get surface(): SessionSurface;
  readonly header: SessionHeader;
  readonly inheritedEventCount: SessionLogOffset;
  get id(): SessionId;
  readonly firstLiveSeq: SessionLogOffset;
  readonly firstLifecycleSeq: SessionLogOffset;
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
      options: SessionConstructionOptions & { readonly projections?: readonly SessionMessageProjection[] },
    ): Session;
  /**
     * Return the immutable event stored at one exact sequence number.
     * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
     * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
     * @param seq - event sequence number.
     * @returns the accepted event, or undefined when the log does not contain it.
     */
  eventAt(seq: SessionSeq): SessionEvent | undefined;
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
    ): readonly SessionEvent[];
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
    ): Promise<readonly SessionEvent[]>;
  /**
     * Return the read-only view of this Session's data: the same object on every
     * call, sharing the log and seeing later appends.
     * @returns the data's view.
     */
  readonlyView(): ReadonlySessionData;
  /**
     * Return this Session's events after its fork-inherited prefix.
     * @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
     * See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
     * @returns a fresh array containing child-owned events in log order.
     */
  ownEvents(): readonly SessionEvent[];
  isOwnSeq(seq: SessionSeq): boolean;
  get seq(): SessionLogOffset;
  get currentBatchPublication(): SessionEvent | undefined;
  append(inputs: readonly SessionEventInput[]): readonly SessionEvent[];
  append<T extends SessionEventType>(
      type: T,
      data: SessionEventMap[T],
      ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent<T>] : []
    ): SessionEvent<T>;
  /**
     * Read the latest canonical request header without opening a live Session.
     * @param data - the Session data whose registered state holds the header.
     * @returns a borrowed read-only header, null before the first request, or undefined when the state is unavailable.
     * @throws The recorded failure if the header state could not be restored or updated.
     */
  static readRequestHeader(data: ReadonlySessionData): Readonly<EpochHeader> | null | undefined;
  /**
     * The {@link EpochHeader} in force after the log's last header event — the
     * header the NEXT request will be compared against — or undefined before
     * the first `request/header` snapshot. Read from the `requestHeader` state
     * the Store registers on `sessionData`.
     * @returns the immutable header, or undefined when no header event exists yet.
     */
  requestHeader(): EpochHeader | undefined;
  /**
     * Return the latest resolved route metadata, or `undefined` before the first
     * `request/context` event. Read from the `requestContext` state the Store
     * registers on `sessionData`.
     * @returns the latest immutable route metadata.
     */
  requestContext(): RequestContext | undefined;
  /**
     * Return the capability-independent tool history for request projection.
     * Read from the `toolHistory` state the Store registers on `sessionData`.
     * @returns the immutable snapshot: the current series' active declarations
     * with the historical additions recorded by developer messages, or the
     * complete active declarations alone while the latest header lacks its
     * update record.
     * @throws `HarnessError` with code `SESSION_STATE_UNREGISTERED` when the state is not registered.
     */
  toolHistory(): ToolHistory;
  deriveMessages(): Message[];
  deriveEventMessage(event: SessionEvent): Message | null;
}
```

## 派生历史：`deriveMessages()` 与 `deriveEventMessage()`

`Session.deriveMessages()` 将事件日志投影为模型看到的 `Message[]`。它是缓存的（每个 surface 节点在首次出现时投影一次；surface 重写触发重建）且冻结的（每次调用返回一个新数组，引用共享的深冻结消息，因此通过投影修改已记录的历史在类型上不可表达）。`deriveEventMessage(event)` 是折叠所应用的逐节点纯函数，公开暴露以便外部重建器能以完全相同的规则投影日志前缀，不会与缓存产生分歧。投影规则：

- `user/message` → 一条携带确切 `content` 的 user 消息；可选 envelope 仅作为日志中的展示元数据保留。
- `assistant/message` → 一条 assistant 消息，包含生成它的提供方和模型，以及可选的适配器私有回放状态。其嵌入式紧凑 stream 是回放、usage 与 UI 证据，而不是第二条 message。**内容为空的** `assistant/message` 也会跳过：因 max-tokens 而截断且无内容的步骤仍会记录一条 `assistant/message` 来保存 stream、usage、提供方和模型，但无内容的 assistant 轮次不得进入提供方 transcript（文本记录）。
- `tool/result` → 一条一等 tool-role 消息，携带结果内容与工具调用标识。
- `user/message`（注入上下文，即非 `user` 来源）→ 按时间顺序在相应位置生成一条 user-role 消息，并原样承载其 `content`；其类型化 source 标明生产方，并携带所有生产方专用数据。

其余所有事件（`turn/*`、`step/*`、`assistant/attempt`、插件所属的 `llm/retry`）均为结构信息，不会投影为消息。token 记账会展开每个 `assistant/message` 或 `assistant/attempt` 的嵌入式 stream，message 顶层 `usage` 存在时仍是已提交 message 的权威。失败的模型请求 attempt 因此可以保留提供方 usage，而无需虚构 assistant message。当前逻辑校验会拒绝没有提供方／模型的 request header 和 assistant 消息，而不会猜测路由；受支持的历史表示会在当前 Session 存在前，由其相邻格式迁移边归一化并校验。

## 通过 Session 数据 fork

`data.fork(childId, { at, meta?, signal? })` 通过数据所在上下文的 `sessionData` 服务创建可写子数据。`at` 是必填的包含端点源事件序号：子数据继承 `[0..at]`，获得带标记的继承事件，并以 fork 工具结果及 step/turn 结束事件关闭开放尾部。子 header 默认继承源 `cwd`，由 `meta.cwd` 覆盖；其他 header 字段只来自 `meta`。位于或超过 `persistedEventCount` 的切点未被存储并被拒绝，因此继承切点与同来源共享的前缀都是 `at + 1`。`buildForkCreation` 计算 provider 使用的子头部、seed、继承切点与 `parentSource` 边界。

用 `ctx.agents.createFromData(childData, { signal })` 启动子会话，或按低层生命周期依次调用 `ctx.sessions.prepare`、`await childData.flush()`、`enter` 与 `announce`。日志之外的边界会抛出错误码 `INVALID_BOUNDARY` 的 `SessionForkError`；未实现 fork 的数组数据以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝。

`SessionHeader.isSeeded` 报告 fork 历史而不暴露位置整数。`Session.inheritedEventCount` 保留校验后的精确切点；`ownEvents()` 返回该切点及之后的事件，`isOwnSeq(seq)` 只接受实际存在的子级位置。

<a id="host-fork"></a>

## Host fork：`ctx.sessionController.forkSession`

`session.fork` 与 `sidechat.fork` 通过同一个 Host 操作 `ctx.sessionController.forkSession(sessionId, plan)` 创建子会话。它在不恢复来源的情况下观察来源，用该观察调用 `plan`，在来源的已存储事件上解析返回的切点，用 `data.fork` 存储子会话，发布按来源的 Agent preset 组装的 Agent，并把子会话挂接到来源所属的 Workspace。来源始终不被改动。调用方在 `plan` 中抛出 `RemoteError` 来拒绝来源；`plan` 返回之前不存储任何内容。

```ts type-equiv
/**
 * The cut a fork caller names. Every kind resolves over stored events only, so
 * the interrupted-turn closers a cold read appends in memory are never selected.
 */
type ForkCut =
  /** The named event. */
  | { readonly kind: 'exact'; readonly seq: SessionSeq }
  /** The last completed turn and the standalone events after it. */
  | { readonly kind: 'latest-completed-turn' }
  /** The last stored event of a Session that has started a turn, a running turn included. */
  | { readonly kind: 'latest-started' }
  /** Immediately before one `user/message` that a turn admitted. */
  | { readonly kind: 'message-before'; readonly messageId: MessageId }
```

每种切点解析为子会话继承到的包含端点事件序号，或者解析不到事件，`forkSession` 把后者报告为 `session/fork-unavailable`：

| 切点 | 解析为 | 解析不到事件的条件 |
|---|---|---|
| `exact` | `seq` | `seq` 不是已存储事件 |
| `latest-completed-turn` | 最后一个 `turn/end`，并向后延伸到下一个 `turn/start`、`step/start`、追加型 `user/message` 或 `agent/inbox/spliced` 之前 | 没有已存储的 `turn/end` |
| `latest-started` | 最后一个已存储事件 | 没有已存储的 `turn/start` |
| `message-before` | 见下文 | 该消息未被存储，或下文没有适用的规则 |

`message-before` 按消息所在位置，切在一条 `user/message` 的紧前面：

| 消息的位置 | 解析为 |
|---|---|
| 某轮次第一步的首条消息 | 上一轮次的 `turn/end` 及其独立尾部，因此该轮次自身的 `turn/start` 与 `step/start` 不被继承；此前没有已结束轮次时解析不到事件 |
| 后续步骤的首条消息，例如插话 | 上一步骤的 `step/end` 及其独立尾部，保留该轮次已完成的步骤；`data.fork` 以 `forked` 结束该轮次 |
| 同一步骤内更晚的消息 | 它之前最后一个不是上下文快照的事件，保留该步骤内更早的输入；`data.fork` 以 `forked` 结束该步骤与该轮次 |
| 在所属轮次结束之后、所属轮次的任何步骤之前，或在所有轮次之外 | 解析不到事件 |

```ts type-equiv
/** Work one fork caller runs on the unpublished child Agent during its setup. */
type ForkSetupHook = (agentCtx: Context, agent: Agent) => void | Promise<void>
```

```ts type-equiv
/** What one fork caller chooses for the source it inspected. */
interface ForkPlan {
  /** The cut, resolved over the source's stored events. */
  readonly cut: ForkCut
  /** Child header fields that classify the child and name its source; omitted for an ordinary fork. */
  readonly meta?: Pick<SessionForkMeta, 'origin' | 'parentSession'>
  /** Runs first in the child's setup, before model selection is installed and the Agent preset mounts. */
  readonly beforePresetMount?: ForkSetupHook
  /** Runs last in the child's setup, after the Agent preset mounts. */
  readonly afterPresetMount?: ForkSetupHook
}
```

```ts type-equiv
/**
 * Inspect the observed source and choose its fork. A refusal is thrown as the
 * `RemoteError` the caller reports; nothing is stored before the plan returns.
 */
type ForkPlanner = (source: SessionObservation) => ForkPlan | Promise<ForkPlan>
```

两个钩子都在子会话的 setup 内、其 Agent 发布之前运行，并收到子 Agent，其 Session 已持有继承的前缀。`beforePresetMount` 在安装模型选择和挂载 Agent preset 之前运行；`afterPresetMount` 在 preset 挂载其投影单元之后运行。钩子抛出异常会使 fork 失败：子会话仍是完整的已存储 Session，但不会被发布。

<a id="session-deletion-set"></a>
## 会话删除集合

永久删除一个会话（[Workspace 子系统](workspace.zh.md#session-deletion)）时，也会删除只作为它的组成部分而存在的会话。删除集合从被请求删除的会话出发，沿 `SessionHeader.parentSession` 从每个成员传递地进入 `origin` 为 `subagent` 或 `side` 的子会话。普通 fork（包括在 `parentSession` 中仍记录来源的历史 fork）和 `rewind` 子会话不是成员：它们是独立的会话，fork 保留自己继承的历史副本。`subagent` 会话不能作为被请求删除的会话；它只随创建它的会话一起删除。

<a id="session-data"></a>

## Session 数据

`Session` 构建在 Session 数据之上：头部、继承切点、事件日志，以及可写数据所持有的写句柄。[`dsh-session-data`](../../packages/core/session-data/README.zh.md) 是定义这一数据层的库。`ReadonlySessionData` 读取事件与状态，并在一个包含端点的事件处 fork 子数据；对读取打开的数据还携带 `persistedEventCount`。`SessionData` 增加写入、`flush`、`close` 与 `readonlyView`，并持有写句柄直到 `close()`。可写实例返回一个缓存的转发视图；只读实例从 `readonlyView()` 返回自身。数据关闭后视图仍可读取。业务代码依赖这些接口。`ReadonlyArraySessionData` 是该包中的数组实现，承载全部行为，包括 `append`、`flush` 与 `close`；`writable` 标志区分两类实例。只读实例以 `SESSION_DATA_READONLY` 拒绝 `append`，`ArraySessionData` 就是置位该标志的同一个类。数组数据不持有服务上下文：它用自己的事件服务每次读取，并拒绝 `fork`。需要服务的数据 provider 继承 `ReadonlyArraySessionData`，并用 `buildForkCreation(source, childId, options)` 计算 fork 子会话的头部与创建选项。

`ctx.sessionData` 服务从身份与元数据（`create(id, meta?, options?)`，内部构建头部）或完整头部（`create(header, options?)`）创建新数据，并打开已存数据用于写入或读取。其抽象定义 `SessionDataService` 位于 `dsh-session-data`；持久化 provider 是 [`@deepseek-ai/dsh-session-data-persisted`](../../packages/session/session-data-persisted/README.zh.md)。模块增强为定义接口贡献 `Session.readonlyView` 与 `SessionStore.prepare(data, options)`，因此调用这些成员的程序要加载该包。`SessionConstructionOptions` 携带共享的 `create`/`restore` mode；`prepare` 与 `Session.fromData(data, options)` 把数据所有权留给调用方，发布需要 `enter` 与 `announce`（进入前 `await data.flush()`）。缺失 Session 或无后端时，provider 传出 `dsh-session-persistence` 的 `SessionPersistenceNotFoundError`；后端错误原样传出。其他数据失败使用 `dsh-session-data` 导出的 `HarnessError` 错误码：读取打开校验失败时为 `SESSION_DATA_CORRUPT`，只读实例收到 `append` 时为 `SESSION_DATA_READONLY`，数组数据拒绝 `fork` 时为 `SESSION_DATA_SERVICE_UNAVAILABLE`。

`dsh-session` 的 `checkSessionLog` 校验头部、事件信封、序号与继承切点，返回数组数据构造函数接管所有权的 `CheckSessionLogResult`。surface 重放在构造 Session 时单独运行；`dsh-session-store` 的 `validateSessionLog` 不构造 Session 就组合这两项检查。

```ts type-equiv
/** A validated session log: header, inherited cut, and events. */
interface CheckSessionLogResult {
  /** Validated, deeply frozen header. */
  readonly header: SessionHeader
  /** Inherited event count validated against `header` and `events`. */
  readonly inheritedEventCount: SessionLogOffset
  /** Accepted seed events, contiguous from seq 0, in a new array owned by the caller. */
  readonly events: SessionEvent[]
}
```

```ts type-equiv
/** Inputs of {@link ReadonlySessionData.fork}. */
interface SessionForkOptions {
  /** Inclusive fork point: the child inherits events `[0..at]`. */
  readonly at: SessionSeq
  /** Child header fields; omitted `cwd` inherits the source header's cwd. */
  readonly meta?: SessionForkMeta
  /** Cancellation forwarded to child storage. */
  readonly signal?: AbortSignal
}
```

```ts type-equiv
/** Read-only access to one Session's header, inherited cut, and events. */
interface ReadonlySessionData {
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
```

```ts type-equiv
/** Writable Session data: the event log plus the write handle it owns. */
interface SessionData extends ReadonlySessionData {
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
```

```ts type-equiv
/** Options for {@link SessionDataService.create}. */
interface SessionDataCreateOptions {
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
```

状态按 key 登记与读取。`ctx.sessionData.register(registration)` 在创建数据的服务上登记一个 `SessionStateDefinition`，可选带其持久化形式（`stateVersion`、`stateSchema`）；服务在每个已提交事件上推进所有已登记状态，`data.getState(key)` 或 `data.getStates(keys?)` 在当前日志末尾读取状态及其 meta（`seq`、`stateVersion`、`registered`、`error`）。某个 key 在某份数据上的首次读取从 `definition.init(header, inheritedEventCount)` 起折叠整条日志；之后的读取只应用新追加的事件。只读视图共享创建它的数据的 cell。Session Store 经 `ctx.inject(['sessionData'], …)` 登记内核定义，并把前两个保留在包内的 `src/request-header.ts` 中，只有 Session 读取它们：`requestHeaderStateDefinition` 规范化最新的 `request/header` 快照，`requestContextStateDefinition` 复制最新的 `request/context` 路由元数据，两者的初值都是 `null`。`Session.requestHeader()` 与 `Session.requestContext()` 按 key 读取它们，冻结每个新状态，并在状态为 `null` 或 key 未登记时返回 `undefined`；`Session.toolHistory()` 在其 key 未登记时抛错。

```ts type-equiv
/**
 * One state derived from a Session log: a key naming the state, the state of
 * the empty log, and a pure transition over committed events. A registered
 * definition ({@link SessionDataService.register}) is read by key with
 * {@link ReadonlySessionData.getState}.
 */
interface SessionStateDefinition<K extends string, S> {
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
```

`fork(childId, { at, meta, signal })` 通过创建该数据的 `sessionData` 服务创建可写子数据，以本数据为父来源，以事件 `[0..at]` 为继承前缀。共享的父前缀止于 `at + 1`，即子数据的 `inheritedEventCount`。`at` 不是该数据的已存储事件时，fork 以 `SessionForkError`（错误码 `INVALID_BOUNDARY`）拒绝，这包括位于或超过 `persistedEventCount` 的切点：为读取而打开的数据在那里持有存储中没有的中断轮次结束事件；核心数组数据以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝它未实现的 fork，服务支撑的数据在绑定的服务已随其插件过期时以同一错误码拒绝，且不写入存储。

<a id="why-a-turn-ended-turnendreasonmap"></a>

## 轮次的结束原因：`TurnEndReasonMap`

`turn/start` 没有 trigger 字段。已进入的 `user/message` 批次记录进入每个步骤的内容，`llm/retry` 记录请求恢复，idle 注入则保持待处理，直到唤醒交付抵达后续 pre-step。实时轮次会保留停止驱动器的类型化 [`AgentCancelCause`](core.zh.md#the-agent-handle)；只有在导入受支持的粗粒度取消记录且记录未保存调用方时，持久化才使用额外的 `{ kind: 'legacy' }` 原因。

```ts type-equiv
/** Durable cancellation cause, including imports whose original coarse record carried no cause. */
type TurnEndCancelCause = AgentCancelCause | { readonly kind: 'legacy' }
```

```ts type-equiv
/**
 * Why a turn ended. Merge-extensible sum type.
 */
interface TurnEndReasonMap {
  completed: { kind: 'completed' }
  /** A cancellation request interrupted the live turn. */
  aborted: { kind: 'aborted'; reason: TurnEndCancelCause }

  blocked: { kind: 'blocked' }
  /**
   * The turn failed. `error` is always a structured failure: the `LlmError`
   * facts verbatim, or `{ message: errorChain(error), code }` flattened from
   * any other error under the `UNKNOWN` code. Released logs may also carry
   * `TOOL_ACTIVATION_FAILED`.
   */
  error: { kind: 'error'; error: LlmFailure }
  /** At least one step reached its output-token ceiling, even if a plugin continued the turn. */
  'max-tokens': { kind: 'max-tokens' }
  /**
   * A crash-orphaned turn was closed after the fact: agent-loop resume appends
   * this closer for a stored log whose last turn never ended, and session-query
   * synthesizes it on cold reads. The loop never emits this marker live, and
   * the events recorded before the crash remain intact.
   */
  interrupted: { kind: 'interrupted' }
  /**
   * Fork-seed construction closed a turn that was still open at the fork
   * boundary in the source session. Only fork seeds carry this marker — the
   * loop never emits it — and the source events before the boundary remain
   * intact in the child.
   */
  forked: { kind: 'forked' }
}
```

`max-tokens` 与模型调用中同名的 `FinishReason` 对应：只要轮次内有任何步骤以 `max-tokens` 结束，整个轮次就以 `max-tokens` 而不是 `completed` 结束（即使之后继续执行，截断事实仍优先），让消费方能够区分正常停止和截断停止。取消和错误仍是不同的结果。loop 不会实时发出 `interrupted` 或 `forked`：崩溃恢复合成 `interrupted`（见 [persistence.md](persistence.zh.md)），而 fork 种子构造合成 `forked`。该 map 可通过合并扩展。

## 执行封闭与独立事件

一个轮次包围一次模型循环执行，而不是整个会话日志。AgentLoop 只会在轮次内进入 pre-step 批次时记录注入的 `user/message` 事件；插件所属的纯日志事件仍可出现在 `turn/end` 与下一个 `turn/start` 之间，占用事件 seq 但不递增轮次编号。持久化会将每个连续且已接受的事件纳入有界持久化批次，而崩溃修复只关闭确实仍处于开放状态的尾部轮次。需要即时持久性屏障的生产方会显式等待 `ctx.sessions.flush(session)`。

可合并扩展事件的关系由声明它的插件拥有，因此核心不会仅因没有开放轮次就拒绝未知事件。

## 种子结束边界：`session/end-seed`

`buildForkSeed` 在精确的 inherited-prefix cut 追加 `session/end-seed { inherited: true }`，然后添加合成的 fork 结束事件。`Session` constructor 保留该预先构造的 marker，或在 seed 仅含 inherited prefix 时追加 marker。restore 保留 tagged marker，并且只在完整 stored seed（可以为空）尚未以 marker 结尾时追加普通 `session/end-seed {}`。没有 fork lineage 的创建在同一条件下，于起始的 seed 或 data 含有事件时追加普通 marker；空的 seed 或空数据与省略 seed 一样不追加。两种形式都只进入 log 且不产生 message；只有 constructor 和 `buildForkSeed` 可以创建它们。

对于 fork lineage，定位 payload 携带 `inherited: true` 的最后一个 marker；当前格式 decoding 只在 `SessionHeader.isSeeded` 为 true 时要求该 marker，并从其 seq 推导 `inheritedEventCount`。对于 lifecycle ownership，定位任一形式的最后一个 `session/end-seed`。重新打开已经以任一 marker 结尾的 seed 时，不会再追加普通 marker。

它之所以必要，是因为种子历史与实时工作在字节层面完全相同，这会让任何拥有独立开／闭括号的插件失效：一个未配对的 `compaction/start`，无论写入方是在压缩中途崩溃、还是此刻正在压缩，读起来都一样。在 `session/end-seed` 之前的开启标记来自构造种子，并且属于一个已结束的生命周期，无论结束原因为何（崩溃、进程接替，或从仍在运行的父会话 fork 出来），因此其所有方可以视之为已死。这只覆盖*本*会话继承的括号：另一个并发存活的会话可能在同一段历史上持有开放括号，而它自己的边界在别处，因此容忍并发写入方还需要日志之外的存活信号。核心写入该边界但不从中读取任何内容——括号的词汇表仍归其所属插件，这也正是崩溃修复只关闭轮次／步骤／工具边界而从不处理 `compaction/*` 的原因。

按真人活动排序 Session 的消费方会排除该边界：接手 Session 不算工作，因此按日志尾部排序会把每个打开过的 Session 顶到最前。

## 插件贡献的仅日志事件

插件可以通过 declaration merging 添加额外的 `SessionEventMap` 类型。这些是**仅日志**事件：不是 `SurfaceEventType`（不携带 `surfaceOp`，不参与派生历史）。事件所有方决定它们属于一个开放的执行轮次，还是可以独立位于轮次之间。生成的[持久化日志事件目录](../persistence-catalog.zh.md)会列出每个核心或插件贡献的事件；压缩 seam 的 `compaction/*` 语义在 [compaction.md](compaction.zh.md) 中讨论。

如果同一个插件事件族中的多条事件要组装成一个 Web Client Conversation Node，该事件族中的每条 start、update、result、resource 或 interruption 事件都必须携带或独立推导出同一个稳定业务 id。此要求只约束需要关联的 Node 事件族，并不要求每条 Session 事件都有业务 id；Client 因此无须根据相邻关系猜测归属，也无须扫描历史。参见 [Conversation 子系统](conversation.zh.md)。

钩子桥接层的 `hook/invoked` / `hook/result` 对（来自 `@deepseek-ai/dsh-hook-protocol`）通过 `handlerId` 关联。`UserPromptSubmit`、`PreToolUse`、`PostToolUse` 与 `Stop` 在 loop 已打开的轮次内触发，因此其 `hook/*` 记录天然位于轮次之内。`SessionStart` 不生成 `hook/*` 记录，因为它在轮次 1 之前运行；其上下文会在 inbox 中保持待处理，直到唤醒交付打开一个轮次。

### 插件记录

实验性包在 `PluginRecordMap` 中声明插件自有的状态：`appendPluginRecord()` 根据每项声明约束名称与 payload 类型，并在 `plugin:` 命名空间中追加一条带 `ignorable: true` 标记的事件。`pluginRecordOf()` 读取已存记录，其 payload 为未知类型，不受当前声明约束。[实验性持久化目录](../experimental-persistence-catalog.zh.md)列出当前声明。调用方限制、保留方式与读取路径见[包 README](../../packages/core/session-store/README.zh.md#write-experimental-plugin-records)。

```ts type-equiv
/**
 * Event type of an experimental plugin record: `plugin:` followed by
 * slash-separated segments of lowercase letters, digits, `.`, `_`, and `-`,
 * each starting with a letter or digit. A record type is never a
 * {@link SessionEventMap} member.
 */
type PluginRecordType = `plugin:${string}`
```

```ts type-equiv
/**
 * Payloads written by experimental packages, keyed by their `plugin:` record
 * names. Packages augment this map to type writes and enter the current plugin
 * record catalog; these declarations do not enter {@link SessionEventMap} or
 * released persistence schemas. Stored records still require owner validation.
 */
interface PluginRecordMap {}
```

```ts type-equiv
/**
 * One committed experimental plugin record, read from the log by
 * `pluginRecordOf`. The record's owner validates `data` before use, because a
 * restored record carries whatever JSON an earlier build of its owner wrote,
 * or a V3 event that a format migration renamed into the `plugin:` namespace held.
 */
interface PluginRecord {
  /** The record type, chosen by the owning plugin. */
  readonly type: PluginRecordType
  /** The record's position in the Session log. */
  readonly seq: SessionSeq
  /** Unix epoch milliseconds at append. */
  readonly time: number
  /** The JSON payload as committed. */
  readonly data: unknown
}
```

## 持久性约定

持久化后端依赖的约定如下：持久日志无损保存每个事件，每个 Assistant attempt 都是一个 `assistant/message` 或 `assistant/attempt`，其嵌入式紧凑 stream 会保留原始带时间 chunk。`seq` 在这些 settlement 与所有交错事件之间保持连续。后端可以为事件批次选择自己的存储 framing，只要句柄的 `read()` 返回与追加时完全一致的事件即可；当前 JSONL 每个事件写一行（见 [persistence.md](persistence.zh.md)）。所有 `event.data` 都必须可序列化为 JSON；`Session.append` 会从源头强制这一要求（遇到不可序列化数据时抛出），因此错误事件绝不会进入日志，`session.snapshotEvents()` 始终与后端可持久化的内容一致。新增会携带不可序列化数据、破坏核心执行嵌套或违反事件所有方声明关系的事件类型，都会构成磁盘格式的破坏性变更。

消费此约定的后端见 [persistence.md](persistence.zh.md)。

## Session 日志上传排除条件

`ctx.sessionLogDeepSeek.registerExclusion()` 注册归调用方所有的判断函数，输入为 `SessionLogUploadRequest`。任意条件匹配时，在读取 Session 事件前省略日志贡献与接受回调。没有条件匹配时保留普通上传资格判断。[包 README](../../packages/session/session-log-deepseek/README.zh.md#upload-exclusions) 定义失败与释放行为。

```ts type-equiv
/** Request identity inspected before preparing a Session-log contribution. */
interface SessionLogUploadRequest {
  /** Live Session whose canonical log would be contributed. */
  readonly sessionId: SessionId
  /** Auxiliary request classification; absent for ordinary conversation requests. */
  readonly purpose?: string
}
```

```ts type-equiv
/**
 * Synchronous, side-effect-free upload exclusion owned by its registering plugin.
 * @param request - request identity; the predicate must not mutate it.
 * @returns `true` to omit the log field and acceptance callback, or `false` to keep checking eligibility.
 */
type SessionLogUploadExclusion = (request: SessionLogUploadRequest) => boolean
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsessionautoresume--sessionautoresume"></a>

### `ctx.sessionAutoResume` — `SessionAutoResume`

Host service behind the `sessionAutoResume` Remote namespace.

```ts cordis-catalog
/**
 * Stream the current startup candidates: one view on open, then one after
 * each coalesced change, until the carrier closes the stream or the service stops.
 * @param signal - cancellation owned by the Remote stream carrier.
 * @returns whole-view frames.
 */
@Remote({ mode: 'stream' }) async *watch(signal: AbortSignal): AsyncIterable<SessionAutoResumeView>

/**
 * Apply one user decision. Resumed Sessions join the restoration queue;
 * dismissed undecided Sessions are forgotten durably; dismissed settled
 * items leave this run's report; acknowledged earlier runs' reports are
 * deleted. Ids in any other state are ignored.
 * @param decision - Sessions to resume and to clear, and earlier runs to close.
 */
@Remote decide(decision: SessionAutoResumeDecision): void
```

Source: [`packages/experimental/session-auto-resume/src/index.ts`](../../packages/experimental/session-auto-resume/src/index.ts)

<a id="ctxsessioncontroller--sessioncontroller"></a>

### `ctx.sessionController` — `SessionController`

Host service backing the generated `ctx.remote.session` namespace.

```ts cordis-catalog
/**
 * Resolve or resume one ordinary Session for another Host API domain.
 * @param sessionId - Session identity whose Agent owns the operation.
 * @returns the live Agent or the stable Session-domain failure.
 */
resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult>

/**
 * Read all visible Session rows without resuming an Agent.
 * @param _request - reserved empty list request.
 * @param signal - cancellation for persistence reads and summary generation.
 * @returns visible Session summaries ordered by activity.
 */
@Remote('list') async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue>

/**
 * Stream ranked Session search hits as the index finds them, without resuming an Agent. A
 * non-owner receives only the hits whose Session `allows()` admits; `hasMore` describes the
 * bounded result before that filtering.
 * @param request - search text, archived-Session choice, and follow-up `expanded`, `seen`, and `continuation` options.
 * @param signal - cancellation owned by the Remote stream carrier.
 * @returns authorized `matches` batches followed by one `done` frame.
 */
@Remote({ mode: 'stream' }) async *searchStream(request: SessionSearchStreamRequest, signal: AbortSignal): AsyncIterable<SessionSearchFrame>

/**
 * Create one ordinary Session for a new conversation, reusing the named blank Session while it is reusable.
 * @param request - optional blank Session to reuse, location, and Agent preset.
 * @returns the created or reused Session identity and its preset when configured.
 */
@Remote('create') create(request: SessionCreateRequest): Promise<SessionCreateValue>

/**
 * Select one Session-local model after explicitly resuming the Session; save the default in the background.
 * @param request - Session identity and requested model selection.
 * @returns the normalized selection installed for the Session, without waiting for default persistence.
 */
@Remote('selectModel') selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue>

/**
 * Rename one Session after explicitly resuming it.
 * @param request - Session identity and proposed title.
 * @returns the accepted title and durable event sequence.
 */
@Remote('rename') rename(request: SessionRenameRequest): Promise<SessionRenameValue>

/**
 * Fork one cold-readable exact event prefix into a new Session. An omitted
 * boundary selects the latest completed-turn prefix; an open cut receives
 * synthetic fork closers.
 * @param request - source Session, optional exact inclusive event boundary, and migration preflight choice.
 * @returns the new Session identity.
 */
@Remote('fork') fork(request: SessionForkRequest): Promise<SessionForkValue>

/**
 * Fork one Session into a live child for another Host API domain: observe the
 * source without resuming it, let `plan` choose the cut, child header fields,
 * and setup hooks, store the child, publish its Agent composed from the
 * source's Agent preset, and attach it to the source's Workspace.
 * @param sessionId - source Session.
 * @param plan - inspects the observed source and returns its fork; a refusal is thrown as a `RemoteError`.
 * @returns the new Session identity.
 * @throws {RemoteError} `session/not-found`, whatever `plan` throws, `session/fork-unavailable` when no stored
 *   event satisfies the cut, the `agent-preset/*` refusal of the source's Agent preset, `gateway/internal`, or
 *   `session/workspace-attach-failed` once the child is published.
 */
forkSession(sessionId: SessionId, plan: ForkPlanner): Promise<SessionForkValue>

/**
 * Admit one prompt after explicitly resuming its Session.
 * @param request - Session identity, prompt content, source metadata, and delivery mode.
 * @param signal - caller cancellation before prompt admission begins.
 * @returns acknowledgement that the Agent accepted the prompt.
 */
@Remote('prompt') async prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue>

/**
 * Read one image from the attachment store after gateway authorization.
 * @param request - image reference and gateway permission scope; Session existence is not checked.
 * @returns the durable attachment reference and base64-encoded bytes.
 */
@Remote('attachment') attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue>

/**
 * Mutate one still-pending queue occurrence, resuming a cold Agent first.
 * @param request - Session, queue item, and requested mutation.
 * @returns acknowledgement that the queue mutation was applied.
 */
@Remote('updateQueue') updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue>

/**
 * Wake an idle Agent to consume its already-pending inbox in original order, resuming a cold Agent first.
 * @param request - target Session.
 * @returns acknowledgement that queue resumption was admitted.
 */
@Remote('resumeQueue') resumeQueue(request: SessionResumeQueueRequest): Promise<SessionResumeQueueValue>

/**
 * Cancel one active Agent turn without dropping its pending inbox.
 * @param request - Session whose active Agent turn is cancelled.
 * @returns acknowledgement that cancellation was requested.
 */
@Remote('cancel') cancel(request: SessionCancelRequest): SessionCancelValue

/**
 * Read one cold-safe, message-aligned Session history page.
 * @param request - durable address, optional fixed cut, backward cursor, and page budget.
 * @param signal - cancellation for persistence reads.
 * @returns one chronological page with its inclusive cursor.
 */
@Remote events(request: SessionPageRequest, signal: AbortSignal): Promise<SessionEventsPage>

/**
 * Subscribe to Session events without reading a snapshot.
 * @param request - Session address.
 * @param signal - subscription cancellation.
 * @returns readiness and subsequent events, without a snapshot.
 */
@Remote({ mode: 'stream' }) observeEvent(request: SessionObserveEventRequest, signal: AbortSignal): AsyncIterable<SessionEventFrame>

/**
 * Subscribe to Session projection changes.
 * @param request - target Session.
 * @param signal - subscription cancellation.
 * @returns readiness followed by one projection change frame per driven event.
 */
@Remote({ mode: 'stream' }) observeProjections(request: SessionProjectionsRequest, signal: AbortSignal): AsyncIterable<SessionProjectionFrame>

/**
 * Read passive Session state.
 * @param request - target Session.
 * @param signal - read cancellation.
 * @returns current passive state.
 */
@Remote state(request: SessionStateRequest, signal: AbortSignal): Promise<SessionState>

/**
 * Subscribe to complete Session state replacements.
 * @param request - target Session.
 * @param signal - subscription cancellation.
 * @returns complete passive state replacements.
 */
@Remote({ mode: 'stream' }) observeState(request: SessionStateRequest, signal: AbortSignal): AsyncIterable<SessionState>

/**
 * Wait for Session quiescence or pending input with bounded assistant output.
 * @param request - Session, wait bounds and output window.
 * @param signal - caller cancellation.
 * @returns stopping state and bounded assistant output.
 */
@Remote wait(request: SessionWaitRequest, signal: AbortSignal): Promise<SessionWaitValue>

/**
 * Follow one Session log from its opening or resume cursor.
 * @param request - durable address and last committed sequence already held by the caller.
 * @param signal - cancellation owned by the Remote stream carrier.
 * @returns a complete opening snapshot followed by gap-free durable event
 *   frames and optional cursorless assistant-stream frames.
 */
@Remote({ mode: 'stream' }) follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame>

/**
 * Read exact projections, returning cached hints only when migration is required.
 * @param request - Session whose current values are required.
 * @param signal - cancellation for the Session read.
 * @returns a sequenced baseline, cached hints when migration is deferred, or null when absent.
 */
@Remote('projections') projections(request: SessionProjectionsRequest, signal: AbortSignal): Promise<SessionProjectionsValue>

/**
 * Stream a complete live-control baseline followed by replacement frames.
 * @param signal - cancellation owned by the Remote stream carrier.
 * @returns one complete baseline followed by live replacement frames.
 */
@Remote({ mode: 'stream' }) async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame>
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/session-controller/src/index.ts`](../../packages/api/session-controller/src/index.ts)

<a id="ctxsessiondata--sessiondataservice-abstract-seam"></a>

### `ctx.sessionData` — `SessionDataService` (abstract seam)

Service (`ctx.sessionData`) that creates and opens SessionData. Data binds the service instance that created it for its whole lifetime. Once this instance expires, because its plugin unloads or restarts, it creates and opens nothing more: `create` and a provider's `open` refuse with SESSION_DATA_SERVICE_UNAVAILABLE before any storage access, so a fork of data bound to an expired instance is refused and nothing is stored, as if the Session's persistence had failed. A replacement service never adopts existing data. The service also holds the State Map: registered state definitions and, per data view, one cell per key. A prepended `session/event` listener advances every live registration to the committed event in registration order; a read advances the read keys to the log end. A transition that throws stops its key at the watermark before the failure for that data: the key keeps the accepted prefix as its state, reports the thrown value through its meta, and folds no later event; other keys are unaffected. The service warns once per failed key.

```ts cordis-catalog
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
register<K extends string, S>(registration: SessionStateRegistration<K, S>): SessionStateRegistrationResult<S>

/**
 * Read one registered state of `data` at its log end. A live key advances
 * first; a released key serves its existing cell without advancing.
 * @param data - the Session data, writable or view; cells are keyed by its view.
 * @param key - the registered state key.
 * @returns the state and its meta, or `undefined` when the key is not registered or a released generation has no cell for `data`.
 */
getState(data: ReadonlySessionData, key: string): SessionStateEntry<unknown> | undefined

/**
 * Read every selected registered state of `data` as {@link getState} does.
 * @param data - the Session data, writable or view; cells are keyed by its view.
 * @param keys - optional key selection; omitted reads every registered key, released generations with a cell for `data` included.
 * @returns the states and meta per served key; `asOfSeq` is the log end.
 */
getStates(data: ReadonlySessionData, keys?: SessionStateKeySelection): SessionStateSnapshot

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
getStatesFromCache( _header: SessionHeader, _keys?: SessionStateKeySelection, _options?: { readonly acceptLowerFormatVersion?: boolean }, ): SessionStateSnapshot | undefined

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
```

Types: [SessionHeader](persistence.zh.md) · [SessionHeaderMeta](persistence.zh.md) · [SessionId](core.zh.md)

Source: [`packages/core/session-data/src/data.ts`](../../packages/core/session-data/src/data.ts)

<a id="ctxsessionlogdeepseek--sessionlogdeepseekservice"></a>

### `ctx.sessionLogDeepSeek` — `SessionLogDeepSeekService`

Incremental Session-log contributor with caller-owned upload exclusions.

```ts cordis-catalog
/**
 * Exclude matching requests before reading or preparing their log contribution.
 * Any matching rule suppresses both the field and its acceptance callback. With
 * no matching rules, normal upload eligibility applies. A throwing rule fails
 * this contribution; the request-extension registry omits it and reports the error.
 * @param exclude - synchronous, side-effect-free predicate; `true` skips this upload.
 * @returns effect disposer that removes this registration when called or when the caller unloads.
 */
registerExclusion(exclude: SessionLogUploadExclusion): () => Promise<void>
```

Source: [`packages/session/session-log-deepseek/src/index.ts`](../../packages/session/session-log-deepseek/src/index.ts)

<a id="ctxsessions--sessionstore"></a>

### `ctx.sessions` — `SessionStore`

The session store service (`ctx.sessions`): constructs Sessions from Session data, enters, announces, flushes, and looks up live sessions, and holds the registered message projections. The Session Store plugin provides the implementing service.

```ts cordis-catalog
/**
 * Register one event interpreter for live creation, restore, and fork.
 * Disposing the contribution makes sessions that used it refuse further derivation.
 * @param projection - pure definition owned by the event's plugin.
 * @returns the fiber-owned disposer.
 * @throws when another definition already owns this event type.
 */
registerMessageProjection(projection: SessionMessageProjection): () => Promise<void>

/**
 * Enter a session into the store: install the module-private
 * append publication hooks and add it to the store. Writes remain disabled
 * until {@link announce} completes successfully. Returns the DETACH
 * disposer (hooks + store removal). Does NOT emit `session/created` —
 * the caller yields this disposer inside its effect and THEN calls
 * {@link announce}, so a throwing `session/created` listener rolls the attach
 * back instead of leaking it.
 *
 * Re-checks the id for a duplicate: preparing a session and entering it are
 * separate public steps, and a caller may interleave arbitrary work between
 * them, so a stale prepared session must NOT overwrite a live store entry of
 * the same id — its detach disposer would later delete the REAL session.
 *
 * @param session - an unentered session; independent instances become store-owned.
 * @returns the detach disposer (publication hooks + store removal). When called from
 *   a synchronous `session/created` listener, removal and disposal wait until
 *   that creation dispatch unwinds.
 * @throws if a session with this id is already in the store.
 */
enter(session: Session): () => void

/** Emit `session/created` exactly once for an {@link enter}ed session (with
 * the carrier {@link enter} captured). Separate from {@link enter} so the
 * caller can yield the detach disposer first (rollback safety — see
 * {@link enter}). The Session remains read-only throughout synchronous
 * dispatch; successful completion enables appends. A failed announcement
 * leaves it read-only and cannot be retried.
 * @param session - the entered session to announce to listeners.
 * @throws if the session is not live or its announcement already began,
 *   including a reentrant call from a creation listener. */
announce(session: Session): void

/**
 * Dispatch the awaited `session/flush` durability checkpoint for `session`,
 * with the carrier captured at {@link enter}. THE flush entry point: the
 * store owns the carrier, so callers (the checkpoint policy's per-request
 * barrier, goal-round-driver's idle checkpoint, teardown drains, and consumers
 * that flush themselves before reading storage) must come through here
 * rather than dispatch a raw `ctx.parallel('session/flush', …)` — one owner
 * and one spelling.
 * @param session - the session whose buffered events must reach durable storage.
 * @returns whether at least one durability listener participated, after every
 *   listener has settled successfully.
 * @throws the first registered listener failure after every listener settles.
 */
flush(session: Session): Promise<boolean>

/**
 * Look up a live session.
 * @param id - the session id to look up.
 * @returns the session, or undefined when no live session has that id.
 */
get(id: SessionId): Session | undefined

/**
 * All live sessions, in creation order.
 * @returns a fresh array; mutating it does not affect the store.
 */
list(): Session[]

/**
 * Construct a store-owned, unentered Session from data that no other Session
 * was constructed from, with the store's message interpreters. Does not
 * flush; the caller retains ownership and pairs this with data flush,
 * `enter`, and `announce`.
 * @param data - writable data; the caller still owns it when this throws.
 * @param options.mode - `create` for new data, `restore` for opened stored data.
 * @returns the store-owned session, not yet entered and read-only until announced.
 * @throws if a session with the data's id already exists or surface replay fails.
 */
prepare(data: SessionData, options: SessionConstructionOptions): Session
```

Types: [SessionConstructionOptions](persistence.zh.md) · [SessionId](core.zh.md)

Source: [`packages/core/session/src/store.ts`](../../packages/core/session/src/store.ts)

<a id="ctxsidechat--sidechatcontroller"></a>

### `ctx.sidechat` — `SidechatController`

Register the `sideConversations` projection and `sidechat:policy` prompt section, and record each side conversation on its source upon its first post-fork turn, user message, logged command, compaction, or admitted user prompt so unused side tabs stay out of the source's Session panel until used. A resident source receives the record at once; a cold source is resumed through the Session Controller first, as the next prompt to it would. A source that already lists the side conversation is left alone, and a source that cannot be resumed is logged while the side conversation stays unlisted. Unload stops new `fork`, `deleteUnused`, and `session/event` admissions and drains in-flight forks, deletions, and pending source records before releasing the projection.

```ts cordis-catalog
/**
 * Fork a side conversation from the source's latest stored event, a running turn included, which requires a
 * started turn. Concurrent forks of the same source run in arrival order so numbered initial titles never
 * collide. The child records the source as its `parentSession` with `origin: 'side'`, joins the source's
 * Workspace, and never runs the input its source had queued: the inherited queue is canceled before the
 * child's setup. A subagent or a side conversation cannot be the source.
 * @param request - source Session and optional localized title prefix.
 * @returns the new Session identity.
 */
@Remote('fork') fork(request: SidechatForkRequest): Promise<SidechatForkValue>

/**
 * Permanently delete a side conversation when its post-fork Host log contains no usage event; an archived side
 * conversation, a backend without Session deletion, and a side conversation that is not released in time or that
 * another process holds are left as they are.
 * @param request - side conversation Session identity.
 * @returns whether the side conversation was deleted.
 */
@Remote('deleteUnused') deleteUnused(request: SidechatDeleteUnusedRequest): Promise<SidechatDeleteUnusedValue>
```

Source: [`packages/experimental/client-ui-sidechat/src/index.ts`](../../packages/experimental/client-ui-sidechat/src/index.ts)

<a id="api-session-events"></a>

### `api-session/*` events

<a id="api-sessionactivity--emit"></a>

#### `api-session/activity` — emit

One user-authored durable message advanced Session list activity.

```ts cordis-catalog
/**
 * One user-authored durable message advanced Session list activity.
 * @mode emit
 * @param sessionId - addressed Session identity.
 * @param updatedAt - durable message time used for list ordering.
 */
'api-session/activity'(sessionId: SessionId, updatedAt: number): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionadded--emit"></a>

#### `api-session/added` — emit

A Session became visible, its Agent was created or disposed, or it left the Host registry while storage still holds it, which lists it as a cold row. Consumers upsert the summary and replace its current running and availability state.

```ts cordis-catalog
/**
 * A Session became visible, its Agent was created or disposed, or it left the
 * Host registry while storage still holds it, which lists it as a cold row.
 * Consumers upsert the summary and replace its current running and availability state.
 * @mode emit
 * @param summary - current list row for the Session.
 */
'api-session/added'(summary: SessionSummary): void
```

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionerror--emit"></a>

#### `api-session/error` — emit

One Agent failed outside a durable turn position.

```ts cordis-catalog
/**
 * One Agent failed outside a durable turn position.
 * @mode emit
 * @param sessionId - Agent and Session identity.
 * @param message - user-safe failure chain.
 */
'api-session/error'(sessionId: SessionId, message: string): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionremoved--emit"></a>

#### `api-session/removed` — emit

A Session is gone for clients: its stored history was permanently deleted, or it left the Host registry without a listable stored record. Clients drop the row in every case, including a durable subagent row.

```ts cordis-catalog
/**
 * A Session is gone for clients: its stored history was permanently deleted,
 * or it left the Host registry without a listable stored record. Clients drop
 * the row in every case, including a durable subagent row.
 * @mode emit
 * @param sessionId - removed Session identity.
 */
'api-session/removed'(sessionId: SessionId): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionstatus--emit"></a>

#### `api-session/status` — emit

One Agent changed running state.

```ts cordis-catalog
/**
 * One Agent changed running state.
 * @mode emit
 * @param sessionId - Agent and Session identity.
 * @param running - whether the Agent is running.
 */
'api-session/status'(sessionId: SessionId, running: boolean): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="session-events"></a>

### `session/*` events

<a id="sessionbefore-append--bail"></a>

#### `session/before-append` — bail

Synchronous admission check before an append changes the log or surface. Listeners run in registration order with the next deeply frozen candidate; the first `Error` wins and rejects the append, while an unexpected throw propagates unchanged. Returning `undefined` accepts the candidate. An array append checks every frozen candidate before writing any member, so one rejection rejects the whole group. Detachment requested during dispatch is deferred through publication. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only candidates for sessions entered through that agent's context.

```ts cordis-catalog
/**
 * Synchronous admission check before an append changes the log or surface.
 * Listeners run in registration order with the next deeply frozen candidate;
 * the first `Error` wins and rejects the append, while an unexpected throw
 * propagates unchanged. Returning `undefined` accepts the candidate.
 * An array append checks every frozen candidate before writing any member,
 * so one rejection rejects the whole group. Detachment requested during
 * dispatch is deferred through publication.
 * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners
 * receive only candidates for sessions entered through that agent's context.
 * @param session - the session that would receive the candidate.
 * @param event - the frozen candidate at its prospective sequence number.
 * @returns the first rejection, or undefined to accept.
 * @mode bail
 */
'session/before-append'(this: Scoped<Session>, session: Session, event: SessionEvent): Error | undefined
```

Types: [Scoped](scope.zh.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessioncreated--emit"></a>

#### `session/created` — emit

Read-only creation announcement after store entry. New events reject until every synchronous listener has returned successfully. A synchronous throw vetoes creation and rolls back with a paired disposal; detach requested during dispatch is deferred. A returned-promise rejection is logged but cannot retroactively veto this synchronous boundary. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only sessions entered through that agent's context.

```ts cordis-catalog
/**
 * Read-only creation announcement after store entry.
 * New events reject until every synchronous listener has returned successfully.
 * A synchronous throw vetoes creation and rolls back with a paired disposal;
 * detach requested during dispatch is deferred.
 * A returned-promise rejection is logged but cannot retroactively veto this
 * synchronous boundary.
 * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners
 * receive only sessions entered through that agent's context.
 * @param session - the session just entered and announced.
 * @mode emit
 */
'session/created'(this: Scoped<Session>, session: Session): void
```

Types: [Scoped](scope.zh.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessiondisposed--emit"></a>

#### `session/disposed` — emit

Emitted once when an announced session leaves the store, including publication rollback, but never for an entry whose creation announcement did not begin. Listener failures are logged and contained. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`) reuses the owner scope.

```ts cordis-catalog
/**
 * Emitted once when an announced session leaves the store, including
 * publication rollback, but never for an entry whose creation announcement
 * did not begin. Listener failures are logged and contained.
 * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`) reuses the owner scope.
 * @param session - the session that is no longer live in the store.
 * @mode emit
 */
'session/disposed'(this: Scoped<Session>, session: Session): void
```

Types: [Scoped](scope.zh.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessionevent--emit"></a>

#### `session/event` — emit

Post-commit, fire-and-forget append feed. The listener snapshot resolves before the log push, but callbacks run after it; observer failures are logged and contained without making the committed append fail. Array append commits every member before publishing them in order; `session.seq` and `session.surface` already include the complete batch. `session.currentBatchPublication` identifies the member being delivered. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only events from sessions entered through that agent's context.

```ts cordis-catalog
/**
 * Post-commit, fire-and-forget append feed. The listener snapshot resolves
 * before the log push, but callbacks run after it; observer failures are
 * logged and contained without making the committed append fail.
 * Array append commits every member before publishing them in order;
 * `session.seq` and `session.surface` already include the complete batch.
 * `session.currentBatchPublication` identifies the member being delivered.
 * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners
 * receive only events from sessions entered through that agent's context.
 * @param session - the session whose log grew.
 * @param event - the appended event, exactly as recorded.
 * @mode emit
 */
'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent): void
```

Types: [Scoped](scope.zh.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessionflush--parallel"></a>

#### `session/flush` — parallel

Awaited parallel durability checkpoint: every listener runs and the caller awaits all of them, with no waterfall veto. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`) reuses the session's owner scope.

```ts cordis-catalog
/**
 * Awaited parallel durability checkpoint: every listener runs and the
 * caller awaits all of them, with no waterfall veto. Scope-filtered dispatch
 * (`@deepseek-ai/dsh-scope`) reuses the session's owner scope.
 * @param session - the session whose buffered events must reach durable storage.
 * @mode parallel
 */
'session/flush'(this: Scoped<Session>, session: Session): Promise<void> | void
```

Types: [Scoped](scope.zh.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="timeline-events"></a>

### `timeline/*` events

<a id="timelineinstallation--emit"></a>

#### `timeline/installation` — emit

Collect the Timeline installations that can manage one Agent; the nearest one in the Agent's scope chain owns its planning tools. Each installation answers with its own record. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): an installation in a preset or Agent scope answers only for Agents in that scope.

```ts cordis-catalog
/**
 * Collect the Timeline installations that can manage one Agent; the
 * nearest one in the Agent's scope chain owns its planning tools. Each
 * installation answers with its own record.
 * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): an installation in a preset or Agent scope answers only for Agents in that scope.
 * @param installations - receives each answering installation's record.
 * @mode emit
 */
'timeline/installation'(this: Scoped<Agent>, installations: TimelineInstallation[]): void
```

Types: [Agent](core.zh.md) · [Scoped](scope.zh.md)

Source: [`packages/experimental/timeline/src/delegation.ts`](../../packages/experimental/timeline/src/delegation.ts)

<a id="timelinepriority--emit"></a>

#### `timeline/priority` — emit

A saved user edit entered or left P0. Model task patches do not emit it.

```ts cordis-catalog
/**
 * A saved user edit entered or left P0. Model task patches do not emit it.
 * @mode emit
 * @param session - the session that owns the task.
 */
'timeline/priority'(session: Session): void
```

Source: [`packages/experimental/timeline/src/storage.ts`](../../packages/experimental/timeline/src/storage.ts)
<!-- END GENERATED cordis-surface -->
