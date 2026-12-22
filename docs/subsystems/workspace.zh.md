# 工作区

[English](workspace.md) | 中文

工作区（workspace）是用户工作目录的持久记录：一个建立在规范路径之上的稳定 id、一个显示标题，以及归属于它的会话的有序账本。该子系统是单个包（package）（[dsh-workspace](../../packages/workspace/workspace)，`ctx.workspaceRegistry`）——一项宿主侧可选能力，不属于 agent loop（智能体循环）主干，并且自身不增加模型可见内容（没有工具、没有提示词文本、没有会话事件）；可选的[列表工具](../../packages/session-query/tool-session-list)会把 Workspace ID、标题与路径提供给获准使用它们的模型。它通过[存储领域数据形式](storage.zh.md)存储自己的记录，并对照 [`SessionHeader.cwd`](persistence.zh.md#sessionheader--metadata-beside-the-log) 校验会话成员资格，因此 `storageDomain` 与 `sessionPersistence` 是必需的启动依赖：持久化这一依赖不可用时，插件保持 pending，而不是把这种不可用误当作空历史。设计记录：[领域 KV 存储 Agent Note（agent 决策记录）](../../.agents/notes/implemented/architecture/2026-07-24-domain-kv-storage-and-workspace.zh.md)；引导与 GUI 顺序：[Workspace UI 产品流程 Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md)。

源码：[`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## 标识

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` 是[品牌化 id](core.zh.md#branded-ids)。路径标识与之分离：`realpathNormalize`（`fs.realpath`；尾部斜杠、`..` 与符号链接全部解析）是唯一的一套唯一性规范——工作区路径以规范化形式存储，唯一性即规范路径的字符串相等（指向已被拥有目录的符号链接会与之冲突），attach 时的会话 cwd 检查也走同一套规范。

## 工作区实体

消费方只看到 `Workspace` 接口；实现保持包内私有。

```ts type-equiv
/**
 * One workspace: a stable id over an existing directory, a display title, and
 * an ordered candidate account of sessions. Membership validates header cwd
 * against the workspace path, but preserves an existing account when its
 * fully qualified cwd is missing. Consumers only see this interface; the
 * implementation stays private.
 */
interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Never rewritten
   * afterwards, even when the directory disappears (see {@link status}).
   */
  readonly path: string

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously: missing headers, invalid cwd values,
   * and canonical cwd mismatches are never returned. A fully qualified cwd
   * whose realpath or directory stat fails with ENOENT preserves an existing
   * candidate, including a dangling symlink; other filesystem failures do not.
   * A subsequent mutation prunes filtered candidates, not missing-directory
   * candidates. This does not admit new sessions or recreate directories.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * List the stored headers of the current members.
   * @returns a new array with one header per entry of {@link sessionIds}, in the same order.
   */
  getSessionHeaders(): readonly SessionHeader[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. A new id's
   * live or persisted
   * header cwd must resolve to an existing directory equal to {@link path};
   * unknown ids, missing or invalid cwd values, and mismatches reject without
   * writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}
```

所有权的真源是记录中有序的 `sessionIds`，绝不从会话 cwd 派生。成员资格将记录的 header cwd 与工作区路径校验；已有候选的完全限定 cwd 在路径解析或目录 stat 时返回 `ENOENT`，仍保留其归属。这会保留目录缺失或符号链接失效时的记账关系，但不会接纳新会话。失败的写入会拒绝（`insertSessionBefore` 的账本错误以 `WorkspaceMoveInvalidError` 拒绝，存储失败以普通错误拒绝）；每次被接受的变更都盖上 `updatedAt` 时间戳，并持久修剪不再通过成员资格检查的候选项。

## 注册表：`ctx.workspaceRegistry`

`WorkspaceRegistry`（[签名](#ctxworkspaceregistry--workspaceregistry)）拥有注册与解析。`create(path, title?)` 要求完全限定路径并将其规范化，拒绝不存在的路径（原样传出原始 `ENOENT`）或非目录；当规范路径已被拥有时原样返回既有实体；否则创建一条标题为 `title ?? defaultWorkspaceTitle(path)` 的记录并前插到持久的注册表顺序中（不同规范路径可以共享同一显示标题，没有最终路径段时使用根路径拼写）。`get(id)` 与有序的 `list()` 是同步缓存读取；`resolveByPath(path)` 应用同一套完全限定 realpath 规范但不创建。`delete(id)` 只移除注册记录、顺序条目和会话账本——目录、用户文件、实时会话和已持久化日志一概不动，因此这些会话变为 Ungrouped（[参考](../../packages/workspace/workspace/README.zh.md)）；未知 id 返回 `false`。create 与 delete 会在其两次写入（记录 + 顺序）可能分叉之前先持久写入一个待定变更标记；启动时恰好解决被标记的那次变更——通过删除被标记的表行：这会补完被中断的 delete，并回滚被中断的 create（注册可以重建，因此回滚是安全方向）——而没有标记的顺序/表不一致则作为损坏大声失败。

会话的 cwd 在创建时由创建者赋予，而不是由本注册表赋予——API 网关从所选工作区的 `path` 解析新会话的 cwd（回退到显式或默认 cwd），先创建会话使 cwd 落入其不可变的 [`SessionHeader`](persistence.zh.md#sessionheader--metadata-beside-the-log)，再调用 `attachSession`，后者会把已存储的 header cwd 与工作区路径重新校验一遍。首次成功启动时，注册表仅凭已持久化的 header（`id`、`cwd`、`createdAt`——绝不读事件正文）引导历史：把规范 cwd 有效的会话按目录分组为工作区，最新的排在最前；「已初始化」标记最后写入，因此被中断的引导可以安全续跑。引导只发生这一次：没有 cwd 的历史遗留会话保持 Ungrouped，此后创建的会话只能通过 `attachSession` 加入工作区。

## 默认工作区初始化

控制器的 `initializeDefault` 不接受请求参数：它拥有固定目录名 `default-workspace`，解析 Documents 位置，并请求注册表执行一次初始化。注册表接收目录解析器，以所请求目录（而非规范路径）的最后一段作为初始标题，并将登记与持久化身份一起提交。语言不会传到 Host——浏览器消费方通过控制器的 `workspaceDisplayTitle` 为仍保留该自动标题的工作区加标签，因此只有屏幕上的名称跟随读者语言。[首次使用行为与配置](../../packages/api/workspace-controller/README.zh.md#first-use-workspace)说明复用和失败处理。

## 会话置顶

控制器的[传输类型](../../packages/api/workspace-controller/src/types.ts)定义了 `WorkspacePinSessionRequest` 和 `WorkspaceUnpinSessionRequest`，两者都携带一个 `sessionId`。两个操作都返回 `WorkspacePinValue`：完整的会话 id 数组 `pinnedSessionIds`，最近置顶的会话排在前面。置顶要求会话已知且未归档；对未置顶的 id 取消置顶会成功，且不改变集合。归档在同一次持久化写入中移除该会话的置顶，取消归档不会恢复置顶。

## 归档准入

归档是一个注册表全局的持久化集合，注册表拒绝把正在运行的工作藏在它后面。这条规则是本包声明并派发的两个宿主事件之上的能力接缝（[事件](#workspace-events)）：`workspace/session-activity`（waterfall）向已组合的提供方询问某会话还有什么在跑，`workspace/session-stop`（parallel）请它们停止这些工作。每个提供方像任何监听器一样在根上注册，因此本包不认识 agent、job 或 schedule 的词汇；各族是一个可合并扩展的 map 的键。

```ts type-equiv
/**
 * Activity families a `workspace/session-activity` listener may report. This
 * package declares none: each provider merges its own key from a module both
 * its Host and Client faces import, so a consumer that renders the families
 * sees exactly the keys its program compiled and falls through to a generic
 * description for any other. The shipped providers merge `turn` (the Agent
 * registry), `job` (the job registry seam), `subagent` (the Subagent
 * runtime), and `schedule` (the Schedule plugin).
 */
interface SessionActivityKindMap {}
```

`SessionActivityKind` 即 `keyof SessionActivityKindMap`，因此一个没有编译任何提供方的程序看不到任何键。随附的键放在各自 client 可导入的类型模块里：`turn` 在 Agent 注册表的 `types.ts`，`job` 在任务注册表接缝的 `view.ts`，`subagent` 在 Subagent runtime 的 `control-types.ts`，`schedule` 在 Schedule 插件的 `types.ts`；渲染各族的消费方为其分支导入这些模块，并为其他任何键保留一条通用文案。提供方通过把自己的 `SessionActivity` 条目前置到 `next()` 的结果来回答 waterfall；注册表最内层的回调返回空列表，因此没有提供方的组合可自由归档。

```ts type-equiv
/**
 * One reason a session counts as active for archive admission. Families with
 * per-item identity list their items so a caller can name what must stop.
 */
interface SessionActivity {
  readonly kind: SessionActivityKind
  /** Active items of the family; absent for a family without per-item identity (`turn`). */
  readonly items?: readonly SessionActivityItem[]
}
```

`SessionActivityItem` 携带各族自己的 `id`（会话、任务或提醒 id）和可选的展示 `label`。`archiveSession(sessionId)` 在存在性检查之后只询问 waterfall 一次，对非空答案以 `WorkspaceActiveSessionError`（`sessionId`、`activity`）拒绝且不写入；控制器把它映射为 `workspace/session-active` 错误，其 details 携带同样的两个字段。`archiveSession(sessionId, { stopActivity: true })`——`ArchiveSessionOptions` 的这个字段由传输请求以 `stopActivity` 暴露——跳过检查、先写入归档、再派发 `workspace/session-stop`；提供方抛错只记日志，归档保留，被停止的工作从不等待收敛。已归档的 id 既不询问也不停止。随附的提供方、它们停止什么，以及让已归档会话不跑模型步的 `agent/pre-step` 门禁，记录在[注册表包](../../packages/workspace/workspace/README.zh.md#api-behavior)。

`archiveAllSessions(workspaceId)` 以一次持久写入归档工作区名下所有未归档会话，并取消它们的置顶；工作区本身、其账目位置和已归档成员保持不变，因此每个会话都可以单独恢复。它对每个候选会话询问一次 waterfall，只要有任一候选处于活跃状态，就以 `WorkspaceActiveSessionsError`（`workspaceId`、`sessions`，每项带 `sessionId` 和 `activity`）拒绝且不写入；控制器把它映射为 `workspace/sessions-active`。它从不停止工作。它返回本次新归档的 id（按工作区顺序），没有可归档成员时返回空列表，工作区未知时返回 `undefined`，控制器将后者报告为 `workspace/not-found`。之后删除该工作区不会改变归档集合，因此这些会话在“未分组”下依然不出现在默认列表中。

<a id="session-deletion"></a>
## 会话删除

`deleteSession(sessionId)` 永久删除一个会话及其子代理和侧边对话后代，返回被删除的 id，root 排第一。[删除集合](session.zh.md#session-deletion-set)根据持久化和 live 的 header 只计算一次。删除在自己的串行链上逐个执行；只有最后的注册表更新进入注册表写队列，因此其他会话的归档、置顶调用不会等待删除。删除运行期间注册表不写任何状态，因此准入闸门不会挡住其成员。

1. **检查。** root 必须已知（`WorkspaceUnknownSessionError`），且不能是创建者仍然存在的子代理（`WorkspaceSessionDeleteOriginError`）；会话持久化必须报告 `capabilities().delete`（`WorkspaceSessionDeleteUnsupportedError`）。这一步不写入任何东西。
2. **释放。** `workspace/session-release`（parallel）请集合中每个 live Agent 的持有方释放它：先 drain 子代理后代再 dispose，从而停止回合、取消所属后台工作并关闭写句柄。注册表最多等待 `deleteReleaseTimeoutMs`（默认 3000）；超时会以 `WorkspaceSessionReleaseTimeoutError` 使删除失败且不改变注册表状态，释放在后台继续。
3. **预留。** 注册表为每个成员取得[删除预留](persistence.zh.md#session-deletion)，并持有到移除结束。仍被其他进程占用的成员（包括本进程未能释放或释放后又恢复的成员）会抛出 `SessionAlreadyOwnedError`；已经取得的预留被释放，删除失败且不写注册表状态。
4. **所有者清理。** `workspace/session-deleting`（parallel）让所有者在日志仍可读时删除自己关于这些成员的数据。注册表最多等待 `deleteCleanupTimeoutMs`（默认 10000），到期后置位这次派发的 `signal`：超时后的清理继续运行，而删除会同时移除历史，因此观察到中止的监听器不再发起新的写入，迟到的结果也必须对已经移除的会话保持幂等。删除失败后可能重试，因此监听器必须幂等。
5. **移除。** 每个预留删除自己的已存储历史，后代优先，因此某个子会话删除失败时 root 仍是重试入口。
6. **注册表更新。** 在注册表写队列中，无论移除成功还是失败都执行：不再存在的成员离开 header 索引、所有 Workspace 记账以及归档和置顶集合；仍然存在的成员保留注册表状态。`workspace/session-deleted`（parallel，不等待）宣布已删除的成员；有成员存活时，调用随后以 `WorkspaceSessionDeleteFailedError` 拒绝，其 `remainingSessionIds` 列出存活的成员。

第 2 步之后的任何失败都会先释放预留，再在调用拒绝之前派发 `workspace/session-delete-failed`（parallel，会等待），带上未确认已删除的成员，供持有方重新列出仍然存在的已释放会话。这些事件的监听器失败只记日志，不会使删除失败；没有释放的持有方会让第 3 步失败。删除不派发 `workspace/session-stop` 和 `workspace/session-archived`，也不询问 `workspace/session-activity` 提供方：dispose 停止工作。被进程退出打断的删除既不恢复也不宣布；已删除会话的 Workspace 记账随后在读取时被过滤。删除失败时，已释放的 Agent、已取消的工作和已执行的所有者清理都不会撤销。[永久删除会话 Agent Note](../../.agents/notes/implemented/feature/2026-12-03-permanent-session-deletion.zh.md) 记录了被否决的方案。

## 消费方

[`dsh-workspace-controller`](../../packages/api/workspace-controller) 经 `ctx.workspaceRegistry` 向 GUI 客户端提供工作区 CRUD，[`dsh-session-controller`](../../packages/api/session-controller) 执行上文「先建会话再 attach」的流程。[dsh-agent-instructions](../../packages/context/agent-instructions) 尽管名字如此，却**不是**消费方：它在 agent 自己的 cwd 下发现 AGENTS.md 风格的指令文件，从不触碰 `ctx.workspaceRegistry`——两者共用的这个词指的是用户的工作目录，而非本注册表的实体。

## 桌面文件操作

客户端按当前会话的工作目录解析相对路径，再将 Host 路径交给 `desktopFiles`。服务校验路径映射后，调用本机应用打开文件、在文件管理器中定位文件或查询关联应用。见[桌面文件服务](../../packages/api/workspace-files/README.zh.md)。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxdesktopfiles--desktopfiles"></a>

### `ctx.desktopFiles` — `DesktopFiles`

Verified open, reveal, and file-association queries on the Host desktop.

```ts cordis-catalog
/**
 * Report whether this deployment can hand a Host path to a native desktop.
 * @returns true when the matching open operation is available.
 */
@Remote canOpen(): boolean

/**
 * Describe the serving desktop for authenticated file-action routes.
 * @returns Host name, configured availability, and platform-specific file-manager behavior.
 */
hostDesktop(): { name: string; available: boolean; fileManager: 'finder' | 'explorer' | 'directory' | null }

/**
 * Verify one path through the composed filesystem and open it on the Host desktop.
 * @param request - Host path, already resolved by a Session-aware caller, and the requested action.
 * @param signal - caller lifetime; abort terminates the native command.
 * @returns confirmation after the native opener accepts the path.
 * @throws RemoteError when the request is invalid, has no verified Host mapping, is cancelled, or the opener fails.
 */
@Remote async open( request: DesktopFileOpenRequest, signal: AbortSignal, ): Promise<DesktopFileOpenValue>

/**
 * Query current file handlers on the serving desktop.
 * @param request - file path in Host filesystem syntax.
 * @param signal - caller lifetime, propagated to filesystem and desktop queries.
 * @returns OS application names, icons, and default selection; empty when desktop opening is unavailable.
 * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
 */
@Remote async applications( request: { readonly path: string }, signal: AbortSignal, ): Promise<readonly NativeFileApplication[]>
```

Source: [`packages/api/workspace-files/src/desktop-files.ts`](../../packages/api/workspace-files/src/desktop-files.ts)

<a id="ctxdirectorypicker--directorypicker-abstract-seam"></a>

### `ctx.directoryPicker` — `DirectoryPicker` (abstract seam)

Abstract directory-picking service. Subclass, implement `capability()`, and load the subclass as a plugin — it registers as `ctx.directoryPicker` (one implementation per context; loading a second throws, cordis' standard duplicate-service behavior). The capability object must be stable for the service lifetime: consumers may capture it across calls.

```ts cordis-catalog
/**
 * The backend's interaction capability.
 * @returns the discriminated capability consumers switch on.
 */
abstract capability(): DirectoryPickerCapability
```

Source: [`packages/host/directory-picker/src/index.ts`](../../packages/host/directory-picker/src/index.ts)

<a id="ctxdirectorypickercontroller--directorypickercontroller"></a>

### `ctx.directoryPickerController` — `DirectoryPickerController`

Host service backing the generated `ctx.remote.directoryPicker` namespace. The seam it exports is abstract and therefore never a Loader entry of its own, so this controller carries the wire verbs: one composed backend serves either the native chooser or the browse primitives, and a verb the composition cannot serve is refused rather than approximated.

```ts cordis-catalog
/**
 * Open the host's OS chooser for a Remote caller.
 * @param signal - caller lifetime; abort terminates the chooser.
 * @returns the chosen absolute path, or null when the operator cancels.
 */
@Remote('pick') async pick(signal: AbortSignal): Promise<string | null>

/**
 * List one directory level for a Remote caller's in-app browser.
 * @param path - absolute directory to list; absent lists the home directory.
 * @param signal - caller lifetime; abort stops the backend's scan instead of
 *   letting it outlive a disconnected caller.
 * @returns the level's listing with its ancestry.
 */
@Remote('list') async list(path: string | undefined, signal: AbortSignal): Promise<DirectoryListing>

/**
 * Create one child directory for a Remote caller's in-app browser.
 * @param path - absolute existing parent directory.
 * @param name - single non-blank path segment.
 * @returns the created directory's absolute path.
 */
@Remote('createDirectory') async createDirectory(path: string, name: string): Promise<string>
```

Source: [`packages/api/workspace-controller/src/directory-picker.ts`](../../packages/api/workspace-controller/src/directory-picker.ts)

<a id="ctxterminalcontroller--terminalcontroller"></a>

### `ctx.terminalController` — `TerminalController`

Typed Remote control of transient Session-owned terminal processes.

```ts cordis-catalog
/**
 * Read the Session's current directory and terminal limits without filesystem validation or shell lookup.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns the logged current directory and terminal limits; retained terminals keep their own process directories.
 */
@Remote environment(agent: Agent, signal: AbortSignal): TerminalEnvironment

/**
 * Discover installed shells in the Session's execution environment.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - request cancellation.
 * @returns verified profiles, with the configured or system default first.
 */
@Remote shells(agent: Agent, signal: AbortSignal): Promise<TerminalShell[]>

/**
 * List retained terminals without resolving or activating an Agent.
 * @param sessionId - displayed Session identity, including offline history.
 * @returns terminals retained for this Host lifetime.
 */
@Remote list(sessionId: SessionId): WebTerminalInfo[]

/**
 * Allocate a user shell once for a caller-generated identity, without Agent sandbox or approval restrictions.
 * @param agent - Session owner supplied by the Gateway.
 * @param request - initial dimensions and idempotency identity.
 * @param signal - allocation cancellation; committed terminals survive disconnection.
 * @returns the existing or newly committed terminal.
 */
@Remote async create(agent: Agent, request: TerminalCreateRequest, signal: AbortSignal): Promise<WebTerminalInfo>

/**
 * Open a terminal for the Session's Agent under a caller-resolved sandbox policy; it appears in every
 * window that watches the Session, passes to the person on the person's first typed input and returns
 * to the Agent when the person hands it back.
 * @param agent - Session owner whose Agent requests the terminal.
 * @param request - title, directory, dimensions, sandbox policy and shell preference.
 * @param signal - allocation cancellation; a committed terminal outlives it.
 * @returns the Agent's handle for the committed terminal.
 * @throws RemoteError `terminal/limit-reached` when the Session or Agent terminal limit is reached.
 * @throws Error when the title is blank or longer than 120 characters.
 */
async openForAgent(agent: Agent, request: AgentTerminalRequest, signal: AbortSignal): Promise<AgentTerminal>

/**
 * Render a page of any terminal in the Agent's Session, including terminals the person opened.
 * @param agent - Session owner.
 * @param id - terminal identity.
 * @param request - page position and byte bound.
 * @returns rendered screen text, including output received before the call.
 * @throws RemoteError `terminal/unavailable` when the terminal is missing or closes before the screen is read.
 */
readScreen(agent: Agent, id: WebTerminalId, request: TerminalScreenRequest): Promise<TerminalScreenPage>

/**
 * Observe whether a Session terminal's shell is running a command.
 * @param agent - Session owner.
 * @param id - terminal identity.
 * @returns idle, busy, or unknown for unsupported shells and sandboxed launches.
 */
inspectActivity(agent: Agent, id: WebTerminalId): Promise<'idle' | 'busy' | 'unknown'>

/**
 * Stream the Session's retained terminals as whole sets, without resolving or activating an Agent.
 * @param sessionId - watched Session identity.
 * @param signal - stream cancellation.
 * @returns the current set, then a new set after creation, removal or any published state change.
 */
@Remote({ mode: 'stream' }) async *watch(sessionId: SessionId, signal: AbortSignal): AsyncIterable<WebTerminalInfo[]>

/**
 * Retain an existing terminal for a window without activating its Agent or taking input control.
 * @param sessionId - owning Session identity, including an inactive saved layout.
 * @param id - retained Host terminal identity.
 * @param signal - physical Remote stream cancellation.
 * @returns a hold acknowledgement followed by an open lifetime stream.
 */
@Remote({ mode: 'stream' }) retain(sessionId: SessionId, id: WebTerminalId, signal: AbortSignal): AsyncIterable<TerminalRetentionFrame>

/**
 * Attach terminal input and output to one physical Remote stream.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param signal - attachment cancellation; the process remains alive and input is never replayed.
 * @returns screen recovery, output, writable state and provider-acceptance acknowledgements.
 */
@Remote({ mode: 'stream' }) attach(agent: Agent, id: WebTerminalId, signal: AbortSignal): RemoteStream<TerminalFrame, TerminalInput>

/**
 * Rename a terminal without changing its shell.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param title - nonempty display title, at most 120 characters.
 */
@Remote rename(agent: Agent, id: WebTerminalId, title: string): void

/**
 * Return input control of an Agent terminal to its Agent at the person's request.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @param confirmed - the person accepted that a program other than the shell may receive the Agent's input.
 * @returns `returned` once the Agent controls input; `needs-confirmation` when the shell does not own the
 *   foreground, or the foreground cannot be observed, and `confirmed` is false; `unavailable` for a terminal the
 *   person opened, one its Agent released, or one that is not running.
 * @throws RemoteError `terminal/unavailable` when the terminal is missing or closed.
 */
@Remote handBack(agent: Agent, id: WebTerminalId, confirmed: boolean): Promise<TerminalHandBackOutcome>

/**
 * Close an identity to future creation and kill its process range; repeated closes succeed.
 * @param agent - Session owner supplied by the Gateway.
 * @param id - terminal identity.
 * @returns after provider cleanup succeeds. A failure retains the terminal for retry.
 */
@Remote async close(agent: Agent, id: WebTerminalId): Promise<void>
```

Types: [Agent](core.zh.md) · [RemoteStream](typert.zh.md) · [SessionId](core.zh.md)

Source: [`packages/api/terminal-controller/src/index.ts`](../../packages/api/terminal-controller/src/index.ts)

<a id="ctxworkspacecontroller--workspacecontroller"></a>

### `ctx.workspaceController` — `WorkspaceController`

Host service backing the generated `ctx.remote.workspace` namespace.

```ts cordis-catalog
/**
 * Create or idempotently resolve one Workspace over an existing directory.
 * @param request - directory path to register.
 * @returns the Workspace and whether this call created it.
 */
@Remote('create') create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue>

/**
 * Initialize or reuse the default Workspace during first-use startup. The
 * directory name is fixed, so the Host never renames or relocates an
 * existing default; its initial title is that same name, which browser
 * consumers label in the reader's language.
 * @param signal - caller lifetime; cancels native directory lookup.
 * @returns the durable Workspace, or undefined when first-use initialization is ineligible; creates no Session or message.
 */
@Remote('initializeDefault') async initializeDefault(signal: AbortSignal): Promise<WorkspaceValue | undefined>

/**
 * Rename one Workspace to a unique non-blank title.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

/**
 * Remove one Workspace registration while retaining files and Sessions.
 * @param request - Workspace identity to remove.
 * @returns deletion confirmation.
 */
@Remote('delete') delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue>

/**
 * Move one Workspace within the registry display order.
 * @param request - moved Workspace and optional anchor.
 * @returns the complete resulting Workspace order.
 */
@Remote('insertBefore') insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue>

/**
 * Move one accounted Session within a Workspace.
 * @param request - Workspace, Session, and optional anchor identities.
 * @returns the updated Workspace projection.
 */
@Remote('insertSessionBefore') insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue>

/**
 * Hide one known Session from Workspace grouping surfaces.
 * @param request - Session identity to archive.
 * @returns the complete resulting archive set.
 */
@Remote('archiveSession') archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Restore one archived Session to Workspace grouping surfaces.
 * @param request - Session identity to unarchive.
 * @returns the complete resulting archive set.
 */
@Remote('unarchiveSession') unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Hide every unarchived Session of one Workspace from grouping surfaces,
 * keeping the Workspace. Refused as `workspace/sessions-active` without a
 * write while any of them has running work.
 * @param request - Workspace identity.
 * @returns the complete resulting archive set and the Sessions this call archived.
 */
@Remote('archiveAllSessions') archiveAllSessions( request: WorkspaceArchiveAllSessionsRequest, ): Promise<WorkspaceArchiveAllSessionsValue>

/**
 * Permanently delete one Session together with its subagents and side
 * conversations; ordinary forks stay. Refusals and failures use
 * `session/not-found`, `gateway/bad-request` (a subagent),
 * `session/delete-unsupported`, `workspace/session-delete-busy` (a member
 * is still held), and `workspace/session-delete-failed`.
 * @param request - Session identity to delete.
 * @returns the deleted Session ids, the requested Session first.
 */
@Remote('deleteSession') deleteSession(request: WorkspaceDeleteSessionRequest): Promise<WorkspaceDeleteSessionValue>

/**
 * Surface one known unarchived Session ahead of unpinned Sessions.
 * @param request - Session identity to pin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('pinSession') pinSession(request: WorkspacePinSessionRequest): Promise<WorkspacePinValue>

/**
 * Remove one Session's pin without changing its saved Session order.
 * @param request - Session identity to unpin.
 * @returns the complete resulting pin set, most recently pinned first.
 */
@Remote('unpinSession') unpinSession(request: WorkspaceUnpinSessionRequest): Promise<WorkspacePinValue>

/**
 * Stream a complete Workspace baseline followed by ordered increments. A
 * non-owner receives only the Workspaces and Sessions `allows()` admits.
 * When a delivered Workspace is no longer admitted at its next change or
 * the next order change, the stream sends a `replace` frame with the
 * complete filtered state instead of a `remove`, because a Client never
 * resurrects a removed Workspace; a `remove` frame reports a deletion and
 * reaches only a Client that received that Workspace.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote file reads and workspace directory observations over the composed filesystem.

```ts cordis-catalog
/**
 * Resolve the scope other Host services use to open the same `session/<id>/<path>` addresses:
 * a live Session's sandbox workspace root, else a stored Session's cached directory, else its header directory.
 * @param sessionId - Session identity received on the wire.
 * @param signal - cancellation for the persistence read of a stored Session.
 * @returns the scope, or undefined when no live or stored Session has that identity.
 */
scopeOf(sessionId: SessionId, signal?: AbortSignal): Promise<WorkspaceFileScope | undefined>

/**
 * Read one page of lines from a UTF-8 file readable by the filesystem backend.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param range - the line window; omitted fields take the page defaults.
 * @param signal - caller cancellation.
 * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
 */
@Remote async read( workspaceFileScope: WorkspaceFileScope, path: string, range: WorkspaceFileRange, signal: AbortSignal, ): Promise<WorkspaceFileText>

/**
 * Read a complete regular file or one byte range without text decoding.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path, absolute or workspace-relative; relative to the base file's directory when provided.
 * @param options - optional base file and range; without a range the complete-file cap applies.
 * @param signal - caller cancellation.
 * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
 */
@Remote async readBytes( workspaceFileScope: WorkspaceFileScope, path: string, options: WorkspaceByteReadOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>

/**
 * Report one regular file's identity, version, and size without its content.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, current version, and byte size.
 */
@Remote async stat(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceFileStat>

/**
 * List the direct children of one directory of the Session's workspace: one
 * that resolves inside the workspace root, or one whose path, as the backend
 * spells it before following links, descends from the root by child names
 * through a link that resolves outside it.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - workspace path, absolute or relative to the workspace root.
 * @param signal - caller cancellation.
 * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
 */
@Remote async list(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing>

/**
 * Search files and their inferred ancestor directories with packaged ripgrep.
 * Native ignore rules apply unless disabled; VCS metadata, symlinks and empty
 * directories are absent. Within the bounded set of listed files, matches
 * sort by depth, then workspace-relative path.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param request - the query, literal exclusions, and hidden/ignore switches.
 * @param signal - caller cancellation, forwarded to the subprocess; rejection preserves its reason.
 * @returns matches capped by search.maxResults; incomplete marks excess rg files or exit 2.
 * @throws RemoteError `gateway/bad-request`: the query is blank.
 * @throws RemoteError `workspace-file/not-found`: the workspace root does not exist.
 * @throws RemoteError `workspace-file/not-directory`: the workspace root is not a directory.
 * @throws RemoteError `workspace-file/search-failed`: subprocess is missing, rg cannot launch or execute, or the search times out.
 */
@Remote async search( workspaceFileScope: WorkspaceFileScope, request: WorkspaceFileSearchRequest, signal: AbortSignal, ): Promise<WorkspaceFileSearchResult>

/**
 * Watch one file or a directory's direct entries in the Session's filesystem.
 * Files use the backend's read authority; a directory passes the same workspace check as `list`.
 * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
 * @param path - target path; the Host determines its type and applies the workspace check to a directory.
 * @param signal - generation cancellation.
 * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
 * @throws RemoteError when watching is unavailable, or a directory neither resolves inside the
 *   workspace root nor has a path that descends from it.
 */
@Remote({ mode: 'stream' }) changes(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame>
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, builds one canonical-cwd header index, and completes the one-time history bootstrap before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

```ts cordis-catalog
/**
 * Create or reuse a workspace for an existing directory. The fully qualified
 * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
 * non-directory path rejects. Repeated calls for the same canonical path
 * return the existing entity without changing its title.
 * A newly created workspace is prepended to the durable registry order.
 * Different canonical paths may share a display title.
 * @param path - Existing directory to own, in a fully qualified path spelling.
 * @param title - Display title used only when a new record is created.
 * @returns the existing or newly durable workspace.
 */
async create(path: string, title?: string): Promise<Workspace>

/**
 * Initialize the default Workspace only while both the registry and Session
 * history are empty. Repeated requests reuse its durable identity; deleting
 * that registration permanently disables automatic creation.
 * @param resolveDirectory - resolve the absolute directory; called only for
 * eligible creation, inside the registry mutation queue. Missing directories
 * are created recursively before registration, and the initial title is the
 * requested directory's own final segment — not the canonical one, so a
 * symlink at that path does not retitle the Workspace after its target.
 * After resolution, caller cancellation does not roll back creation or registration.
 * @returns the initialized Workspace, or undefined when automatic creation is ineligible.
 */
initializeDefault(resolveDirectory: () => Promise<string>): Promise<Workspace | undefined>

/**
 * Look up a workspace by id.
 * @param id - Workspace id.
 * @returns the workspace, or `undefined` when unknown.
 */
get(id: WorkspaceId): Workspace | undefined

/**
 * Synchronous workspace projection in durable registry order. Every
 * entity's `sessionIds` getter is already filtered by the startup/live
 * canonical-cwd header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

/**
 * Delete one workspace registration while retaining its directory and every
 * session log. The durable order is updated before the table deletion; a
 * failed table write restores the prior order and keeps the entity
 * published. Unknown ids are an idempotent no-op for domain callers.
 * @param id - Workspace registration to remove.
 * @returns `true` when a record was deleted, `false` when it was unknown.
 */
delete(id: WorkspaceId): Promise<boolean>

/**
 * Move one workspace within the durable display order, DOM-insertBefore-like.
 * With an anchor it lands before that workspace; without one it appends.
 * @param id - Workspace to move.
 * @param beforeId - Workspace anchor; omitted appends.
 * @returns the complete committed workspace order.
 */
insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>

/**
 * Archive one session durably. The session must exist (live or in session
 * persistence); its workspace accounting — or lack of one — is irrelevant.
 * Without `stopActivity` the session must also be inactive: the
 * `workspace/session-activity` waterfall is asked once, and any reported
 * activity rejects with {@link WorkspaceActiveSessionError} before anything
 * is written. With `stopActivity` the archive is written without an
 * activity check, and the `workspace/session-stop` providers are then asked
 * to stop the session's work: the durable archive set is what a provider's
 * `agent/pre-step` gate reads, so every wake the stops induce is already
 * blocked. Archiving drops the session's pin in the same durable write
 * (pinning and archival are mutually exclusive). An already archived id
 * resolves without writing, asking, or stopping.
 * @param sessionId - The session to archive.
 * @param options - Whether running work is stopped instead of refusing.
 * @returns resolution after durability, any stop requests, and follow-up admission.
 */
archiveSession(sessionId: SessionId, options: ArchiveSessionOptions = {}): Promise<void>

/**
 * Archive every unarchived Session the Workspace accounts, in one durable
 * write that also drops those Sessions' pins. Archived members, the Workspace
 * itself, and every accounting slot stay as they are, so each Session can be
 * unarchived individually back to its position. The
 * `workspace/session-activity` waterfall is asked once per candidate; when
 * any candidate is active the call rejects with
 * {@link WorkspaceActiveSessionsError} and writes nothing. A later Workspace
 * deletion leaves the archive set unchanged.
 * @param workspaceId - The Workspace whose Sessions are archived.
 * @returns the newly archived Session ids in Workspace order (empty when none
 *   remained), or `undefined` when no Workspace has that id.
 */
archiveAllSessions(workspaceId: WorkspaceId): Promise<readonly SessionId[] | undefined>

/**
 * Unarchive one session durably by dropping it from the registry-global
 * archive set; the accounting slot was never touched, so the session
 * returns to its recorded position. Unarchiving runs no session-existence
 * check because removing an id cannot introduce an unknown one, so an
 * entry whose session is gone still resolves. An id that is not archived
 * resolves without writing.
 * @param sessionId - The session to unarchive.
 * @returns resolution after durability.
 */
unarchiveSession(sessionId: SessionId): Promise<void>

/**
 * Pin one session durably, prepending it to the registry-global pin set.
 * The session must exist (live or in session persistence) and must not be
 * archived. An already pinned id resolves without writing or reordering.
 * @param sessionId - The session to pin.
 * @returns resolution after durability.
 */
pinSession(sessionId: SessionId): Promise<void>

/**
 * Unpin one session durably by dropping it from the registry-global pin
 * set. Unpinning runs no session-existence check because removing an id
 * cannot introduce an unknown one, so an entry whose session is gone still
 * resolves. An id that is not pinned resolves without writing.
 * @param sessionId - The session to unpin.
 * @returns resolution after durability.
 */
unpinSession(sessionId: SessionId): Promise<void>

/**
 * Permanently delete one Session together with its subagent and
 * side-conversation descendants, removing their stored history and every
 * registry reference. Deletions run one at a time, outside the queue of
 * other registry writes.
 *
 * Before anything is written the root must exist and must not be a
 * subagent whose creator still exists and session persistence must support
 * deletion. The registry dispatches `workspace/session-release`, waits up to
 * `deleteReleaseTimeoutMs`, and then takes each member's write lock; a
 * release that does not finish in time or a member still owned by another
 * process refuses the deletion before any state changes. With every lock
 * held it runs the optional precondition, which can end the deletion
 * without removing anything, then dispatches `workspace/session-deleting` and removes the stored
 * history, descendants first. It then checks which members are gone and
 * removes those from the header index, their Workspace accounts, and the
 * archive and pin sets; members that still exist keep their registry state.
 * `workspace/session-deleted` announces the gone members, which is a subset
 * of the set when some member survives. A failure or a declining
 * precondition after the release dispatches `workspace/session-delete-failed`
 * with the members not confirmed gone before the call settles. The registry writes no state while
 * the deletion runs, so admission is not blocked, and a crash mid-deletion
 * is not recovered. The deletion dispatches neither `workspace/session-stop`
 * nor `workspace/session-archived`, and asks no
 * `workspace/session-activity` provider.
 * @param sessionId - The Session to delete.
 * @param options - An optional precondition checked once every write lock is held.
 * @returns the deleted Session ids, root first, or none when the precondition declined.
 * @throws {WorkspaceUnknownSessionError} when the root does not exist.
 * @throws {WorkspaceSessionDeleteOriginError} when the root is a subagent whose creator still exists.
 * @throws {WorkspaceSessionDeleteUnsupportedError} when session persistence cannot delete.
 * @throws {WorkspaceSessionReleaseTimeoutError} when releasing the live holders does not finish in time.
 * @throws {SessionAlreadyOwnedError} when another process holds a member's write lock.
 * @throws {WorkspaceSessionDeleteFailedError} when removing stored history or registry references fails.
 */
deleteSession(sessionId: SessionId, options: DeleteSessionOptions = {}): Promise<readonly SessionId[]>

/**
 * Resolve by canonical directory path without creating or mutating a
 * workspace. A missing path rejects during `realpath`; an existing unowned
 * directory returns `undefined`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the workspace owning the canonical path, when one exists.
 */
async resolveByPath(path: string): Promise<Workspace | undefined>
```

Types: [SessionId](core.zh.md)

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspace-events"></a>

### `workspace/*` events

<a id="workspacesession-activity--waterfall"></a>

#### `workspace/session-activity` — waterfall

Ask the composed providers what still runs for a session before it is archived. A listener prepends its own SessionActivity entries to the result of `next()`; the registry's innermost callback returns an empty list, so a composition without providers archives freely. Any non-empty result refuses the archive without a write.

```ts cordis-catalog
/**
 * Ask the composed providers what still runs for a session before it is
 * archived. A listener prepends its own {@link SessionActivity} entries to
 * the result of `next()`; the registry's innermost callback returns an
 * empty list, so a composition without providers archives freely. Any
 * non-empty result refuses the archive without a write.
 * @param request - the session about to be archived.
 * @param next - delegate to the remaining providers.
 * @mode waterfall
 */
'workspace/session-activity'( request: SessionActivityRequest, next: () => Promise<readonly SessionActivity[]>, ): Promise<readonly SessionActivity[]>
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-archived--parallel"></a>

#### `workspace/session-archived` — parallel

Admit optional follow-up work after durable archival and any stop requests. Dispatched inside the registry's write queue: a listener registers its work and returns, and runs the work and any unbounded I/O afterwards. Listener failures are logged without undoing archival. Listeners own and drain their background work.

```ts cordis-catalog
/**
 * Admit optional follow-up work after durable archival and any stop requests.
 * Dispatched inside the registry's write queue: a listener registers its work
 * and returns, and runs the work and any unbounded I/O afterwards. Listener
 * failures are logged without undoing archival. Listeners own and drain their background work.
 * @param request - newly archived Session; repeated archive requests do not dispatch.
 * @mode parallel
 */
'workspace/session-archived'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-delete-failed--parallel"></a>

#### `workspace/session-delete-failed` — parallel

Report a deletion that failed, or whose precondition declined, after `workspace/session-release` was dispatched, so holders can make the released members available again. `request.sessionIds` lists the members the deletion did not confirm gone; a member can still be absent when it existed only in memory or when updating the registry failed after its removal, so listeners check that a member exists before restoring it. Dispatched after the write locks are released and before the deletion settles; a rejection is logged and does not change the deletion's outcome.

```ts cordis-catalog
/**
 * Report a deletion that failed, or whose precondition declined, after
 * `workspace/session-release` was dispatched, so holders can make the
 * released members available again.
 * `request.sessionIds` lists the members the deletion did not confirm
 * gone; a member can still be absent when it existed only in memory or
 * when updating the registry failed after its removal, so listeners check
 * that a member exists before restoring it. Dispatched after the write
 * locks are released and before the deletion settles; a rejection is
 * logged and does not change the deletion's outcome.
 * @param request - the members that may still exist.
 * @mode parallel
 */
'workspace/session-delete-failed'(request: SessionDeletionRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-deleted--parallel"></a>

#### `workspace/session-deleted` — parallel

Announce the members of a deletion set that are gone from session persistence and from the registry. Dispatched once per deletion with that subset, so a deletion that leaves members behind still announces the members it did remove; not dispatched when no member is gone. A deletion interrupted by a process exit announces nothing. The registry does not await listeners before resolving the deletion; a rejection is logged.

```ts cordis-catalog
/**
 * Announce the members of a deletion set that are gone from session
 * persistence and from the registry. Dispatched once per deletion with
 * that subset, so a deletion that leaves members behind still announces
 * the members it did remove; not dispatched when no member is gone. A
 * deletion interrupted by a process exit announces nothing. The registry
 * does not await listeners before resolving the deletion; a rejection is
 * logged.
 * @param request - the deleted Sessions.
 * @mode parallel
 */
'workspace/session-deleted'(request: SessionDeletionRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-deleting--parallel"></a>

#### `workspace/session-deleting` — parallel

Remove owner data that refers to the Sessions being deleted, such as scheduled tasks or cached projections. Dispatched while the registry holds every member's write lock and before stored history is removed, so listeners can still read the Session logs. The registry waits up to `deleteCleanupTimeoutMs` and then aborts `request.signal`; a cleanup that outlives the timeout keeps running while the deletion removes the stored history, so a listener that observes the abort must not start new writes and a later result must stay idempotent against an already-removed Session. A deletion that fails later may be retried, so listeners must be idempotent. A rejection is logged and does not fail the deletion.

```ts cordis-catalog
/**
 * Remove owner data that refers to the Sessions being deleted, such as
 * scheduled tasks or cached projections. Dispatched while the registry
 * holds every member's write lock and before stored history is removed,
 * so listeners can still read the Session logs. The registry waits up to
 * `deleteCleanupTimeoutMs` and then aborts `request.signal`; a cleanup
 * that outlives the timeout keeps running while the deletion removes the
 * stored history, so a listener that observes the abort must not start
 * new writes and a later result must stay idempotent against an
 * already-removed Session. A deletion that fails later may be retried,
 * so listeners must be idempotent. A rejection is logged and does not
 * fail the deletion.
 * @param request - the deletion set and its cancellation signal.
 * @mode parallel
 */
'workspace/session-deleting'(request: SessionCleanupRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-release--parallel"></a>

#### `workspace/session-release` — parallel

Release every live holder of the Sessions being deleted. Dispatched before their write locks are taken and before any registry state is written; the registry does not block admission of the members, so work started for a member after its release can make the deletion fail. A listener that holds an Agent for a member drains its subagent descendants and disposes it, which stops the turn, cancels owned background work, and closes the write handle. The registry waits for the listeners up to `deleteReleaseTimeoutMs`; after the timeout the deletion fails with `WorkspaceSessionReleaseTimeoutError` without changing registry state, and the release continues in the background. A rejection is logged and does not fail the deletion by itself; a holder that is still open makes taking the write lock fail.

```ts cordis-catalog
/**
 * Release every live holder of the Sessions being deleted. Dispatched
 * before their write locks are taken and before any registry state is
 * written; the registry does not block admission of the members, so work
 * started for a member after its release can make the deletion fail. A
 * listener that holds an Agent for a member drains its subagent
 * descendants and disposes it, which stops the turn, cancels owned
 * background work, and closes the write handle. The registry waits for the
 * listeners up to `deleteReleaseTimeoutMs`; after the timeout the deletion
 * fails with `WorkspaceSessionReleaseTimeoutError` without changing
 * registry state, and the release continues in the background. A rejection is logged and does not fail
 * the deletion by itself; a holder that is still open makes taking the
 * write lock fail.
 * @param request - the deletion set.
 * @mode parallel
 */
'workspace/session-release'(request: SessionDeletionRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-stop--parallel"></a>

#### `workspace/session-stop` — parallel

Stop a session's running work because the caller archived it with `stopActivity`; the archive set is durable when this dispatches. Each provider stops its own families — cancelling a turn, its subagent descendants, owned jobs, or active schedules — through the same cancel paths the user's own stop actions use, so the session log ends every open turn regularly and a later unarchive can continue the conversation. Listeners issue their stop requests without waiting for running work to settle; a listener may await its own durability barrier. A rejection is logged by the registry and does not undo the archive.

```ts cordis-catalog
/**
 * Stop a session's running work because the caller archived it with
 * `stopActivity`; the archive set is durable when this dispatches. Each
 * provider stops its own families — cancelling a turn, its subagent
 * descendants, owned jobs, or active schedules — through the same cancel
 * paths the user's own stop actions use, so the session log ends every
 * open turn regularly and a later unarchive can continue the
 * conversation. Listeners issue their stop requests without waiting for
 * running work to settle; a listener may await its own durability
 * barrier. A rejection is logged by the registry and does not undo the
 * archive.
 * @param request - the session being archived.
 * @mode parallel
 */
'workspace/session-stop'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-unarchiving--parallel"></a>

#### `workspace/session-unarchiving` — parallel

Cancel or settle archive follow-up work before making a Session available again. A rejection retains the archived state.

```ts cordis-catalog
/**
 * Cancel or settle archive follow-up work before making a Session available again.
 * A rejection retains the archived state.
 * @param request - Session about to leave the archive set.
 * @mode parallel
 */
'workspace/session-unarchiving'(request: SessionActivityRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)
<!-- END GENERATED cordis-surface -->
