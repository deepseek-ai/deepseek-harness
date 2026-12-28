# 计算机操作

[English](computer-use.md) | 中文

计算机操作让模型通过配置的提供方观察并操作本地桌面。DSH 的共享能力称为 **computer use（计算机操作）**；**Cua Driver** 是上游实现的名称。

[Computer Use](../../packages/computer-use/cua/README.zh.md) 支持 macOS 和 Windows，默认开启。可在“插件”的“内置插件配置”下用**自动电脑操作**开关开启或关闭。

预设通过 [`tool-cua`](../../packages/computer-use/tool-cua/README.zh.md) 选择是否启用原生电脑操作。Host 关闭电脑操作后，所有预设都会停用该工具。

两个原生提供方都通过[共享 CUA 库](../../packages/computer-use/cua/README.zh.md#use-this-package)检查配置中指定或已保存的应用授权。需要用户决定时，共享库通过 User Questions 询问用户。

CUA provider 通过 `ctx.cuaAccess` 提供系统权限状态、用户主动申请、应用授权撤销、会话活跃应用流式推送与按会话查询应用图标。[权限页面](../../packages/computer-use/cua/README.zh.md)投影权限控件，会话面板展示实时应用活动；app/window 操作在分派前执行 provider 的授权检查。

Host 插件通过 [`cua/*` 事件](#cua-events)观察 CUA 的操作。`cua/operation-submit` 为每次操作的原生请求携带一个 `CuaOperationSubmitEvent`：`sessionId` 和 `method` 标识会话和操作；`target` 标识授权放行的应用，参数指定窗口时还包含提供方签发的窗口；`useSystemInput` 报告支持该选项的操作所用的输入方式；`finished` 在原生请求结束时兑现，无论成功、失败还是取消，并带出成功的 `activate` 或 `show` 报告的窗口。该事件有监听器时，`cua/operation-prepare` 为每个通过原生 helper 检查的请求携带 `CuaOperationPrepareEvent`：操作、它指定的窗口，以及它的指针、按键或文本输入。helper 只在发送指针输入之前等待监听器；`typeText` 和 `paste` 的文本会交给每个监听器，其中可能包含机密。

| 权限类型 | 含义 |
|---|---|
| `CuaApplicationId`、`CuaApplicationGrant` | 平台提供的应用身份，以及显示给用户的已保存决定。 |
| `CuaSystemPermission` | 用户选择申请的辅助功能或屏幕录制权限。 |
| `CuaPermissionProcess`、`CuaSystemPermissionState` | 以 `darwin` 或 `windows` 标记的原生访问状态，包含可获取的 helper 名称和路径。macOS 包含权限检查、helper 和父进程的数字 PID，以及责任应用信息（系统无法识别时使用 helper 自身的应用包）；Windows 包含桌面锁定、截图可用性和提权状态，省略 helper 的 PID。 |
| `CuaApplicationState` | 持久授权、拒绝记录，以及能否持久保存。会话授权只保留在 provider 内部。系统权限和应用图标分别查询，页面在各项结果返回后分别显示。 |
| `CuaSessionApp`、`CuaSessionAppStatus` | 会话或其子智能体通过窗口操作或 `launchApp` 访问的一个活跃应用（`appId`、`appName`、`lastUsedAt`、`status`）。当存在句柄尚未关闭且最近 60 秒内操作过该应用的会话当前处于运行中时 `status` 为 `running`；仍持有有效句柄但不满足运行中条件时为 `done`；不再持有有效句柄时为 `inactive`。 |

调用[共享对象 API](../../packages/computer-use/cua/README.zh.md) 时，通过 `cua.getApp()` 选择应用后用 `app.getWindows()` 和 `app.getWindow(windowId)` 选择要截图或进行鼠标操作的窗口。辅助功能操作使用该应用句柄最近一次读取的树中的元素 ID。提供方通过 `getCapabilities()` 声明键盘输入支持的范围，以及是否支持应用级辅助功能。`CuaCoordinateOptions.normalized` 按窗口宽高的千分比指定位置。`CuaMouseMoveOptions.moveBy` 用两个带符号的 32 位整数指定位移，`useSystemInput` 单独选择投递方式。

## 向其他 harness 提供 Computer Use

[Computer Use MCP 服务器](../../packages/computer-use/cua-mcp/README.zh.md)独立组成随附的 `cua-mcp` profile，启动器首次使用时按模板初始化它。`dsh --profile cua-mcp` 向一个 MCP 客户端（如 Codex 或 Claude Code）提供 `cua_get_api_reference`、`cua_run_code` 和 `cua_reset`；每个连接拥有一个 Agent，其程序保留应用与窗口对象，授权可无人值守放行或作为 elicitation 转发给客户端。该 profile 不运行模型回合，其 Session 中不记录根工具调用。

## 选择提供方

在同一组合中挂载 [`dsh-computer-use`](../../packages/computer-use/computer-use/README.zh.md) 和一个提供方。Web 组合会按宿主平台选择原生提供方。自定义组合也可以直接挂载提供方。

| 提供方 | 运行时 |
|---|---|
| [macOS CUA](../../packages/computer-use/cua-macos/README.zh.md) | 使用 macOS 辅助功能的 Swift helper |
| [Windows CUA](../../packages/computer-use/cua-windows/README.zh.md) | 使用 Windows UI Automation 的 .NET helper |
| [Cua Driver MCP](../../packages/experimental/computer-use-cua-driver-mcp/README.zh.md) | 通过 MCP 连接已安装的 `cua-driver` 可执行文件 |
| [Cua Driver 原生](../../packages/experimental/computer-use-cua-driver-native/README.zh.md) | 随 npm 依赖安装的平台原生运行时 |

两个 Cua Driver 提供方都是公开发布到 npm 的实验性包。显式挂载其中一个即可使用它的上游工具目录。共享服务只注册名称，并拒绝任何第二个提供方，包括使用相同名称的另一个实例。服务不包含通用桌面操作方法或模型控制的选择器。

## 生命周期和桌面共享

提供方在关闭工具和自有资源期间保留注册。启动失败会释放此次尝试的注册。MCP 提供方在重连期间保留注册。

一个已注册的提供方不会为某个 Session 预留桌面。调用方负责协调跨 Session 和独立 DSH 进程的完整观察、操作和验证流程。取消调用无法撤销桌面已收到的输入。

## 结果和平台要求

工具使用常规执行流程和 Session 日志。支持图像的模型路由在挂载附件存储时接收持久化截图；不支持图像的路由接收现有 MCP 图像诊断。提供方 README 负责说明安装、权限和平台限制。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxappcastoverlays--appcastoverlays"></a>

### `ctx.appCastOverlays` — `AppCastOverlays`

Hosts independent overlay sources in registration order.

```ts cordis-catalog
/**
 * Subscribe a source to current and future preview targets. Each key has one owner.
 * @param source Provider of display data for a keyed Client overlay.
 * @returns Disposer withdrawing only this source and its subscriptions.
 */
register(source: AppCastOverlaySource): () => void
```

Source: [`packages/computer-use/app-cast/src/index.ts`](../../packages/computer-use/app-cast/src/index.ts)

<a id="ctxcomputeruse--computeruseregistry"></a>

### `ctx.computerUse` — `ComputerUseRegistry`

Owns one optional provider registration in the shared computer-use service.

```ts cordis-catalog
/**
 * Reserve the sole provider slot until the contribution is disposed.
 * A second registration fails even when it repeats the current name. Providers
 * must stop their tools and await owned work before releasing this registration.
 * @param name - provider-owned name used in registration diagnostics.
 * @returns the effect disposer for this exact registration.
 */
register(name: ComputerUseProviderName): () => Promise<void>
```

Source: [`packages/computer-use/computer-use/src/index.ts`](../../packages/computer-use/computer-use/src/index.ts)

<a id="ctxcuaaccess--cuaaccess"></a>

### `ctx.cuaAccess` — `CuaAccess`

Browser controls for provider-owned native permission and application decisions.

```ts cordis-catalog
/** Read the provider policy independently of native permissions.
 * @returns The applied setting and whether the active profile can edit it. Null means unsupported.
 */
@Remote systemInputConfiguration(): { blocked: boolean | null; writable: boolean }

/** Save the input policy and reload the provider with its corresponding tool schema.
 * @param blocked Whether to prohibit explicit system input.
 * @returns Completion after profile persistence and provider reconciliation.
 */
@Remote async setSystemInputBlocked(blocked: boolean): Promise<void>

/** Read whether a loaded plugin displays window previews.
 * @returns False hides the preference.
 */
@Remote previewAvailable(): boolean

/** Read whether a loaded plugin displays operation animations.
 * @returns False hides the preference.
 */
@Remote animationsAvailable(): boolean

/** Read PTC execution state separately from native permission checks.
 * @returns Whether the shared runtime retains memory across calls.
 */
@Remote ptcConfiguration(): { persistent: boolean }

/** Verify that the shared PTC runtime retains in-memory state; dynamic persistence enablement is not supported.
 * @returns Completion when the shared runtime is already persistent.
 * @throws RemoteError `cua/ptc-runtime-unavailable` when no shared PTC runtime is mounted, or
 *   `cua/ptc-persistence-unsupported` when the mounted runtime does not retain state.
 */
@Remote enablePersistentPtc(): Promise<void>

/**
 * Read current saved decisions without waiting for native discovery, system checks, or icons.
 * @returns Current grants, refusals, and durable-storage availability.
 */
@Remote applications(): Promise<CuaApplicationState>

/**
 * Inspect system privileges independently of application decisions and icons.
 * @returns Platform-tagged access observations and native process metadata.
 */
@Remote async systemStatus(): Promise<CuaSystemPermissionState>

/**
 * Load presentation icons separately from application decisions.
 * @returns Optional native PNG icons keyed by saved icon target or executable path; applications without either are skipped.
 */
@Remote async applicationIcons(): Promise<Record<string, string>>

/**
 * Request the selected system privilege through the native provider.
 * @param permission macOS privilege to request.
 * @param locale Current Client language for provider-owned permission UI.
 * @returns Current permission observations; requesting does not establish consent.
 */
@Remote async requestPermission(permission: CuaSystemPermission, locale: string): Promise<CuaSystemPermissionState>

/**
 * Open the macOS privacy pane selected by the user.
 * @param permission Corresponding system privilege.
 * @param locale Current Client language for provider-owned recovery instructions.
 * @returns Completion after macOS accepted the open request.
 */
@Remote async openSettings(permission: CuaSystemPermission, locale: string): Promise<void>

/**
 * Remove saved always-allow consent so future sessions ask again without interrupting active sessions.
 * @param id Application identity displayed on the permission page.
 * @returns Completion after the saved decision is removed.
 */
@Remote revoke(id: CuaApplicationId): Promise<void>

/**
 * Load the icon of an application in this Session's panel. Without a live row, use the Session's saved decision.
 * @param sessionId - Session whose application icon to read.
 * @param id - Application whose icon to load.
 * @returns Native PNG data URL, or null when the application has no target or the target has no icon.
 */
@Remote async sessionAppIcon(sessionId: SessionId, id: CuaApplicationId): Promise<string | null>

/**
 * Stream the applications a live Session operated on through Computer Use window or `launchApp` operations. Yields
 * the current list immediately and a replacement whenever a qualifying operation, turn start/end, handle change, or
 * Agent disposal changes it; entries are kept in memory only and do not persist across Agent disposal or Host
 * restarts.
 * @param sessionId - Session whose live applications to watch.
 * @param signal - Stream lifetime.
 * @returns Complete live application list on each change.
 */
@Remote({ mode: 'stream' }) async *sessionApps(sessionId: SessionId, signal: AbortSignal): AsyncIterable<readonly CuaSessionApp[]>

/**
 * Remove saved always-deny decisions and legacy session refusals so future selections ask again without interrupting active sessions.
 * @param id Refused application displayed on the permission page.
 * @returns Completion after clearing saved denials; no permission is granted and no action is replayed.
 */
@Remote async retryApproval(id: CuaApplicationId): Promise<void>
```

Types: [SessionId](core.zh.md)

Source: [`packages/computer-use/cua/src/access.ts`](../../packages/computer-use/cua/src/access.ts)

<a id="ctxcuacompanionlauncher--cuacompanionlauncher"></a>

### `ctx.cuaCompanionLauncher` — `CuaCompanionLauncher`

Starts the bundled capture companion as a child of the application holding the Screen Recording grant.

```ts cordis-catalog
/**
 * Start one companion under the platform helper and hold it for the signal lifetime.
 * @param kind - Bundled companion to start.
 * @param socket - Listening Host socket for the companion's standard input and output.
 * @param signal - Abandons startup or stops the running companion and releases the helper connection.
 * @returns Completion after the child writes its startup handshake to the socket. A failed start rejects with the helper error.
 */
startCompanion(kind: 'app-cast', socket: string, signal: AbortSignal): Promise<void>
```

Source: [`packages/computer-use/cua/src/types.ts`](../../packages/computer-use/cua/src/types.ts)

<a id="ctxcuaprograms--cuaprograms"></a>

### `ctx.cuaPrograms` — `CuaPrograms`

Host control over the dedicated `cua_run_code` environments; registered as `ctx.cuaPrograms`.

```ts cordis-catalog
/**
 * Release one Agent's retained program environment with the dedicated runtime's owner release. The program
 * process exits, a program of that Agent that is still running fails as aborted, and the next `cua_run_code`
 * call starts a fresh process that re-creates the `cua` global. The Agent, its application grants and native
 * connection, and the desktop applications themselves are unaffected. Held input is released. The runtime rejects that Agent's
 * programs until the release settles, so the caller holds them back; after a failed release it rejects them
 * until a later release succeeds. Release remains available while workingDirectory reloads. During runtime teardown,
 * release still waits for the Agent's process to exit.
 * Resolves when no environment exists.
 * @param agent - Agent whose `cua_run_code` state owner is released.
 * @returns Completion after the process has exited, its output has drained, and held-input cleanup has settled.
 * @throws When environment or input cleanup fails, reporting both causes if both fail.
 * An initializer cleanup failure during dependency unload also rejects release until cleanup succeeds.
 */
release(agent: Agent): Promise<void>

/**
 * Release the Agent's tracked input while retaining its program variables and application grants.
 * Providers without held-input state support retain their existing cancellation behavior.
 * @param agent - Owner of the input to release.
 * @returns Completion after native acknowledgement, or rejection when cleanup is unconfirmed.
 */
releaseInputs(agent: Agent): Promise<void>

/**
 * Request-image target the provider delivered for a stored screenshot when `screenshotTarget` is configured.
 * A host that forwards screenshots outside a model request reads the same request version with it, so the
 * image a caller sees matches the coordinate space the provider mapped.
 * @param image - Durable screenshot attachment from a `cua` result.
 * @returns The fixed target, or undefined when the Agent's model route selects the delivered version.
 */
screenshotRequestTarget(image: ImageAttachmentRef): ImageRequestTarget | undefined

/**
 * Register a tool binding and initializer statement merged onto `globalThis.cua` inside `cua_run_code`.
 * Program-mode Agent creation waits for the latest runtime. Reload failures are logged and reject
 * creation and release until the next extension change or provider reload succeeds.
 * @param extension - Tool binding and initializer statement active until disposed.
 * @returns A one-shot disposer for this registration. Registrations of the same object share one
 * binding and initializer until the last disposer runs. Adding or removing a binding reloads the runtime.
 */
registerExtension(extension: CuaProgramExtension): () => void
```

Types: [Agent](core.zh.md) · [ImageAttachmentRef](attachment.zh.md) · [ImageRequestTarget](attachment.zh.md)

Source: [`packages/computer-use/cua/src/tool-registration.ts`](../../packages/computer-use/cua/src/tool-registration.ts)

<a id="ctxcuatools--cuatools"></a>

### `ctx.cuaTools` — `CuaTools`

Native tool contributions for a preset or an Agent without a preset.

```ts cordis-catalog
/**
 * Install one tool form and its instructions while the provider is available.
 * @param scope - Registration context of the preset or uncomposed Agent.
 * @param exposedTool - Requested tool name. A provider configured with `agentPreset: false` always supplies `cua`.
 * @returns Disposer withdrawing this scope's tool, instructions and optional skill.
 */
mount(scope: Context, exposedTool: 'cua' | 'cua_run_code'): () => void | Promise<void>
```

Source: [`packages/computer-use/cua/src/tool-registration.ts`](../../packages/computer-use/cua/src/tool-registration.ts)

<a id="cua-events"></a>

### `cua/*` events

<a id="cuaoperation-prepare--parallel"></a>

#### `cua/operation-prepare` — parallel

The native helper has made every check that refuses a submitted operation before it acts, and is about to act; the operation can still fail afterwards. Emitted once for each native request that was submitted while this event had a listener, and never for a request that the helper refused. Only an operation with pointer input waits: the helper acts on it after every listener settles, or after its own bound on the wait. Every other operation, including a key or mouse-button release, acts without waiting for the listeners. A listener of `typeText` and `paste` receives the submitted text, which can contain secrets. A listener's rejection is logged and does not prevent the operation.

```ts cordis-catalog
/**
 * The native helper has made every check that refuses a submitted operation before it acts, and is about to act;
 * the operation can still fail afterwards. Emitted once for each native request that was submitted while this
 * event had a listener, and never for a request that the helper refused. Only an operation with pointer input
 * waits: the helper acts on it after every listener settles, or after its own bound on the wait. Every other
 * operation, including a key or mouse-button release, acts without waiting for the listeners. A listener of
 * `typeText` and `paste` receives the submitted text, which can contain secrets. A listener's rejection is logged
 * and does not prevent the operation.
 * @param event - Session, operation, the window it names, and its pointer, key or text input.
 * @mode parallel
 */
'cua/operation-prepare'(event: CuaOperationPrepareEvent): Promise<void> | void
```

Source: [`packages/computer-use/cua/src/types.ts`](../../packages/computer-use/cua/src/types.ts)

<a id="cuaoperation-submit--emit"></a>

#### `cua/operation-submit` — emit

An Agent's CUA operation is submitted to the native client, inside or outside a turn; the native helper then validates it and resolves its target. Emitted once for each Agent-submitted native operation, after application consent admits an operation that names an application handle. Internal preparation requests, including the implicit `activate` that restores target focus after system-input approval, do not emit this event; if implicit activation fails, observers see neither the activation attempt nor the subsequent input.

```ts cordis-catalog
/**
 * An Agent's CUA operation is submitted to the native client, inside or outside a turn; the native helper then
 * validates it and resolves its target. Emitted once for each Agent-submitted native operation, after application
 * consent admits an operation that names an application handle. Internal preparation requests, including the
 * implicit `activate` that restores target focus after system-input approval, do not emit this event; if implicit
 * activation fails, observers see neither the activation attempt nor the subsequent input.
 * @param event - Session, operation, target, input route and request completion.
 * @mode emit
 */
'cua/operation-submit'(event: CuaOperationSubmitEvent): void
```

Source: [`packages/computer-use/cua/src/types.ts`](../../packages/computer-use/cua/src/types.ts)
<!-- END GENERATED cordis-surface -->
