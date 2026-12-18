# 工作目录

[English](working-directory.md) | 中文

Session 的当前目录由 [`dsh-working-directory`](../../packages/session/working-directory/README.zh.md) 拥有。不可变 header 标识原始项目；`workspace-root/change` 记录后续目录相关操作所用目录的每次移动。生成的[持久化目录](../persistence-catalog.zh.md) 拥有事件声明。

## 目录选择

`ctx.workingDirectory.get(session)` 读取日志中的值。`ensure(agent)` 验证它，并在目录消失时恢复原始项目；恢复会保留 Session 所选的执行主机。`set(agent, path, signal?, host?)` 验证并记录由 Host 操作选定的移动，例如创建工作树、forge 面板或 SDK 请求，以及该操作同时选定的执行主机。`setHost(agent, host, signal?)` 只记录选择，并保持目录不变。二者都按原样记录主机，不检查该主机是否已注册，也不检查 Session 是否可以使用它；模型没有可以移动目录的工具。同一个 Session 的 `ensure`、`set` 和 `setHost` 按调用顺序逐个运行，每个操作都经过 `working-directory/access`，其请求指明这次访问将选择的执行主机，因此监听器可以拒绝这次访问。header 没有目录的 Session 使用配置的运行时回退目录；回退目录不可用时返回错误。

`get` 是读取 Session 目录的唯一接口：相对路径从它解析，跟随 Session 检出的一切也以它为工作区根。服务记录的每次变更都是 `workspace-root/change`，而服务是该事件唯一的写入方。写于模型还能移动目录时期的日志含有 `working-directory/change` 事件，现在没有写入方。服务忽略它们：这样的 Session 在原始项目中恢复，或在最近一条 `workspace-root/change` 的目录中恢复。

`host(session)` 读取最近一条 `workspace-root/change` 选定的执行宿主，调用在本地宿主上运行时为空；该记录选择的是检出目录，而不是目录。需要与 Agent 的工具调用触及同一批文件的插件（例如项目指令与 skill 发现）由它取得该检出目录。宿主级文件（如用户全局指令链与已安装 skill）留在本地宿主上，但在 `ctx.execHostPolicy` 报告模型无法切换宿主期间，所选宿主家目录中的文件会加入或取代它们。

变更仅影响一个 Session。相对路径文件系统操作、新启动的进程、指令发现、技能和文件补全使用当前目录。沙箱 `workspace-write` 边界、文件树与目录列举以及变更摘要也跟随它。已有终端和持久 shell 保留自己的目录。项目归属继续绑定原始项目。

## 模型上下文

[`dsh-working-directory-context`](../../packages/context/working-directory-context/README.zh.md) 在每次组装提示词之前通过 `ensure` 验证目录。默认情况下，即使关闭可选运行时上下文，模型仍会在用户上下文快照中看到目录。预设可以将目录标记为可选，让它随可选运行时上下文一起省略。当 `ctx.execHostPolicy` 报告模型无法切换宿主且 Session 已选定执行宿主时，快照改为给出该宿主的目录。已提交的目录变更会尝试通过普通 Agent 收件箱排入通知，提交后 Session 的工具调用仍在执行宿主上运行时除外，而只改变宿主选择的变更不排入通知；取消或销毁可能丢弃尚未进入请求的通知。即使快照省略了目录，目录事件也会保留。目录上下文不进入系统提示词。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

One owner for each Session's directory and its model-visible changes.

