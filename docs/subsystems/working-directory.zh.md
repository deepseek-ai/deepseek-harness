# 工作目录

[English](working-directory.md) | 中文

Session 的当前目录由 [`dsh-working-directory`](../../packages/session/working-directory/README.zh.md) 拥有。不可变 header 标识原始项目；`workspace-root/change` 记录后续目录相关操作所用目录的每次移动。生成的[持久化目录](../persistence-catalog.zh.md) 拥有事件声明。

## 目录选择

`ctx.workingDirectory.get(session)` 读取日志中的值。`ensure(agent)` 验证它，并在目录消失时恢复原始项目。`set(agent, path)` 验证并记录由 Host 操作选定的移动，例如创建工作树、forge 面板或 SDK 请求；模型没有可以移动目录的工具。header 没有目录的 Session 使用配置的运行时回退目录；回退目录不可用时返回错误。

`get` 是读取 Session 目录的唯一接口：相对路径从它解析，跟随 Session 检出的一切也以它为工作区根。服务记录的每次变更都是 `workspace-root/change`。写于模型还能移动目录时期的日志含有 `working-directory/change` 事件，现在没有写入方。服务忽略它们：这样的 Session 在原始项目中恢复，或在最近一条 `workspace-root/change` 的目录中恢复，下一次请求的上下文会报告该目录。

`environment(session)` 读取最后一条 `workspace-root/change` 选定的工具环境；调用在 host 上运行时没有返回值。这条记录选定的是一个检出，而不是目录。必须读取 Agent 工具调用所触及的同一批文件的插件（例如项目指令和技能发现）从它取得检出位置，而 host 级的文件（例如用户全局指令链和已安装技能）仍留在 host 上。`setEnvironment(session, selection)` 记录一次选择，并保留 Session 的目录。

变更仅影响一个 Session。相对路径文件系统操作、新启动的进程、指令发现、技能和文件补全使用当前目录。沙箱 `workspace-write` 边界、文件树与目录列举以及变更摘要也跟随它。已有终端和持久 shell 保留自己的目录。项目归属继续绑定原始项目。

## 一种事件，一个写入方

`workspace-root/change` 同时说明三件事：Session 的本机目录、它的调用所指向的工具环境，以及它跟随的已保存环境和从中抄来的其余目录。每条事件都是完整状态，所以最后一条就能回答这三件事。本服务是唯一的写入方：`set` 和 `ensure` 的恢复改变目录并选定本机工具环境，`setEnvironment` 改变工具环境，`setEnvProfile` 改变跟随的环境，每次写入都原样带上它不改的部分。

```ts type-equiv
/** The non-local tool environment a Session's following tool calls target, and the directory they run in there. */
interface WorkingDirectoryEnvironment {
  /** Handle of the execution environment. */
  readonly id: string
  /** Absolute directory in that environment. */
  readonly cwd: string
}
```

```ts type-equiv
/** The saved environment a Session follows, with the other directories the Session copied from it. */
interface WorkingDirectoryEnvProfile {
  /** Identity of the saved environment; the registry that stores environments owns its meaning. */
  readonly id: string
  /**
   * Absolute local directories of the environment besides the Session's own, as the environment listed them
   * when the Session last copied them. The list is complete: a directory absent from it left the environment.
   */
  readonly additionalRoots: readonly string[]
}
```

`envProfile(session)` 读取跟随的环境；没有该字段的事件表示不跟随任何环境。这条记录是关于 Session 的事实，不是权限：由[会话环境插件](../../packages/session/session-env-profile/README.zh.md)决定记录中的哪些目录可写，并通过 `registerOtherDirectory(session, directory)` 注册实际生效的目录，模型上下文据此列出它们。这些注册只存在于运行时，从不由日志恢复。fork 随复制的事件继承这条记录，子 Agent 在创建时得到父 Session 的记录。

## 模型上下文

初始值和之后的当前值以必需的用户上下文快照送达模型，即使可选的运行时上下文被关闭也是如此。这句话是 `Current working directory: "<path>".`；有插件为该 Session 注册了其余目录时，后面接着 `Other directories of this session: [...]`。每次提交的目录变更都会尝试通过普通的 Agent 收件箱排入一条通知；取消或销毁可能在请求准入之前丢弃通知。目录事件会保留，下一次准入的请求会收到当前值。其余目录的变化不排入通知：由下一次请求的快照带上。目录上下文从不进入系统提示词。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

One owner for each Session's directory and its model-visible changes.

A Session works in one directory. Relative paths resolve from it, and it is the workspace root that the write boundary, file views, and discovery follow. Only Host operations move it, through set or the recovery of ensure. The `working-directory/change` events of a log written while the model could move the directory do not move it. The service is the only writer of `workspace-root/change`: each of its writes changes one of the directory, the tool environment, and the followed saved environment, and repeats the other two as the Session's log last recorded them.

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
 * Read the tool environment the Session's last `workspace-root/change` selected, without I/O. Project
 * discovery that follows the Agent's tool calls reads its files there instead of in {@link get}.
 * @param session - Session whose selection is requested.
 * @returns the environment handle and its absolute directory, or undefined while the local environment is
 *   selected.
 */
environment(session: Session): { readonly id: string; readonly cwd: string } | undefined

/**
 * Read the saved environment the Session's last `workspace-root/change` follows, without I/O. The
 * directories are the recorded ones; whether each exists is not checked here.
 * @param session - Session whose record is requested.
 * @returns the environment id and the other directories copied from it, or undefined while the Session
 *   follows no saved environment. The value keeps its identity until a later event records another.
 */
envProfile(session: Session): WorkingDirectoryEnvProfile | undefined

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

/**
 * Record the tool environment one Session's following tool calls target. The event keeps the Session's
 * directory and the saved environment it follows. A call that names the selection already recorded
 * records nothing. The service checks neither the handle nor the directory: the caller that owns the
 * environments does.
 * @param session - Session whose selection changes.
 * @param environment - environment handle and absolute directory in it, or undefined for the local environment.
 */
setEnvironment(session: Session, environment: WorkingDirectoryEnvironment | undefined): void

/**
 * Record the saved environment one Session follows and the complete list of other directories copied
 * from it. The event keeps the Session's directory and its selected tool environment. A call that names
 * the environment and the list already recorded, in the same order, records nothing. The record grants
 * nothing by itself: a plugin that reads {@link envProfile} decides which directories become writable.
 * @param session - Session whose record changes.
 * @param envProfile - environment id and other directories, or undefined to follow no saved environment.
 */
setEnvProfile(session: Session, envProfile: WorkingDirectoryEnvProfile | undefined): void

/**
 * List one more directory of a Session in its model context, after the current directory. The calling
 * context owns the effect; disposal removes only this registration, and a directory stays listed while
 * another registration names it. Registrations are runtime-only: register again after resume or fork.
 * The service does not inspect the directory.
 * @param session - live Session whose context lists the directory.
 * @param directory - absolute directory in the execution world.
 * @returns the exact Cordis effect disposer for this registration.
 */
registerOtherDirectory(session: Session, directory: string): () => void
```

Types: [Agent](core.zh.md) · [Session](session.zh.md)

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
