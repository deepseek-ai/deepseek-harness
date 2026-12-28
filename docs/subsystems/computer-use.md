# Computer use

English | [中文](computer-use.zh.md)

Computer use lets a model observe and operate the local desktop through a configured provider. The shared DSH capability is called **computer use**; **Cua Driver** names the upstream implementation.

[Computer Use](../../packages/computer-use/cua/README.md) is available on macOS and Windows and on by default. Turn it on or off with the **Computer use** switch under **Plugins → Built-in plugin settings**.

Each preset opts into native Computer use through [`tool-cua`](../../packages/computer-use/tool-cua/README.md). Turning off Computer use on the Host withdraws it from all presets.

Both native providers use the [shared CUA library](../../packages/computer-use/cua/README.md#use-this-package) to check configured and saved application grants. When a decision is needed, the library asks the user through User Questions.

The CUA provider owns `ctx.cuaAccess` for system-permission status, explicit system requests, application revocation, live Session application streaming, and per-Session application icon lookup. Its [permission page](../../packages/computer-use/cua/README.md) projects permission controls, and the Session panel displays its live application activity; app/window operations enforce the provider's consent policy before dispatch.

Host plugins observe CUA operations through the [`cua/*` events](#cua-events). `cua/operation-submit` carries a `CuaOperationSubmitEvent` for each native request of an operation: `sessionId` and `method` name the Session and the operation; `target` names the application that consent admitted and, when the arguments name one, the provider-issued window; `useSystemInput` reports the input route of the operations that accept it; its `finished` Promise resolves when the native request settles, whether it succeeded, failed or was cancelled, and carries the window that a successful `activate` or `show` reports. `cua/operation-prepare` carries a `CuaOperationPrepareEvent` for each request that passed the native helper's checks, while the event has a listener: the operation, the window it names, and its pointer, key or text input. The helper waits for the listeners only before pointer input; the text of `typeText` and `paste` reaches every listener and can contain secrets.

| Permission type | Meaning |
|---|---|
| `CuaApplicationId`, `CuaApplicationGrant` | A platform-provided application identity and its displayed saved decision. |
| `CuaSystemPermission` | Accessibility or Screen Recording, selected by the human. |
| `CuaPermissionProcess`, `CuaSystemPermissionState` | Native access observations tagged `darwin` or `windows`, with the helper’s name and path when available. macOS includes permission checks, numeric helper and parent PIDs, and responsible-application metadata when available (falling back to the helper’s own bundle); Windows includes desktop lock, capture availability and elevation status, and omits the helper PID. |
| `CuaApplicationState` | Saved grants, refused applications, and whether persistence is available. Session-only grants remain internal to the provider. System observations and application icons are queried separately so the page can display each result as it arrives. |
| `CuaSessionApp`, `CuaSessionAppStatus` | One live application operated by a Session or its subagents through window or `launchApp` operations (`appId`, `appName`, `lastUsedAt`, `status`). `status` is `running` while an operating Session whose handle has not closed acted on it within 60 seconds and is currently running, `done` while an active handle exists otherwise, and `inactive` once no active handle remains. |

The [shared object API](../../packages/computer-use/cua/README.md) provides `cua.getApp()` to select an application, then `app.getWindows()` and `app.getWindow(windowId)` to select a window for screenshots and pointer input. Accessibility operations use element IDs from the latest tree for that application handle. Providers declare keyboard scopes and application-level accessibility in `getCapabilities()`. `CuaCoordinateOptions.normalized` selects window thousandths for positions. `CuaMouseMoveOptions.moveBy` selects motion with signed 32-bit integer components. `useSystemInput` selects the delivery route independently.

## Serve Computer Use to another harness

[Computer use MCP server](../../packages/computer-use/cua-mcp/README.md) composes the shipped standalone `cua-mcp` profile, which the launcher initializes from its template on first use. `dsh --profile cua-mcp` serves `cua_get_api_reference`, `cua_run_code`, and `cua_reset` to one MCP client such as Codex or Claude Code; each connection owns one Agent whose programs retain application and window objects, and consent is granted unattended or forwarded to the client as an elicitation. The profile runs no model turn and records no root tool calls in its Session.

## Choose a provider

Mount [`dsh-computer-use`](../../packages/computer-use/computer-use/README.md) and one provider in the same composition. The Web composition selects the native provider for the host platform. Custom compositions can also mount a provider directly.

| Provider | Runtime |
|---|---|
| [macOS CUA](../../packages/computer-use/cua-macos/README.md) | Swift helper using macOS Accessibility |
| [Windows CUA](../../packages/computer-use/cua-windows/README.md) | .NET helper using Windows UI Automation |
| [Cua Driver MCP](../../packages/experimental/computer-use-cua-driver-mcp/README.md) | An already installed `cua-driver` executable connected through MCP |
| [Cua Driver native](../../packages/experimental/computer-use-cua-driver-native/README.md) | The platform-native runtime installed with the npm dependency |

The two Cua Driver providers are public experimental npm packages. Mount one explicitly to expose its upstream tool catalog. The shared service registers only a name and rejects any second provider, including another instance with the same name. It has no common desktop-operation methods or model-controlled selector.

## Lifetime and desktop sharing

A provider retains its registration while it shuts down its tools and owned resources. Startup failure releases the attempted registration. The MCP provider keeps its registration during reconnects.

One registered provider does not reserve a desktop for a Session. Callers coordinate complete observe, act, and verify workflows across Sessions and separate DSH processes. A cancelled call cannot undo input that the desktop already received.

## Results and platform requirements

Tools use the normal execution pipeline and Session log. Image-capable model routes with an attachment store receive durable screenshots; unsupported image routes receive the existing MCP image diagnostic. Provider READMEs own installation, permission, and platform limitations.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [SessionId](core.md)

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

Types: [Agent](core.md) · [ImageAttachmentRef](attachment.md) · [ImageRequestTarget](attachment.md)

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
