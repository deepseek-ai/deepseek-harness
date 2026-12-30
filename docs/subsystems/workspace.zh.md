# 工作区

[English](workspace.md) | 中文

工作区（workspace）是一组会话的持久分组：一个稳定 id、一个显示标题、归属于它的会话的有序账本，以及它的新会话起始所用的已保存环境。已保存环境是一组有序的资源，每个资源是本机上的一个目录；每个工作区恰好拥有一个环境，工作区记录把它记为默认环境，记录本身不记目录。该子系统是单个包（package）（[dsh-workspace](../../packages/workspace/workspace)，`ctx.workspaceRegistry`）——一项宿主侧可选能力，不属于 agent loop（智能体循环）主干，并且自身不增加模型可见内容（没有工具、没有提示词文本、没有会话事件）；可选的[列表工具](../../packages/session-query/tool-session-list)会把 Workspace ID、标题与主目录提供给获准使用它们的模型。它通过[存储领域数据形式](storage.zh.md)存储自己的记录，并且只列出确实存在的记账会话，因此 `storageDomain` 与 `sessionPersistence` 是必需的启动依赖：持久化这一依赖不可用时，插件保持 pending，而不是把这种不可用误当作空历史。设计记录：[领域 KV 存储 Agent Note（agent 决策记录）](../../.agents/notes/implemented/architecture/2026-07-24-domain-kv-storage-and-workspace.zh.md)；环境与按 id 归属：[会话环境决策](../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.zh.md)；引导与 GUI 顺序：[Workspace UI 产品流程 Agent Note](../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md)。