A Session works in one directory. Relative paths resolve from it, and it is the workspace root that the write boundary, file views, and discovery follow. Only Host operations move it, through set or the recovery of ensure. The `working-directory/change` events of a log written while the model could move the directory do not move it. The service also records the execution host a Session's tool calls run on, which set and setHost select.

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
 * Validate the current directory and restore the original project when it disappeared.
 * @param agent - live or unpublished Agent owning the Session.
 * @param signal - cancellation for filesystem inspection.
 * @returns the existing directory; a recovery is committed before fulfillment in one event, which keeps the
 *   execution host the Session selected. A recovery on an execution host queues no notice, because the notice
 *   would report local directories the Session's tool calls do not use. A notice failure is warned without
 *   reverting the committed state.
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
 * @param host - execution host the Session's following tool calls target, recorded as given in the
 *   same `workspace-root/change` as the directory; `null` selects the local host. When omitted, a move
 *   selects the local host and a request for the current directory keeps the selection. The service
 *   checks neither that the host is registered nor that the Session may use it; the caller decides
 *   both. The value applies when the call commits, in call order with the Session's other {@link set},
 *   {@link setHost}, and {@link ensure} calls.
 * @returns the canonical absolute directory, committed before fulfillment. A request that changes
 * neither the directory nor the selection records nothing. One that changes only the selection queues no
 * notice, and neither does a move whose commit leaves the Session's tool calls on an execution host.
 * A notice failure logs a warning and leaves the committed directory available to subsequent requests.
 * @throws {@link WorkingDirectoryError} `WORKING_DIRECTORY_INVALID` for an empty path and
 *   `WORKING_DIRECTORY_NOT_FOUND` when the path is not an existing directory, or the rejection of a
 *   `working-directory/access` listener.
 */
set(agent: Agent, path: string, signal?: AbortSignal, host?: WorkingDirectoryHost | null): Promise<string>

/**
 * Select the machine that one Session's following tool calls run on, and keep its directory. The call is ordered
 * with {@link set} and {@link ensure} of the same Session, reads no file, and queues no notice. It fulfills once
 * the selection is committed in a `workspace-root/change` that carries the Session's directory as recorded; a
 * selection equal to the recorded one records nothing. The call must not be made from a `working-directory/access`
 * listener of the same Session, where it would wait for the access it runs in.
 * @param agent - live or unpublished Agent owning the Session.
 * @param host - execution host the Session's following tool calls target, or `null` for the local host. It is
 *   recorded as given: the service checks neither that the host is registered nor that the Session may use it,
 *   so the caller decides both.
 * @param signal - cancellation before the durable change.
 * @throws the rejection of a `working-directory/access` listener; the reason of `signal` when it aborts before
 *   the change; {@link WorkingDirectoryError} `WORKING_DIRECTORY_UNAVAILABLE` when the service is disposed; or the
 *   inactive-context error of an Agent that was disposed.
 */
async setHost(agent: Agent, host: WorkingDirectoryHost | null, signal?: AbortSignal): Promise<void>
```

Types: [Agent](core.zh.md) · [Session](session.zh.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)

<a id="working-directory-events"></a>

### `working-directory/*` events

<a id="working-directoryaccess--waterfall"></a>

#### `working-directory/access` — waterfall

Coordinate directory validation and publication with a resource operation on the directory, such as a checkout being removed, and let a listener refuse the execution host an access would select. A listener that must wait awaits that operation, then calls `next()`; every other listener calls `next()` at once. A rejection fails this access and leaves the recorded directory and the selected execution host unchanged; it is not a fallback.

```ts cordis-catalog
/**
 * Coordinate directory validation and publication with a resource operation
 * on the directory, such as a checkout being removed, and let a listener
 * refuse the execution host an access would select. A listener that must
 * wait awaits that operation, then calls `next()`; every other listener
 * calls `next()` at once. A rejection fails this access and leaves the
 * recorded directory and the selected execution host unchanged; it is not
 * a fallback.
 * @param request - owner, requested path (null validates the current directory), the access's cancellation, and
 *   the execution host the access would select.
 * @param next - perform validation and commit.
 * @mode waterfall
 */
'working-directory/access'( request: { agent: Agent path: string | null signal: AbortSignal /** * Execution host the access would select for the Session's following tool calls: `null` for the local * machine, and absent when the access names none. */ host?: WorkingDirectoryHost | null }, next: () => Promise<string>, ): Promise<string>
```

Types: [Agent](core.zh.md) · [Session](session.zh.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
