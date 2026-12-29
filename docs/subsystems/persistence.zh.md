# 会话持久化

[English](persistence.md) | 中文

事件日志的**持久性 seam**。[session.md](session.zh.md) 描述了内存中的 `Session`：仅追加的 `SessionEvent` 日志即为真源。本页描述如何使该日志持久化：抽象的 `SessionPersistence` 服务、它的提供方模型与随产品交付的 JSONL 后端、flush 检查点、崩溃恢复，以及随日志一同存储的元数据头。日志承载的事件词汇在生成的[持久化日志事件目录](../persistence-catalog.zh.md)中逐项列举。

该 seam 是一个[能力 seam](../glossary.zh.md#capability-seam)：一个抽象服务（[dsh-session-persistence](../../packages/session/session-persistence)，`ctx.sessionPersistence`）在现有 `SessionEvent` 上暴露 `create`/`open`/`stat`/`list`——**没有平行的持久化事件类型**——其中 `create` 与 `open` 返回逐会话的 `SessionHandle`（`read`/`append`/`flush`/`close`），它承载全部日志访问与单写者所有权。仓库随产品交付 [dsh-session-persistence-jsonl](../../packages/session/session-persistence-jsonl) 作为其 provider；仓库外 provider 可以实现同一服务约定。见 [session-persistence reference](../../packages/session/session-persistence/README.zh.md)。

## `SessionHandle`——通向已存储会话的一条打开通道

每一次日志读写都经由句柄流动，绝不经由按 id 寻址的服务方法：句柄是跨进程写租约把守的唯一入口。读取会返回调用方独占的外层 slice，以及由生产者建立的 event value 别名状态。一种句柄类型同时服务两种访问——在 `read` 句柄上执行修改是运行时的 `SessionReadOnlyError`，而非类型层面的拆分——而进程内单写者所有权使得在已有活跃持有者时第二次 `open(id, 'write')` 以 `SessionAlreadyOwnedError` 拒绝。

```ts type-equiv
/** One persistence event slice returned by {@link SessionHandle.read}. */
interface SessionHandleReadResult {
  /**
   * Whether event values are exclusively owned or shared only after deep
   * freezing. Slicing preserves the producer's state even when no events remain.
   */
  readonly eventState: SessionSeedEventState
  /** Event values in a caller-owned outer array. */
  readonly events: readonly SessionEvent[]
}
```

```ts type-equiv
/**
 * One open channel onto a stored session. A handle is single-owner state, not
 * a shared service: `read` never backtracks below what this handle already
 * observed, a `write` handle reads its own successful appends, and `close()`
 * is the one teardown (idempotent, uncancellable; `Symbol.asyncDispose`
 * delegates to it). Every operation on a closed handle rejects with
 * `SessionHandleClosedError`.
 *
 * Freshness across handles: once an `append` or `flush` resolves on a write
 * handle, every read STARTED afterwards on the same backend instance — on any
 * handle, or through `stat`/`list` — observes at least that prefix.
 * Reads concurrent with a mutation carry no ordering promise beyond the valid
 * contiguous prefix.
 */
interface SessionHandle extends AsyncDisposable {
  /** The stored session this handle addresses. */
  readonly id: SessionId
  /** The immutable stored header, fixed at `create`/`open`. */
  readonly header: SessionHeader
  /**
   * Exact fork-inherited prefix length stored with the log; `0` when
   * `header.isSeeded` is false. Storage metadata paired with the header for
   * every body read, never part of the replayable event log.
   */
  readonly inheritedEventCount: SessionLogOffset
  /** Whether this handle may mutate the log. */
  readonly access: SessionAccess

  /**
   * Read a slice of the valid contiguous logical log. The slice is a legal log
   * prefix segment: a torn physical tail is never returned, and repeated reads
   * on this handle never observe an older state than a prior read.
   * @param offset - first logical event seq to include; defaults to `0`.
   * @param length - maximum number of events to return; defaults to the rest
   *   of the log. An offset at or past the end returns an empty list.
   * @param options - optional cancellation.
   * @returns the caller-owned outer slice plus the ownership state of its event values.
   */
  read(offset?: number, length?: number, options?: SessionHandleReadOptions): Promise<SessionHandleReadResult>

  /**
   * Append a contiguous batch continuing the current logical end. The first
   * event's `seq` MUST equal the stored next-seq; committed events are never
   * rewritten. Persistence is best-effort: on resolution the batch is
   * accepted, ordered, and visible to reads on this backend instance, but
   * only a resolved {@link flush} promises it survives a crash — a backend
   * may buffer or batch physical writes behind append. Rejects with
   * `SessionReadOnlyError` on a read handle and `SessionOwnershipLostError`
   * when write ownership is gone.
   * @param events - the contiguous batch, in seq order.
   * @param options - optional cancellation observed before the write starts.
   */
  append(events: readonly SessionEvent[], options?: SessionHandleAppendOptions): Promise<void>

  /**
   * The durability barrier — the one operation that promises storage: on
   * resolution every acknowledged append is durable and the session is
   * materialized for other processes; an empty created session becomes
   * durably listable here. Callers that must survive a crash flush; a backend
   * whose `append` already persists on resolution treats this as
   * materialize-if-needed. Rejects with `SessionReadOnlyError` on a read
   * handle.
   * @param options - optional cancellation observed before the barrier starts.
   */
  flush(options?: SessionHandleFlushOptions): Promise<void>

  /**
   * Release the handle: a read handle frees local resources; a write handle
   * completes pending durability and releases write ownership. Idempotent,
   * asynchronous, and deliberately not cancellable.
   */
  close(): Promise<void>
}
```

已创建的会话自 `create` 完成之刻起即可在本进程内被观察到，而后端可以把物理实体化（纯粹的优化）推迟到第一次 `append` 或 `flush`；其他进程只能看到已实体化的会话，一个在崩溃前从未实体化的会话等于从未存在。

## flush 检查点

`session/event` 是一个*同步*通知；挂载的后端按会话 id 把它路由进活跃写句柄的有界 write-behind 窗口，而不阻塞生产方（后端一次性安装这些监听器，因为持久化已保证每个 id 只有一个活跃写句柄）。第一个待处理事件会开启固定的内部批处理窗口，后续事件会加入但不会重置其截止时间。窗口到期后会通过该会话的写句柄启动一次持久化 `append`；该次写入期间接纳的事件会获得自己的截止时间，并形成后续批次。`session/flush` 会取消等待并排空至完全停稳，因此循环仍将其用作在领取下一个普通轮次之前的顺序与错误观察检查点。后台写入被拒绝时会按序保留对应事件、暂停自动路径，并通过 logger 报告；下一次显式 flush 会重试，并向其调用方响亮地拒绝。`session/disposed` 会执行同样的最终排空并关闭句柄，而 `close()` 本身会经由仍然打开的存储排空已路由的缓冲，因此后端 teardown 的关闭清扫不丢任何数据。该窗口只限制有意的批处理等待，不限制事件循环调度或后端完成持久化的延迟。

## 崩溃恢复保留被中断的轮次

一个在轮次中途崩溃的日志以打开的 `turn/start` 而无 `turn/end` 结束。持久化**不会**截断或修复它：在长周期任务中，单个轮次可能非常庞大（许多步骤、大量工具输出），而这些事件在崩溃前已被持久追加。它返回物理上有效的连续日志；只有撕裂物理尾部——属于一次从未完成的 append——中不完整的碎片会被丢弃：从中恢复的完整记录（JSONL 后端会部分解码撕裂的 Zstandard 帧）由写路径在句柄的第一次新 append 之前持久重写。修复是读方的职责：resume（agent-loop）通过其写句柄读取已存储的日志，计算 `interruptedTurnClosers`——缺失的工具错误、任何未闭合的 `step/end`，以及一个合成的 `turn/end { reason: { kind: 'interrupted' } }`——并在发布 Session 之前把它们作为普通批次通过同一句柄追加。`interrupted` 是唯一一个不由循环发出的 `TurnEndReason`（见 [session.md](session.zh.md#why-a-turn-ended-turnendreasonmap)）。

因此修复只在写所有权之下写入：活跃会话的写句柄由其生命周期所有者持有，故并发的 `open(id, 'write')` 会以 `SessionAlreadyOwnedError` 拒绝，而不是让修复与活跃轮次竞速。只读观察方（session-query）仅在内存中用同样的闭合事件配平被中断的冷日志，不回写任何内容。

只读观察即 `open(id, 'read')`：句柄提供经过验证的连续前缀切片，绝不返回撕裂尾部，且同一句柄上的重复读取绝不会观察到比先前读取更旧的状态。持久化侧不存在已准备 Session 缓存：session-query 拥有自己的冷读缓存，按 `stat().revision` 变更令牌为每个 id 缓存一个已配平的冷 Session，仅在令牌变化时重新读取。该生命周期由[基于句柄的持久化 Agent Note](../../.agents/notes/implemented/architecture/2026-08-27-handle-based-session-persistence.zh.md)定义；已归档的 [Session 准备阶段记录](../../.agents/notes/archived/architecture/2026-08-05-session-preparation.md)记载了发布边界 `SessionPreparation` 最初的决策。

## `SessionLocation`——每一 Session 的产物元数据

`SessionLocation` 用于诊断与导出的观察元数据；日志访问仍走会话句柄的 `read`。已物化的持久化快照携带选中产物路径，`SessionFormatUnsupportedError` 也能指出本构建拒绝解读的原始日志。JSONL 提供其项目/会话目录内 transcript（文本记录）的绝对路径；没有逐会话工件的后端则不提供。

```ts type-equiv
/**
 * A backend-resolved, per-Session local artifact path used by observational
 * snapshots and refusal diagnostics. It names a backend target for the Session
 * and does not authorize reads; log access still goes through a session
 * handle's `read`. It is not persisted Session content.
 */
interface SessionLocation {
  /** Backend-specific artifact kind, for example `jsonl`. */
  readonly kind: string
  /** Absolute path to this session's backend-owned artifact. */
  readonly path: string
}
```

<a id="sessionheader--metadata-beside-the-log"></a>

## `SessionHeader`：日志旁的元数据

每个会话的元数据与事件日志**分开**存储：header 携带格式版本、cwd 与 `isSeeded` 谱系 bit，含正文的存储值则在其旁边单独携带精确 inherited cut。二者都不进入 `SessionEventMap`，也不会到达 `deriveMessages()`。logical header 通过 `session.header` 附加，Session 则以 `inheritedEventCount` 暴露其 cut。

源码：[`packages/core/session/src/types.ts`](../../packages/core/session/src/types.ts)

```ts type-equiv
/**
 * Immutable validated storage metadata, kept outside the conversation event log.
 */
interface SessionHeader {
  /**
   * Current logical format version, stamped from {@link SESSION_FORMAT_VERSION}.
   * Historical physical headers are translated before entering this interface.
   */
  readonly version: typeof SESSION_FORMAT_VERSION
  /** The session's id (mirrors the {@link Session}'s id). */
  readonly id: SessionId
  /** Non-negative safe-integer Unix epoch milliseconds when the session was created. */
  readonly createdAt: number
  /**
   * Canonical absolute working directory the session was created in (if any). Producers resolve the
   * requested directory through the execution-world filesystem before recording it, so the later
   * canonical directory records of the working-directory service compare with it lexically.
   */
  readonly cwd?: string
  /**
   * Direct creator of a subagent Session, or the source of a side conversation or of a rewind child. Ordinary
   * forks omit this field; historical ordinary forks may retain their source id here. Presence alone
   * does not classify a Session as a subagent; use `origin` for that distinction.
   */
  readonly parentSession?: SessionId
  /**
   * Whether this Session contains a fork-inherited event prefix. The exact prefix
   * length is Session state rather than ordinary header metadata.
   */
  readonly isSeeded: boolean
  /**
   * Coarse product classification: `subagent` for a subagent child, `side` for
   * a side conversation forked from another Session, `rewind` for a child that
   * takes its source's place after a retracted message. Absence means an
   * ordinary Session. A `rewind` child is listed and used like an ordinary
   * Session; it names its archived source as `parentSession`, so a reader
   * follows the lineage back through archived sources. This is presentation
   * metadata, not proof that the Session is continuable.
   */
  readonly origin?: SessionOrigin
  /**
   * Delegation depth: absent (zero) for a top-level session, parent depth + 1
   * for a subagent child. Persisted so a recursion budget survives restart and
   * resume — a runtime-only depth would reset a resumed child to top-level.
   */
  readonly delegationDepth?: number
  /**
   * Id of the agent preset this session's agent was composed from, when the
   * deployment composes per session. Durable because the preset decides the
   * session's tools and prompt: a resume that restored a different composition
   * would replay history the model can no longer act on.
   */
  readonly agentPreset?: string
}
```

## 格式拒绝：本构建无法可靠读取的日志

后端用 `SessionFormatUnsupportedError` 拒绝无法可靠解读的日志，它与 `SessionPersistenceCorruptionError` 区分，因为数据没有损坏。`stat` 与 `list` 会对最高规范 generation 分类，并在不读取或改变正文的前提下转换受支持的历史 header。历史 `open` 会共享每个 Session 唯一的一次 migration preparation，再返回当前逻辑值，并保持每个源路径、字节与 inode 不变。JSONL provider 直接从该内存结果返回读句柄而不发布；写 open 则在持有单写者 claim 与文件 lease 时复用 preparation、排他发布最终 current generation，随后才返回可写句柄。即使仍有较旧的可读 generation，最高的未来 generation 仍会导致拒绝。当前格式恢复会保留已安装扩展和带 `ignorable: true` 的未知事件；历史 v0/v1/v2 迁移则会拒绝未知类型，即使它带有 ignorable 标记。后端为每个会话保留独立文件时，消息附上选定的原始日志路径。仓库外后端必须在自己的物理格式入口提供等价的仅当前句柄值与方向感知拒绝。[已发布格式迁移决策](../../.agents/notes/implemented/architecture/2026-08-31-released-session-format-migrations.zh.md)负责迁移链与不可变发布规则。

## Session 头部与元数据

Session 数据承载头部、继承切点、事件日志与可写句柄。`SessionHeaderMeta` 列出调用方提供的存储字段；`SessionDataService.create(id, meta?, options?)` 通过 `buildSessionHeader(id, meta?)` 在内部构建头部，后者仍公开给需要为持久化写入或导入提供完整显式头部的调用方。头部创建、存储句柄、fork 父来源与中断轮次修复属于 `SessionDataService`；构造 `Session` 只消费得到的数据。

```ts type-equiv
/**
 * Caller-supplied storage fields that `SessionDataService.create(id, meta)` and
 * `buildSessionHeader` fold into a new {@link SessionHeader}.
 * `isSeeded` marks fork lineage; supplying replay history alone does not make it inherited.
 */
interface SessionHeaderMeta {
  readonly cwd?: string
  /** Direct creator of a subagent Session or source of a side conversation or rewind child; see {@link SessionHeader.parentSession}. */
  readonly parentSession?: SessionId
  readonly createdAt?: number
  readonly isSeeded?: boolean
  readonly origin?: SessionOrigin
  readonly delegationDepth?: number
  readonly agentPreset?: string
}
```

直接回放时，等待 `ctx.sessionData.create(sessionId, meta, { seed, signal })` 返回。执行 fork 时，等待 `parent.session.readonlyView().fork(childId, { at, meta, signal })` 返回。将取得的数据交给 `ctx.agents.createFromData(data, { signal })`。fork 提供 `seed`、`parentSource: { sessionId, endSeq }`、`inheritedEventCount` 和 `meta.isSeeded: true`。`parentSource` 指定父会话和继承前缀的结束位置，不包含该位置的事件。`sessionData` provider 校验完整的子日志，并向 `SessionPersistence.create()` 传入 `{ sessionId, endSeq, continuation }` 形式的 `parentSource`，其中 `continuation` 是子会话从 `endSeq` 起的事件。后端等待打开的父写者存储其已接受的事件，以引用或复制的方式从父会话的已存储日志取得前 `endSeq` 个事件，并在存储该前缀和 continuation 后才返回写句柄。只有经 agent-loop 发布的 Session 才遵循实时持久化路径。将持久化 Session 恢复为实时 Agent 使用 `ctx.agents.resume({ resumeSessionId })`。

## 构造模式与准备所有权

可写与只读 Session 数据在构造 Session 前携带已校验的头部、seed 与别名状态；`SessionSeedEventState` 描述持久化读取返回的值。`SessionConstructionOptions` 携带共享的显式 `{ mode: 'create' | 'restore' }` 选择：`create` 标记新建或 fork 数据，`restore` 接纳从存储打开的数据并应用恢复标记规则。`SessionPreparation` 随后持有该精确的未发布 Session，直至发布或回滚；dispose 是同步且幂等的。agent-loop 的 resume 通过该会话的写句柄读取这份结果，并在准备之前追加独占的 `interruptedTurnClosers`。

```ts type-equiv
/**
 * Shared construction semantics for a Session built from writable Session data.
 * `create` marks a fresh log, including fork lineage; `restore` adopts an opened
 * stored log and applies its resume marker rules.
 */
interface SessionConstructionOptions {
  /** Whether the data was newly created (`create`) or restored from storage (`restore`). */
  readonly mode: 'create' | 'restore'
}
```

```ts type-equiv
/**
 * Aliasing state of an adoptable Session seed. `shared-frozen` permits deeply
 * frozen aliases plus independently owned unfrozen values in the same seed.
 */
type SessionSeedEventState = 'detached' | 'shared-frozen'
```

```ts type-equiv
/** Options for a preparation whose provider retains unpublished state. */
interface SessionPreparationOptions {
  /** Release provider-owned state when the Session was not published. */
  readonly release?: () => void
}
```

```ts public-api
/**
 * One exact unpublished Session and the provider state that keeps it usable.
 * Disposal is synchronous and idempotent. Providers decide whether release
 * returns the Session to a cache or discards it; publication may consume that
 * state before disposal, making the callback a no-op.
 */
declare class SessionPreparation implements Disposable {
  /** The exact Session to use for setup and publication. */
  readonly session: Session;
  /**
   * Wrap an unpublished Session in one preparation lifetime.
   * @param session - exact unpublished Session.
   * @param options - optional provider release behavior.
   * @returns a preparation disposed after publication or rollback.
   */
  static create(session: Session, options?: SessionPreparationOptions): SessionPreparation;
  /** Release provider state once when this preparation leaves its caller. */
  [Symbol.dispose](): void;
}
```

## 轻量源修订号

派生读取模型的消费方会在加载完整事件日志之前比较一个低开销的不透明修订号。该修订号是来自 `stat`/`list` 的变更令牌：在 `persistenceId` 标识的存储的不同实例与进程重启之间可比较；没有 `persistenceId` 时只在同一后端实例内可比较。修订号相等可视为日志未变；不相等则不作任何承诺，且写所有权的变动绝不会改变修订号。替换存储的文件（例如恢复备份）可能让不同的日志重新得到先前的修订号。session-query 以它为键管理冷读缓存；该令牌在 open、read 或 resume 中不起任何作用。

```ts type-equiv
/**
 * Backend-owned token that identifies both one storage source and one revision
 * of a persisted session log. Revisions compare across service instances of the
 * store one {@link SessionPersistenceId} names, and only within one service
 * instance for a backend without that identity.
 */
type SessionPersistenceRevision = Branded<'SessionPersistenceRevision'>
```

```ts type-equiv
/**
 * Lightweight stored-session observation returned by {@link SessionPersistence.stat}
 * and {@link SessionPersistence.list} without reading the full event log.
 */
interface SessionPersistenceSnapshot {
  /** Detached metadata for one stored session. */
  readonly header: SessionHeader
  /** Header-only format classification; absent without versioned artifact metadata. */
  readonly formatStatus?: 'current' | 'migration-required'
  /** Opaque change token; see {@link SessionPersistence.stat}. */
  readonly revision: SessionPersistenceRevision
  /** Logical event count, when the backend can provide it cheaply from metadata; otherwise absent. */
  readonly eventCount?: number
  /** Physical artifact byte size, when the backend can provide it cheaply (JSONL); otherwise absent. */
  readonly sizeBytes?: number
  /**
   * Backend-resolved location of the selected materialized per-Session
   * artifact, for diagnostics and export. Absent when the backend has no
   * materialized per-Session file, including an unmaterialized pending Session.
   */
  readonly location?: SessionLocation
}
```

可选的 `eventCount`/`sizeBytes` 字段仍是供明确需要它们的 consumer 使用的低成本 backend observation。Session 列表不借助这两个字段打开冷日志，只读取 header 与经过 identity 校验的 projection cache hint，因此 cache 或 Session format 升级不会把启动变成 body scan。

<a id="session-deletion"></a>

## 会话删除

删除是可选的后端能力，由 `capabilities().delete` 报告。`reserveDeletion(id)` 不等待地获取并持有该会话的跨进程写锁，返回 `SessionDeletionReservation`。本进程或其他进程有写入者持有该会话时，它以 `SessionAlreadyOwnedError` 拒绝；后端不能删除时，以错误码为 `SESSION_DELETE_UNSUPPORTED` 的 `HarnessError` 拒绝。会话不存在时仍返回预留，它只持有发起进程内的写认领。
- 持有预留期间，已存储会话在任何进程中的 `create` 与写模式打开都会被拒绝；尚无存储历史的会话只在持有预留的进程内被拒绝。`open(id, 'read')`、`stat` 与 `list` 照常工作，所以所有者在删除前仍能读取日志。`reservation.delete()` 删除已存储历史；之后 `stat` 返回 `undefined`，`list` 不再包含该会话，`open` 抛出 `SessionPersistenceNotFoundError`。`reservation.release()` 与释放（dispose）都会结束预留而不删除。预留只在持有它的进程存活期间有效。

删除一个会话绝不改变其他已存储会话：以复制的 `parentSource` 前缀从它创建的 fork 保留各自的历史。JSONL 后端先把会话目录重命名为残留再删除；SQLite 后端因为 fork 共享已存储的 Segment 而报告 `delete: false`。

## 后端

随产品交付的多个 provider 实现抽象 `SessionPersistence` 约定（`create`/`open`/`stat`/`list`，逐会话 `SessionHandle` 承载 `read`/`append`/`flush`/`close`，全程可选支持取消），并通过共享的持久化契约套件：

- **[dsh-session-persistence-jsonl](../../packages/session/session-persistence-jsonl)**——逐会话仅追加的逻辑 JSONL 日志，默认存储为带 checksum 的连续 Zstandard frame，也可配置为原始行；具备崩溃安全的原子实体化、逐批 `fsync` 的 append，以及在第一次新 append 之前截断撕裂尾部。`stat`/`list` 携带 `sizeBytes` 与尽力而为的、由 `fs.stat` 派生的修订号。
- **[dsh-session-persistence-sqlite](../../packages/session/session-persistence-sqlite)**——带索引元数据及前驱关联 Segment 的逻辑 JSON 事件存储，每个事件一行，序号、类型和时间各占一列，较大的载荷默认以 Zstandard 压缩，另有派生表供 SQL 查询模型调用、工具调用和上下文压缩。此可选提供者在首次打开时导入现有 JSONL，并协调并发读者及每个 Session 的唯一写者；`stat`/`list` 不导入历史。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdeepseekchatimport--deepseekchatimportservice"></a>

### `ctx.deepseekChatImport` — `DeepseekChatImportService`

Serves the owner-only upload and account import routes and the limits the browser reads first.

```ts cordis-catalog
/**
 * Report what the browser reads before it offers an import. Only the owner
 * may import, so every other principal is refused.
 * @param signal - Client cancellation or Remote withdrawal.
 * @returns the largest accepted archive size, the most Sessions one import writes, and whether the Host can import
 * from the DeepSeek account.
 * @throws {RemoteError} `deepseekChatImport/owner-only` for a caller that is not the owner.
 */
@Remote limits(signal: AbortSignal): DeepseekChatImportLimits
```

Source: [`packages/account/deepseek-chat-import/src/index.ts`](../../packages/account/deepseek-chat-import/src/index.ts)

<a id="ctxsessionpersistence--sessionpersistence-abstract-seam"></a>

### `ctx.sessionPersistence` — `SessionPersistence` (abstract seam)

Durable append-only session storage addressed through per-session handles.

Storage semantics shared by every backend: events are contiguous from seq 0 and never rewritten; a torn physical tail is never returned to a reader and is truncated by the write path before its first append; reads validate current-format records only and refuse unknown vocabulary fail-closed. `append` persists best-effort; `flush` — per handle or service-wide — is the durability barrier.

Visibility: a created session is observable through `stat`/`list`/`open` in this process from the moment `create` resolves, even while a backend defers physical materialization (a pure optimization); other processes see the session only once it materializes, and a session that never materialized before a crash never existed. `SessionHandle.flush` forces materialization.

Freshness: once an `append` or `flush` resolves, reads started afterwards on this backend instance observe at least that prefix.

```ts cordis-catalog
/**
 * Immediately emit any coalesced `session-persistence/flush` notifications
 * with per-listener containment and clear the pending window timer. A derived
 * index calls it before it trusts its view of the store.
 */
drainFlushed(): void

/**
 * Create a new stored session and take its write ownership.
 * With `parentSource`, store the complete fork history before resolving:
 * the parent's first `endSeq` stored events, shared or copied, then the
 * continuation. A failed creation releases acquired write ownership; a
 * failure before commit stores no child, while already committed history
 * remains stored.
 * @param header - the immutable header (id, version, cwd, lineage) to store.
 * @param options - cancellation, inherited-prefix count, and optional fork source.
 * @returns a `write` handle owned by the caller; close it to release ownership.
 * @throws {SessionAlreadyExistsError} when the id already exists.
 * @throws {SessionPersistenceNotFoundError} when the fork parent does not exist.
 * @throws {HarnessError} with `SESSION_FORK_PREFIX_NOT_PERSISTED` when the parent stores fewer than `endSeq` events.
 * @throws {HarnessError} with `SESSION_FORK_INHERITED_COUNT_MISMATCH`, before the parent is read, when a seeded
 *   header's inherited count differs from `endSeq`.
 */
abstract create(header: SessionHeader, options?: SessionPersistenceCreateOptions): Promise<SessionHandle>

/**
 * Open an existing stored session.
 *
 * Returned `read` handles retain no write ownership and work while another
 * handle (or process) holds write ownership. A first legacy read open may
 * acquire ownership temporarily to import history into the selected backend.
 * `write` atomically claims single-writer ownership;
 * an existing active owner rejects.
 * @param id - the stored session to open.
 * @param access - `read` or `write`.
 * @param options - optional cancellation.
 * @returns the open handle.
 * @throws {SessionPersistenceNotFoundError} when the session does not exist.
 * @throws {SessionAlreadyOwnedError} for `write` when ownership is taken.
 */
abstract open(id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions): Promise<SessionHandle>

/**
 * Flush every active write handle owned by this service instance in one
 * durability barrier: each handle's routed live events drain durably and
 * its session materializes, exactly as that handle's own
 * `SessionHandle.flush` would. Read handles buffer nothing and are
 * untouched. A handle closed concurrently counts as flushed — close itself
 * drains durably.
 * @returns resolution once every write handle active at the call has flushed.
 * @throws {AggregateError} naming each session whose flush failed; the
 *   remaining handles still flush.
 */
abstract flush(): Promise<void>

/**
 * Observe one stored session without reading its event log or taking
 * ownership.
 *
 * The snapshot's `revision` is an opaque change token for one session id:
 * equal revisions may be treated as an unchanged log; unequal revisions
 * promise nothing. Revisions compare across service instances and process
 * restarts of the store that {@link SessionPersistence.persistenceId} names;
 * a backend without a `persistenceId` compares them only within one service
 * instance. Replacing the store's files, such as restoring a backup, can
 * repeat an earlier revision for a different log. Write-ownership churn does
 * not change a revision. It exists for derived read-model caches keyed off
 * `stat`/`list`; it plays no part in open, read, or resume.
 * @param id - the stored session to observe.
 * @param options - optional cancellation.
 * @returns the snapshot, or `undefined` when the session does not exist.
 */
abstract stat(id: SessionId, options?: SessionPersistenceStatOptions): Promise<SessionPersistenceSnapshot | undefined>

/**
 * List every stored session visible to this process, in no promised order.
 * @param options - optional cancellation.
 * @returns one snapshot per stored session.
 */
abstract list(options?: SessionPersistenceListOptions): Promise<readonly SessionPersistenceSnapshot[]>

/**
 * Report the optional operations this backend supports.
 * @returns the backend's fixed capability set.
 */
abstract capabilities(): SessionPersistenceCapabilities

/**
 * Take and keep the session's cross-process write lock for deletion,
 * without waiting. A session that does not exist still yields a
 * reservation, which holds only this process's write claim.
 * @param id - the session to reserve.
 * @param options - optional cancellation.
 * @returns the held reservation; the caller must delete or release it.
 * @throws {SessionAlreadyOwnedError} when this process has an active writer
 *   for the session or another process holds its write lock.
 * @throws {HarnessError} with `SESSION_DELETE_UNSUPPORTED` when
 *   {@link capabilities} reports `delete: false`.
 */
abstract reserveDeletion( id: SessionId, options?: SessionPersistenceReserveDeletionOptions, ): Promise<SessionDeletionReservation>
```

Types: [SessionId](core.zh.md)

Source: [`packages/session/session-persistence/src/index.ts`](../../packages/session/session-persistence/src/index.ts)

<a id="deepseek-chat-import-events"></a>

### `deepseek-chat-import/*` events

<a id="deepseek-chat-importfirst-session--emit"></a>

#### `deepseek-chat-import/first-session` — emit

The first imported Session joined its Workspace. Fires once per import even if later work stops.

```ts cordis-catalog
/**
 * The first imported Session joined its Workspace. Fires once per import even if later work stops.
 * @mode emit
 */
'deepseek-chat-import/first-session'(): void
```

Source: [`packages/account/deepseek-chat-import/src/index.ts`](../../packages/account/deepseek-chat-import/src/index.ts)

<a id="session-persistence-events"></a>

### `session-persistence/*` events

<a id="session-persistenceflush--emit"></a>

#### `session-persistence/flush` — emit

Coalesced notification that one or more Sessions' durable representations changed in the mounted persistence backend (materialization, batch append, format or store migration, cold-archive restoration, or deletion). Emissions are batched over a coalescing window (at most 5 Hz) and drained immediately on `drainFlushed()` or service teardown. Derived indexes reconcile the reported Sessions by point `stat` without full-store listings.

```ts cordis-catalog
/**
 * Coalesced notification that one or more Sessions' durable representations changed
 * in the mounted persistence backend (materialization, batch append, format or store
 * migration, cold-archive restoration, or deletion). Emissions are batched over a
 * coalescing window (at most 5 Hz) and drained immediately on `drainFlushed()`
 * or service teardown. Derived indexes reconcile the reported Sessions by
 * point `stat` without full-store listings.
 * @param sessionIds - deduplicated stored Session identities flushed in the window.
 * @mode emit
 */
'session-persistence/flush'(sessionIds: readonly SessionId[]): void
```

Types: [SessionId](core.zh.md)

Source: [`packages/session/session-persistence/src/index.ts`](../../packages/session/session-persistence/src/index.ts)
<!-- END GENERATED cordis-surface -->
