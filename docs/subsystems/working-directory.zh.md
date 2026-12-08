# 工作目录

[English](working-directory.md) | 中文

Session 的当前目录由 [`dsh-working-directory`](../../packages/session/working-directory/README.zh.md) 拥有。不可变 header 标识原始项目；`workspace-root/change` 记录后续目录相关操作所用目录的每次移动。生成的[持久化目录](../persistence-catalog.zh.md) 拥有事件声明。

## 目录选择

`ctx.workingDirectory.get(session)` 读取日志中的值。`ensure(agent)` 验证它，并在目录消失时恢复原始项目。`set(agent, path)` 验证并记录由 Host 操作选定的移动，例如创建工作树、forge 面板或 SDK 请求；模型没有可以移动目录的工具。header 没有目录的 Session 使用配置的运行时回退目录；回退目录不可用时返回错误。

`get` 是读取 Session 目录的唯一接口：相对路径从它解析，跟随 Session 检出的一切也以它为工作区根。服务记录的每次变更都是 `workspace-root/change`。写于模型还能移动目录时期的日志含有 `working-directory/change` 事件，现在没有写入方。服务忽略它们：这样的 Session 在原始项目中恢复，或在最近一条 `workspace-root/change` 的目录中恢复，下一次请求的上下文会报告该目录。

`host(session)` 读取最近一条 `workspace-root/change` 选定的执行宿主，调用在本地宿主上运行时为空；该记录选择的是检出目录，而不是目录。需要与 Agent 的工具调用触及同一批文件的插件（例如项目指令与 skill 发现）由它取得该检出目录。把工具调用路由到执行宿主的插件通过 `describeHosts` 为它所在作用域及下级作用域中的 Agent 声明宿主视图，消费方通过 `hostView(agent)` 读取该视图。在 `single` 视图下，选中的执行宿主就是模型唯一的机器，因此这些插件会省略宿主级文件（如用户全局指令链与已安装 skill）。在 `named` 视图下，这些插件把宿主级文件留在本地宿主上，并标明每个指令路径和 skill 路径所在的宿主。没有声明时，这些插件保留宿主级文件，且不标明任何宿主。

```ts type-equiv
/**
 * How model context describes the execution host a Session selects, as the plugin that routes the Session's tool calls
 * there declares it with {@link WorkingDirectoryService.describeHosts}.
 */
type HostView =
  /**
   * The model cannot switch hosts: a selected execution host is its only machine. The working-directory context gives
   * that host's directory, and context from files only the local host holds, such as user-global instructions and
   * installed skills, is left out.
   */
  | { readonly kind: 'single' }
  /**
   * The model switches hosts: context from the local host's files stays while another host is selected, and
   * instruction and skill paths name their host, an execution host by its handle and the local host by `local`.
   */
  | { readonly kind: 'named'; readonly local: string }
```

变更仅影响一个 Session。相对路径文件系统操作、新启动的进程、指令发现、技能和文件补全使用当前目录。沙箱 `workspace-write` 边界、文件树与目录列举以及变更摘要也跟随它。已有终端和持久 shell 保留自己的目录。项目归属继续绑定原始项目。

## 模型上下文

初始值与后续当前值通过必需的用户上下文快照到达模型，即使可选运行时上下文被禁用也不例外。在 `single` 宿主视图下选中执行宿主时，该值是这个执行宿主上的目录。每次已提交变更都会尝试通过普通 Agent 收件箱排入通知；取消或销毁可能丢弃尚未进入请求的通知。目录事件仍然保留，下一次获准进入的请求会收到当前值。目录上下文不进入系统提示词。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

One owner for each Session's directory and its model-visible changes.

A Session works in one directory. Relative paths resolve from it, and it is the workspace root that the write boundary, file views, and discovery follow. Only Host operations move it, through set or the recovery of ensure. The `working-directory/change` events of a log written while the model could move the directory do not move it.