源码：[`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## 标识

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never a directory: the
 * record names no directory of its own, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` 是[品牌化 id](core.zh.md#branded-ids)。工作区没有路径标识：多个工作区可以让各自的会话从同一个目录开始。`realpathNormalize`（`fs.realpath`；尾部斜杠、`..` 与符号链接全部解析）是环境存储的每个资源路径和每次按路径查找所用的唯一规范。

## 已保存环境

已保存环境记录一个工作区的会话在哪里工作：一组有序的资源，并有自己的 id，第一个资源是主目录，工作区的新会话从这里开始。资源是某台主机上的一个目录；资源都在本机，记录里不存主机。每个工作区恰好拥有一个环境，即它的默认环境，由工作区的 `defaultEnvironmentId` 指明。这种一对一的归属由注册表的代码保证，不靠共用的键：它随每个工作区新建一个环境，也随工作区一起删除它，并且没有让两个工作区共用环境、让工作区改为指向另一个环境，或者单独创建、删除、列出环境的操作。跟随某个环境的会话在自己的日志里按 id 写明这个环境；目录留在这条记录里。

```ts type-equiv
/** Identifies one environment. A generated uuid; a Session log stores it as a plain string. */
type EnvironmentId = Branded<'EnvironmentId'>
```

```ts type-equiv
/**
 * A directory of an environment. Every directory is on this machine, and
 * the record stores no host.
 */
interface DirectoryResource {
  /** Discriminant of a directory among the kinds of {@link EnvironmentResource}. */
  readonly kind: 'dir'
  /** Physical absolute directory: the `fs.realpath` of the path given when the resource was added. */
  readonly path: string
}
```

```ts type-equiv
/**
 * One resource of an environment, a union discriminated by `kind`. The only
 * kind is a directory; a further kind joins the union as a member with its
 * own `kind` and members, and stored directory records keep their meaning.
 */
type EnvironmentResource = DirectoryResource
```

```ts type-equiv
/**
 * One environment: an ordered list of resources. Exactly one workspace
 * names it as its default environment; the registry creates it with that
 * workspace and deletes it with that workspace. A Session that follows it
 * names it by id in its own log and reads its directories from the
 * registry. The value is an immutable snapshot; a write returns the next
 * one.
 */
interface Environment {
  /** Stable record id (generated uuid). */
  readonly id: EnvironmentId

  /**
   * The resources, at least one. The first is the main directory, where a
   * new Session starts; a later change of the order moves no existing
   * Session. Directories may contain each other.
   */
  readonly resources: readonly [EnvironmentResource, ...EnvironmentResource[]]

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable change (create counts as one). */
  readonly updatedAt: string
}
```

`ctx.workspaceRegistry.environments` 是环境的存储入口：`get` 和 `require` 按 id 读取环境，`mainDirectory` 读取它的会话起始的目录，`setResources` 替换它的资源，没有创建、删除或列出环境的操作。它的写入在注册表的操作队列中运行，所以写入前的检查和写入本身不会与工作区的创建或删除交错。

```ts type-equiv
/**
 * The environments of the registry (`ctx.workspaceRegistry.environments`).
 * Reads are synchronous; a write resolves after durability and is ordered
 * with the registry's workspace writes.
 */
interface EnvironmentStore {
  /**
   * Look up an environment by id.
   * @param id - Environment id.
   * @returns the current snapshot, or `undefined` when no record has the id.
   */
  get(id: EnvironmentId): Environment | undefined

  /**
   * Read an environment that must exist, such as the default environment of a workspace.
   * @param id - Environment id.
   * @returns the current snapshot.
   * @throws `EnvironmentUnknownError` when no record has the id.
   */
  require(id: EnvironmentId): Environment

  /**
   * Read the main directory of an environment: the directory a new Session
   * that follows it starts in. For where a workspace starts its Sessions,
   * pass its `defaultEnvironmentId`. Readers that need this directory call this
   * method and do not interpret the order of `resources` themselves.
   * @param id - Environment id.
   * @returns the physical absolute path of the main directory.
   * @throws `EnvironmentUnknownError` when no record has the id.
   */
  mainDirectory(id: EnvironmentId): string

  /**
   * Replace the resource list of an environment. The write changes no
   * Session log: one that follows the environment takes the new directories
   * when its next turn starts. A directory the record already stores keeps
   * its stored path without a filesystem check, so a list that still names a
   * deleted directory stays valid; any other directory is resolved through
   * `fs.realpath` and stored as that physical path, because the sandbox
   * refuses a write root that passes through a symlink.
   * @param id - Environment to change.
   * @param resources - The complete new list, the main directory first. The `path` of a directory may be any
   *   fully qualified spelling of it.
   * @returns the stored environment after the change.
   * @throws `EnvironmentUnknownError` when no record has the id.
   * @throws `EnvironmentResourcesInvalidError` when the list is empty, repeats a directory, or names a new entry
   *   that is not an existing directory. Nothing is written.
   */
  setResources(id: EnvironmentId, resources: readonly EnvironmentResource[]): Promise<Environment>

  /**
   * Report which of the given resources are unavailable on this Host now: a
   * directory whose path does not resolve to an existing directory, by the
   * rule {@link setResources} applies to a new entry. The check reads the
   * filesystem alone and no record, so it also answers for a list that is
   * not stored. A stored directory can be among them, because a write does
   * not check the directories a record already holds.
   * @param resources - Resources to check.
   * @returns the unavailable ones, in the given order.
   */
  unavailable(resources: readonly EnvironmentResource[]): Promise<EnvironmentResource[]>
}
```

资源以物理路径存储，因为沙箱拒绝经由符号链接到达的可写根。id 没有对应记录时，`get` 返回 `undefined`，`require` 和 `mainDirectory` 抛出 `EnvironmentUnknownError`（错误码 `ENVIRONMENT_UNKNOWN`），`setResources` 以同一个错误拒绝。列表为空、目录重复，或者新条目不是现存目录时，`setResources` 以 `EnvironmentResourcesInvalidError`（错误码 `ENVIRONMENT_RESOURCES_INVALID`）拒绝；被拒绝的调用不写入任何内容。环境的改动不写任何会话：[会话环境插件](../../packages/session/session-environment/README.zh.md)在每个跟随它的会话下一轮开始时取用环境的目录，并且在给会话授权目录时去掉已经不存在的目录。

## 工作区实体

消费方只看到 `Workspace` 接口；实现保持包内私有。

```ts type-equiv
/**
 * One workspace: a stable id, a display title, an ordered account of
 * Sessions, and the default environment new Sessions of the group start in. The
 * record names no directory: a Session belongs to the workspace that accounts
 * its id, whatever directory it works in. Consumers only see this interface;
 * the implementation stays private.
 */
interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Identity of the default environment: the one this workspace owns and its
   * new Sessions follow. It always names a stored environment, which
   * `environments.require` reads; `environments.mainDirectory` gives the
   * directory a new Session of this workspace starts in.
   */
  readonly defaultEnvironmentId: EnvironmentId

  /**
   * Display title. Defaults to the final path segment of the directory the workspace was created for, or a
   * filesystem root's own spelling; duplicates are allowed.
   */
  readonly title: string

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Accounted Sessions in manually owned order: a new Session is prepended at
   * attach, explicit reordering goes through `insertSessionBefore`, and
   * activity never reorders. The durable account is filtered synchronously:
   * an id whose Session header the registry has not indexed is never
   * returned, and a subsequent mutation prunes it. A Session's directory
   * decides nothing here.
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
   * Prepend a session to this workspace's account. An already accounted id
   * resolves without writing, aside from the durable filtered-candidate prune
   * every accepted mutation performs. A new id must name a live or persisted
   * Session that no other workspace accounts; an unknown id and an id another
   * workspace accounts reject without writing. The Session's directory is not
   * compared with anything.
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
}
```

所有权的真源是记录中有序的 `sessionIds`，绝不从会话的目录派生。`attachSession` 接受任何已存储或实时的会话，拒绝未知 id，并以 `WorkspaceSessionOwnedError` 拒绝已被另一个工作区记账的 id；`sessionIds` 列出注册表已索引其 header 的记账 id。失败的写入会拒绝（`insertSessionBefore` 的账本错误以 `WorkspaceMoveInvalidError` 拒绝，存储失败以普通错误拒绝）；每次被接受的变更都盖上 `updatedAt` 时间戳，并持久修剪没有已索引 header 的记账 id。`defaultEnvironmentId` 总是指向一个已存储的环境，`ctx.workspaceRegistry.environments.require(workspace.defaultEnvironmentId)` 读取它，它的第一个资源就是工作区的主目录：注册表先存工作区的环境、再存工作区记录，删除时先删工作区记录、再删环境，并在启动时遇到指向不存在的环境的工作区，或者与另一个工作区指向同一个环境的工作区，就报错。

## 注册表：`ctx.workspaceRegistry`

`WorkspaceRegistry`（[签名](#ctxworkspaceregistry--workspaceregistry)）拥有注册与解析。`create(path, title?)` 要求完全限定路径并将其规范化，拒绝不存在的路径（原样传出原始 `ENOENT`）或非目录；注册表顺序中已有工作区的默认环境以该目录为主目录时，原样返回其中第一个。否则以新生成的 id 存储一个只含该目录这一个资源的新环境，再创建一条用 `defaultEnvironmentId` 指向它、标题为 `title ?? defaultWorkspaceTitle(path)` 的记录并前插到持久的注册表顺序中（工作区可以共享同一显示标题，没有最终路径段时使用根路径拼写）。两个工作区可以有相同的主目录，因为 `environments.setResources` 接受任何现存目录作为第一个资源。`get(id)`、有序的 `list()` 和 `resolveBySession(sessionId)` 是同步缓存读取；`resolveByPath(path)` 应用同一套完全限定 realpath 规范但不创建，返回注册表顺序中第一个默认环境以该目录为主目录的工作区；`findByMainDirectory(path)` 按注册表顺序返回所有这样的工作区。`delete(id)` 移除注册记录、顺序条目、会话账本和工作区的默认环境——目录、用户文件、实时会话和已持久化日志一概不动，因此这些会话变为 Ungrouped（[参考](../../packages/workspace/workspace/README.zh.md)），跟随过该环境的会话保留自己的目录和日志里的这条记录，此后没有其余目录；未知 id 返回 `false`。create 与 delete 会在各自的写入可能分叉之前先持久写入一个待定变更标记：创建随后依次写入环境记录、工作区记录和注册表顺序，某次写入失败时两条记录都会回滚；删除先移除工作区记录，再移除它的环境。启动时恰好解决被标记的那次变更——通过删除被标记 id 的工作区记录，再删除所有没有工作区记录指向的环境记录：这会补完被中断的 delete，并回滚被中断的 create（注册可以重建，因此回滚是安全方向）——而没有标记的顺序/表不一致则作为损坏大声失败，工作区指向不存在的环境、两个工作区指向同一个环境时也一样。

会话的 cwd 在创建时由创建者赋予，而不是由本注册表赋予——API 网关从所选工作区默认环境的主目录解析新会话的 cwd（回退到显式或默认 cwd），先创建会话使 cwd 落入其不可变的 [`SessionHeader`](persistence.zh.md#sessionheader--metadata-beside-the-log)，再调用 `attachSession`，后者只记账 id，不比较目录。会话之后跟随哪个环境，由[会话环境插件](../../packages/session/session-environment/README.zh.md)在会话下一轮的第一步记在会话自己的日志里。启动时，注册表先把存储域版本 2 的每条记录（那时工作区拥有一个目录）改写成一个只有一个资源的新环境，加一条用 `defaultEnvironmentId` 指向它、不含目录的工作区记录；第一次写入把存储域标记为版本 3，停在两次写入之间的改写会在下次启动时把两次写入都重做一遍。随后注册表删除所有没有工作区记录指向的环境记录；只有中途停下的创建、删除、版本 2 改写或历史引导会留下这样的记录。首次成功启动时，注册表仅凭已持久化的 header（`id`、`cwd`、`createdAt`——绝不读事件正文）引导历史：把 cwd 能解析为目录的会话按目录分组，每个目录一个工作区，最新的排在最前，每个新工作区都带一个只含该目录这一个资源的新环境；「已初始化」标记最后写入，因此被中断的引导可以安全续跑。引导只发生这一次，也是注册表唯一解析会话目录的地方：没有 cwd 的历史遗留会话保持 Ungrouped，此后创建的会话只能通过 `attachSession` 加入工作区。

## 默认工作区初始化

控制器的 `initializeDefault` 不接受请求参数：它拥有固定目录名 `default-workspace`，解析 Documents 位置，并请求注册表执行一次初始化。注册表接收目录解析器，以所请求目录（而非规范路径）的最后一段作为初始标题，并将登记与持久化身份一起提交。语言不会传到 Host——浏览器消费方通过控制器的 `workspaceDisplayTitle` 为仍保留该自动标题的工作区加标签，因此只有屏幕上的名称跟随读者语言。[首次使用行为与配置](../../packages/api/workspace-controller/README.zh.md#first-use-workspace)说明复用和失败处理。

## 经 Remote 访问环境

控制器的[传输类型](../../packages/api/workspace-controller/src/types.ts)把环境作为独立的集合投影给 Client。`WorkspaceView.defaultEnvironmentId` 指明工作区拥有的环境，与 `path` 并列，`path` 是该环境的主目录。`EnvironmentView` 携带 `environmentId`、`resources`、`createdAt` 和 `updatedAt`；每个资源就是注册表存储的 `EnvironmentResource`，带有 `kind` 和物理路径 `path`，第一个资源是主目录。`WorkspaceBaseline.environments` 按 `items` 的顺序列出其中每个工作区的默认环境。follow 流有两种环境增量：`environment` 携带一个 `EnvironmentView`，`environmentRemoved` 携带被删除环境的 `environmentId`。

`follow` 的调用方收到下发给它的那些工作区的默认环境：它的 baseline 和 `replace` 值只保留这些环境，`environment` 帧只在属于其中之一时放行。owner 收到每个工作区，因此收到每个环境。流的某一代第一次下发某个工作区时，该工作区的环境先于它的 `upsert` 到达。`environmentRemoved` 帧只携带 id，发给所有调用方。

`updateEnvironment` 是环境唯一的 Remote 写入。`EnvironmentUpdateRequest`（`environmentId`、`resources`）经 `environments.setResources` 替换资源，返回 `EnvironmentValue`；写入携带的也是 `EnvironmentResource`，所以每项资源都写明 `kind`。控制器把 `EnvironmentUnknownError` 映射为 `workspace/environment-not-found`，把 `EnvironmentResourcesInvalidError` 映射为 `workspace/environment-resources-invalid`，后者的 details 原样带回请求的 `resources`。请求不指明工作区，所以 Host 在 `global` 资源上判定访问权限。在 Client 一侧，`ctx.workspaces.environments` 是已下发环境的可观察源，独立于 `WorkspaceSnapshot`，通过 `defaultEnvironmentId` 与工作区行关联；`ctx.workspaces.updateEnvironment(environmentId, resources)` 执行这次写入，失败时以携带 Host 失败信息的 `WorkspaceCommandError` 拒绝。`checkResources` 回答一份列表里哪些资源现在被 `environments.unavailable` 报告为不可用：`EnvironmentResourcesCheckRequest`（`resources`）返回 `EnvironmentResourcesCheckValue`（`unavailable`），列表是否已存储都可以，Host 同样在 `global` 资源上判定它。配置了 `installationDirectory` 后，`updateEnvironment` 会以 `workspace/installation-directory` 拒绝新加入其内目录的列表，直到请求带上 `acceptInstallationDirectory`；`checkResources` 还会把被检查目录中位于其内的那些作为 `insideInstallationDirectory` 返回。`ctx.workspaces.checkResources(resources)` 把每个被检查路径的答案记录到可观察源 `ctx.workspaces.unavailableDirectories`。帧的顺序和 Client 模型的合并规则见[控制器包](../../packages/api/workspace-controller/README.zh.md#environments)。

## 会话置顶

控制器的[传输类型](../../packages/api/workspace-controller/src/types.ts)定义了 `WorkspacePinSessionRequest` 和 `WorkspaceUnpinSessionRequest`，两者都携带一个 `sessionId`。两个操作都返回 `WorkspacePinValue`：完整的会话 id 数组 `pinnedSessionIds`，最近置顶的会话排在前面。置顶要求会话已知且未归档；对未置顶的 id 取消置顶会成功，且不改变集合。归档在同一次持久化写入中移除该会话的置顶，取消归档不会恢复置顶。

## 归档准入

归档是一个注册表全局的持久化集合，注册表拒绝把正在运行的工作藏在它后面。这条规则是本包声明并派发的两个宿主事件之上的能力接缝（[事件](#workspace-events)）：`workspace/session-activity`（waterfall）向已组合的提供方询问某会话还有什么在跑，`workspace/session-stop`（parallel）请它们停止这些工作，并释放为该会话持有的资源。每个提供方像任何监听器一样在根上注册，因此本包不认识 agent、job 或 schedule 的词汇；各族是一个可合并扩展的 map 的键。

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
2. **停止。** 归档的停止事件 `workspace/session-stop`（parallel）以全部成员派发一次。每个提供方停止成员的工作，其中 Subagent 运行时 dispose 成员的子代理激活；集合中每个 live Agent 的持有方 dispose 它，从而停止回合、取消所属后台工作并关闭写句柄。清理时需要自身数据或会话日志的所有者在此时记下。注册表最多等待 `deleteReleaseTimeoutMs`（默认 3000）；超时会以 `WorkspaceSessionReleaseTimeoutError` 使删除失败且不改变注册表状态，监听器在后台继续。
3. **预留。** 注册表为每个成员取得[删除预留](persistence.zh.md#session-deletion)，并持有到移除结束。仍被其他进程占用的成员（包括本进程未能释放或释放后又恢复的成员）会抛出 `SessionAlreadyOwnedError`；已经取得的预留被释放，删除失败且不写注册表状态。
4. **移除。** 每个预留删除自己的已存储历史，后代优先，因此某个子会话删除失败时 root 仍是重试入口。
5. **注册表更新。** 在注册表写队列中，无论移除成功还是失败都执行：不再存在的成员离开 header 索引、所有 Workspace 记账以及归档和置顶集合；仍然存在的成员保留注册表状态。有成员存活时，调用以 `WorkspaceSessionDeleteFailedError` 拒绝，其 `remainingSessionIds` 列出存活的成员。
6. **通告。** 注册表更新之后，以已经删除的成员派发一次 `workspace/session-deleted`（parallel），且不等待它。所有者删除这些成员的数据；监听器失败由注册表记日志。没有删除任何成员的删除（包括在第 2 或第 3 步被拒绝的）不派发通告；之后删除存活成员的重试会在那时通告它们。

第 2 步的监听器失败只记日志，不会使删除失败；没有释放的持有方会让第 3 步失败。删除不派发 `workspace/session-archived`，也不询问 `workspace/session-activity` 提供方：停止事件停止工作。被进程退出打断的删除不会恢复，也不派发通告，因此它的所有者清理不会执行；已删除会话的 Workspace 记账随后在读取时被过滤。删除失败时，已释放的 Agent 和已取消的工作不会撤销。[永久删除会话 Agent Note](../../.agents/notes/implemented/feature/2026-12-03-permanent-session-deletion.zh.md) 记录了被否决的方案。

## 消费方

[`dsh-workspace-controller`](../../packages/api/workspace-controller) 经 `ctx.workspaceRegistry` 向 GUI 客户端提供工作区 CRUD 和环境资源的写入，[`dsh-session-controller`](../../packages/api/session-controller) 执行上文「先建会话再 attach」的流程。[dsh-agent-instructions](../../packages/context/agent-instructions) 尽管名字如此，却**不是**消费方：它在 agent 自己的 cwd 下发现 AGENTS.md 风格的指令文件，从不触碰 `ctx.workspaceRegistry`——两者共用的这个词指的是用户的工作目录，而非本注册表的实体。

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
 * Create or idempotently resolve one Workspace over an existing directory. A directory inside the configured
 * installation directory that is not yet a Workspace is refused as `workspace/installation-directory` unless the
 * request accepts it.
 * @param request - directory path to register, and whether a location inside the installation directory is accepted.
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
 * Rename one Workspace to a non-blank title, which other Workspaces may also hold.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

/**
 * Replace the resources of one saved environment with a complete list, the
 * main directory first. Each resource names its `kind`; a directory is the
 * only kind. An unknown environment is refused as
 * `workspace/environment-not-found`, and a list that is empty, repeats a
 * directory, or names a new entry that is not an existing directory as
 * `workspace/environment-resources-invalid`. A list that adds a directory
 * inside the configured installation directory is refused as
 * `workspace/installation-directory` unless the request accepts it.
 * @param request - environment identity, the complete new resource list, and whether an added directory inside
 * the installation directory is accepted.
 * @returns the stored environment after the change.
 */
@Remote('updateEnvironment') updateEnvironment(request: EnvironmentUpdateRequest): Promise<EnvironmentValue>

/**
 * Report which of the given resources are unavailable on this Host now: a
 * directory whose path does not resolve to an existing directory, by the
 * rule a write applies to a new entry. The list need not be stored, so a
 * caller can ask about the list a refused write named. The request names
 * no Workspace, so the Host decides access on the `global` resource. The
 * Host watches no directory: the answer describes the moment of the call.
 * With an installation directory configured, the answer also names the
 * checked directories inside it, so a surface can ask the person before it
 * adds one.
 * @param request - resources to check.
 * @returns the unavailable ones and, with an installation directory, the ones inside it, each in the given order.
 */
@Remote('checkResources') checkResources(request: EnvironmentResourcesCheckRequest): Promise<EnvironmentResourcesCheckValue>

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
 * When a delivered Workspace is no longer admitted at its next change, the
 * next change of its default environment, or the next order change, the
 * stream sends a `replace` frame with the complete filtered state instead
 * of a `remove`, because a Client never resurrects a removed Workspace; a
 * `remove` frame reports a deletion and reaches only a Client that received
 * that Workspace. A caller receives the default environments of the
 * Workspaces delivered to it, in the baseline and in `replace` values, and
 * an `environment` frame only for those it may still follow, so an
 * environment changed after its Workspace was withdrawn from the caller is
 * not sent; the owner is delivered every Workspace. The default environment
 * of a Workspace this generation delivers for the first time precedes that
 * Workspace's `upsert`, as stored when the Workspace change was committed.
 * An `environmentRemoved` frame carries the id alone and reaches every
 * caller, also one that never received the environment.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote file reads, conditional writes, and workspace directory observations over local or remote execution hosts.

```ts cordis-catalog
/**
 * Resolve the authorized scope other Host services use to open files of one Session.
 * @param sessionId - Session identity.
 * @param signal - cancellation for cold-Session reads.
 * @returns the authorized scope, or undefined when no live or stored Session has that identity.
 */
scopeOf(sessionId: SessionId, signal?: AbortSignal): Promise<WorkspaceFileScope | undefined>

/**
 * Read one page of lines from a UTF-8 file readable by the authorized host's filesystem.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param range - the line window; omitted fields take the page defaults.
 * @param signal - caller cancellation.
 * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
 */
@Remote async read( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, range: WorkspaceFileRange, signal: AbortSignal, ): Promise<WorkspaceFileText>

/**
 * Read a complete regular file or one byte range without text decoding.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path, or path relative to `options.baseFile`'s directory.
 * @param options - optional absolute `baseFile` and byte range; without a range the complete-file cap applies.
 * @param signal - caller cancellation.
 * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
 */
@Remote async readBytes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, options: WorkspaceByteReadOptions, signal: AbortSignal, ): Promise<WorkspaceFileBytes>

/**
 * Read one regular file's complete bytes on the host authorized for `location.hostId`, chunking
 * remote reads to fit the exec-host message limit and rejecting mid-read changes with
 * `workspace-file/changed`. Host services such as Office conversion use this instead of the
 * Remote methods, whose wire caps bound a single response.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param maxBytes - inclusive byte cap; exceeding it rejects with `workspace-file/too-large`.
 * @param signal - cancels the active read and prevents subsequent range requests.
 * @returns the file's absolute path, version at the preceding stat, and complete bytes.
 */
async readFileBytes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, maxBytes: number, signal: AbortSignal, ): Promise<{ readonly absolutePath: string; readonly version: string; readonly data: Uint8Array }>

/**
 * Atomically create or replace one regular file with exact bytes. A `create` write takes place only while nothing
 * exists at the path, and a `replace` write only while the file still has `options.baseVersion`; otherwise it fails
 * with `workspace-file/conflict` and leaves the disk unchanged. Directories, symlinks, and content above
 * `maxFileBytes` are refused. The Session's sandbox mode confines its Agent, not the user, so it does not apply here.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param data - canonical base64 encoding of the complete new content.
 * @param options - whether to create a missing file or replace `baseVersion`.
 * @param signal - caller cancellation.
 * @returns the written file's absolute path, version, and byte size.
 */
@Remote async writeBytes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, data: string, options: WorkspaceByteWriteOptions, signal: AbortSignal, ): Promise<WorkspaceFileStat>

/**
 * Report one regular file's identity, version, and size without its content.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute file path.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, current version, and byte size.
 */
@Remote async stat( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal, ): Promise<WorkspaceFileStat>

/**
 * Watch one file or a directory's direct entries on an authorized host.
 * Files use the backend's read authority; a directory passes the same workspace containment check as `list`.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute path; Host metadata determines whether it is a file or directory.
 * @param signal - generation cancellation.
 * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
 * @throws RemoteError when watching is unavailable, the host is not authorized, the path is not absolute,
 *   or a directory neither resolves inside an authorized root nor descends from one.
 */
@Remote({ mode: 'stream' }) async *changes( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal, ): AsyncIterable<WorkspaceFileWatchFrame>

/**
 * List the direct children of one directory confined to the Session's authorized roots on
 * `location.hostId`: one that resolves inside an authorized root, or one whose path, as the
 * backend spells it before following links, descends from a root by child names through a link
 * that resolves outside it.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute directory path.
 * @param signal - caller cancellation.
 * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
 */
@Remote async list( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, signal: AbortSignal, ): Promise<WorkspaceDirectoryListing>

/**
 * Search files and their inferred ancestor directories inside an authorized directory
 * with ripgrep, locally or on the authorized execution host.
 * @param workspaceFileScope - authorized Session roots resolved at the lookup gate.
 * @param location - target host and absolute directory path confined to an authorized root.
 * @param request - the query, literal exclusions, and hidden/ignore switches.
 * @param signal - caller cancellation, forwarded to the subprocess or exec host; rejection preserves its reason.
 * @returns matches capped by search.maxResults; incomplete marks excess rg files or exit 2.
 */
@Remote async search( workspaceFileScope: WorkspaceFileScope, location: WorkspaceLocation, request: WorkspaceFileSearchRequest, signal: AbortSignal, ): Promise<WorkspaceFileSearchResult>
```

Types: [SessionId](core.zh.md)

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, gives every version 2 record a default environment, indexes the stored Session headers, and completes the one-time history bootstrap before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

```ts cordis-catalog
/**
 * Create a workspace for an existing directory, or return the first one in
 * registry order whose default environment has that directory as its main
 * directory. The fully qualified path is canonicalized through
 * `fs.realpath`; a relative, nonexistent, or non-directory path rejects. A
 * returned existing workspace keeps its title. A new workspace gets a new
 * environment of its own whose only resource is the directory, and is
 * prepended to the durable registry order.
 * @param path - Existing directory new Sessions start in, in a fully qualified path spelling.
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
 * symlink at that path does not retitle the Workspace after its target. The
 * directory becomes the only resource of the Workspace's default environment.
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
 * header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

/**
 * Delete one workspace registration and its environment while retaining
 * every directory and every session log. A Session that followed the
 * environment keeps its own directory and the record in its log, and has
 * no other directory from then on. The durable order is updated before
 * the table deletion; a failed table write restores the prior order and
 * keeps the entity published. Unknown ids are an idempotent no-op for
 * domain callers.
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
 * deletion. The registry dispatches `workspace/session-stop` for the whole
 * set, waits up to `deleteReleaseTimeoutMs`, and then takes each member's
 * write lock; a stop that does not finish in time or a member still owned
 * by another process refuses the deletion before any state changes. With
 * every lock held it runs the optional precondition, which can end the
 * deletion without removing anything, then removes the stored history,
 * descendants first. It then checks which members are gone and removes
 * those from the header index, their Workspace accounts, and the archive
 * and pin sets; members that still exist keep their registry state.
 * `workspace/session-deleted` announces the gone members, which is a
 * subset of the set when some member survives. The registry writes no state while
 * the deletion runs, so admission is not blocked, and a crash mid-deletion
 * is not recovered. The deletion dispatches no `workspace/session-archived`
 * and asks no `workspace/session-activity` provider.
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
 * Find the workspace new Sessions in a directory belong to, without creating
 * or mutating anything. A missing path rejects during `realpath`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the first workspace in registry order whose default environment has the canonical path as its
 *   main directory, or `undefined` when none has.
 */
async resolveByPath(path: string): Promise<Workspace | undefined>

/**
 * Find every workspace that starts in a directory, without creating or mutating anything. Several
 * workspaces may start in one directory, so a caller that needs exactly one decides what several mean.
 * A missing path rejects during `realpath`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @returns the workspaces, in registry order, whose default environment has the canonical path as its
 *   main directory; empty when none has.
 */
async findByMainDirectory(path: string): Promise<readonly Workspace[]>

/**
 * Find the workspace that accounts a Session, without persistence reads.
 * @param sessionId - Session id.
 * @returns the owning workspace, or `undefined` when no workspace accounts the id.
 */
resolveBySession(sessionId: SessionId): Workspace | undefined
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

<a id="workspacesession-deleted--parallel"></a>

#### `workspace/session-deleted` — parallel

Announce the members of a permanent deletion that are gone from session persistence and from the registry, so owners remove their data about them. Dispatched once per deletion with that subset; not dispatched when no member is gone, including a deletion refused before removal. A deletion interrupted by a process exit announces nothing. The registry does not await listeners; a rejection is logged.

```ts cordis-catalog
/**
 * Announce the members of a permanent deletion that are gone from session
 * persistence and from the registry, so owners remove their data about
 * them. Dispatched once per deletion with that subset; not dispatched when
 * no member is gone, including a deletion refused before removal. A
 * deletion interrupted by a process exit announces nothing. The registry
 * does not await listeners; a rejection is logged.
 * @param request - the deleted Sessions.
 * @mode parallel
 */
'workspace/session-deleted'(request: SessionDeletionRequest): Promise<void> | void
```

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="workspacesession-stop--parallel"></a>

#### `workspace/session-stop` — parallel

Stop the work of Sessions and release their holders. Dispatched for the Session that an archive with `stopActivity` made durable, and for every member of a permanent deletion before any write lock is taken; a listener handles both the same way. Each provider stops its own families: cancelling a turn, disposing subagent descendants, killing owned jobs, or removing active schedules. A holder of an Agent for a Session disposes it, which closes the write handle, and an owner that needs a Session's log for later clean-up reads it now. An archive logs a rejection without undoing the archive and does not bound the wait; a deletion waits up to `deleteReleaseTimeoutMs`, logs a rejection, and fails when a holder is still open.

```ts cordis-catalog
/**
 * Stop the work of Sessions and release their holders. Dispatched for the
 * Session that an archive with `stopActivity` made durable, and for every
 * member of a permanent deletion before any write lock is taken; a
 * listener handles both the same way. Each provider stops its own
 * families: cancelling a turn, disposing subagent descendants, killing
 * owned jobs, or removing active schedules. A holder of an Agent for a
 * Session disposes it, which closes the write handle, and an owner that
 * needs a Session's log for later clean-up reads it now. An archive logs
 * a rejection without undoing the archive and does not bound the wait; a
 * deletion waits up to `deleteReleaseTimeoutMs`, logs a rejection, and
 * fails when a holder is still open.
 * @param request - the Sessions to stop.
 * @mode parallel
 */
'workspace/session-stop'(request: SessionStopRequest): Promise<void> | void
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