```ts cordis-catalog
/**
 * Read the committed directory without filesystem I/O: where relative paths resolve, and the workspace
 * root of everything that follows the Session's checkout.
 * @param session - Session whose directory is requested.
 * @returns the directory of the last Host move, the original project before any, or the deployment
 * default when none is recorded.
 */
get(session: Session): string

/**
 * Read the execution host the Session's last `workspace-root/change` selected, without I/O. Project
 * discovery that follows the Agent's tool calls reads its files there instead of in {@link get}.
 * @param session - Session whose selection is requested.
 * @returns the execution host handle and its absolute directory, or undefined while the local host is
 *   selected.
 */
host(session: Session): { readonly id: string; readonly cwd: string } | undefined

/**
 * Declare how model context describes the execution host a Session selects, for the plugin that routes the Session's
 * tool calls there. The declaration applies to the Agents of the calling scope and of the scopes below it without
 * their own. Without one, only project context follows {@link host}, and the rest of model context describes the
 * local host.
 * @param view - whether the selected host is the model's only machine or the model switches between named hosts.
 * @returns the effect disposer that withdraws the declaration.
 * @throws Error while the calling scope has a declaration in effect.
 */
describeHosts(view: HostView): () => void

/**
 * Read how model context describes a selected execution host to the Agents of one scope.
 * @param scope - an Agent, which is its own scope key, or another scope; omitted reads only the unscoped declaration.
 * @returns the view the nearest declaring scope declared, or undefined while none of them has a declaration.
 */
hostView(scope?: ScopeKey): HostView | undefined

/**
 * Validate the current directory and restore the original project when it disappeared.
 * @param agent - live or unpublished Agent owning the Session.
 * @param signal - cancellation for filesystem inspection.
 * @returns the existing directory; recovery is committed before fulfillment. A notice failure is
 * warned without reverting the committed state.
 * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_UNAVAILABLE` when the original project is also
 *   unavailable or the service is disposed, or the rejection of a `working-directory/access` listener.
 */
ensure(agent: Agent, signal?: AbortSignal): Promise<string>

/**
 * Move one Session's directory to `path`. Existing processes keep their directories. Callers are
 * Host operations that chose the directory; a model-supplied path would move the workspace-write
 * boundary with it.
 * @param agent - live or unpublished Agent owning the Session.
 * @param path - absolute path or a path relative to its current directory.
 * @param signal - cancellation before the durable change.
 * @returns the canonical absolute directory, committed before fulfillment.
 * A notice failure is warned; the next request still receives the committed directory.
 * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_INVALID` for an empty path and
 *   `WORKING_DIRECTORY_NOT_FOUND` when the path is not an existing directory, or the rejection of a
 *   `working-directory/access` listener.
 */
set(agent: Agent, path: string, signal?: AbortSignal): Promise<string>
```

Types: [Agent](core.zh.md) · [ScopeKey](scope.zh.md) · [Session](session.zh.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)

<a id="working-directory-events"></a>

### `working-directory/*` events

<a id="working-directoryaccess--waterfall"></a>

#### `working-directory/access` — waterfall

Coordinate directory validation and publication with a resource operation on the directory, such as a checkout being removed. A listener that must wait awaits that operation, then calls `next()`; every other listener calls `next()` at once. A rejection fails this access and leaves the recorded directory unchanged; it is not a fallback.

```ts cordis-catalog
/**
 * Coordinate directory validation and publication with a resource operation
 * on the directory, such as a checkout being removed. A listener that must
 * wait awaits that operation, then calls `next()`; every other listener
 * calls `next()` at once. A rejection fails this access and leaves the
 * recorded directory unchanged; it is not a fallback.
 * @param request - owner, requested path (null validates the current directory), and the access's cancellation.
 * @param next - perform validation and commit.
 * @mode waterfall
 */
'working-directory/access'( request: { agent: Agent; path: string | null; signal: AbortSignal }, next: () => Promise<string>, ): Promise<string>
```

Types: [Agent](core.zh.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
