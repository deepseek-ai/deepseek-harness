---
description: "Reuse Computer Use application and window objects with authorized, logged platform operations."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua

English | [中文](README.zh.md)

Providers install the app/window object API with `installCua`; callers connect through `connectCua`. The `cua` API discovers applications, and `CuaApp` objects request new instances with `launch()`, activate the selected application, and enumerate its windows. `CuaApp` and `CuaWindow` both extend `CuaSurface`; explicit window objects own screenshots and pointer input. The macOS and Windows providers execute native operations on their respective platforms.

## Summary

Inspect and operate applications through retained objects: select an application, read its accessibility tree, capture explicit windows, and dispatch authorized input. Standard, Creator, and other non-PTC presets, and Agents without a preset, use `cua_run_code` with an automatically available `cua` object. Persistent PTC uses explicit bridge initialization. Platform providers supply native execution; CUA owns consent and image admission.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

Application consent supplies English, Chinese, and Japanese display text from `src/locales.ts`. It uses the fixed approval presentation of User Questions and remains independent of the session tool-approval policy. Native icons accompany the prompt and permission page; saved grants retain only icon lookup targets, never image data. The platform supplies its generic application icon when an installation exposes no readable artwork, and returns none for a target that no longer exists; the page marks pathless records, and targets without an icon once the icon query settles, as unavailable. System checks, saved decisions, and icons use separate queries. `applications()` reads current decisions and saved names without native work; `applicationIcons()` loads icons from saved lookup targets. The page refreshes on entry, focus, reconnection, and completed permission or plugin changes.

-----

<a id="use-this-package"></a>
## Use this package

Mount the [macOS provider](../cua-macos/README.md) or the [Windows provider](../cua-windows/README.md) to enable native operations on that platform. External PTC hosts import `connectCua` from `@deepseek-ai/dsh-cua/bridge` and supply the current `tools.cua` binding. Source compositions and native preparation belong to the provider.

`cua_run_code` runs TypeScript as scoped REPL statements in a separate persistent Node environment for each Agent. The global `cua` object is available before the program starts; `tools` contains only `cua`. Call ordinary tools directly outside the program. Use top-level `await` and `inspect(...values)` to display selected text and screenshots; top-level `return` is invalid. The tool accepts the same timeout and sandbox controls as `run_code`. A restarted runtime automatically recreates `cua`, but other variables and selected application objects must be created again.

Configure runtime resources and launch settings through the provider's `standaloneRunCode.runtime` and program call limits through `standaloneRunCode.executor`. Runtime execution is fixed to `persistent-in-memory`; setting `executionMode` or `scriptPersistence` there is rejected, and `replScoped: false` selects Node's REPL evaluator instead of the scoped REPL. These settings do not change the profile's shared PTC runtime.

Raw `cua` registration uses the base CUA services and preset selection, independently of the private Node runtime and program-only `workingDirectory` dependency. Other Agents receive `cua_run_code` only while its program services are available. Only program-mode Agent creation awaits private startup and reports its failures. Correct invalid settings and explicitly reload a failed plugin; restoring a missing dependency resumes a pending plugin. `agentPreset: false` registers raw `cua` globally without creating the private runtime.

`cua` is installed once when its environment is created. Do not overwrite this global. To rebuild a damaged environment, run `process.exit(0)` in `cua_run_code`; that call reports a process-exit failure. The next call starts a fresh environment and restores `cua`. Recreate other variables and select applications and windows again.

Each `cua.getApp(selector)` reads the provider's current capabilities before selecting the application. It obtains consent and optionally launches a stopped application in the background, without reading its accessibility tree. On macOS, `cua.listApps()` reports each running process with its numeric `pid`. The application ID is its bundle ID or, when absent, its PID string. Pass `String(row.pid)` to `cua.getApp()` to distinguish processes with the same name or bundle ID. Application discovery uses `CuaAppInfo` with `identity: string | null`; pass a non-null identity unchanged to `getApp` to distinguish applications sharing an ID. `findApps("")` and `findApps(null)` list the full discovery scope without the `maxAppMatches` limit; response-size and time limits still apply. `cua.getState()` returns `{ apps: await cua.listApps(), browsers: [] }`. Windows returns provider-issued application IDs without a PID. `app.launch()` requests a new instance and returns `ActionResult`; the current App object keeps its selected target, and discovery locates the resulting application and windows. `app.activate()`, `app.getWindows()`, and `app.getWindow(windowId)` operate on the selected application; `getWindow` returns the object without a native request; providers apply their window-validation rules. Select an application and one of its windows before any capture or pointer input. Read `app.getAccessibilityTree()` or `window.getAccessibilityTree()` explicitly before element operations. Screenshots remain available when AX reading fails. App and window reads accept `maxElements` and `maxDepth` independently. Omitted limits use the provider configuration. Within one API instance, the facade keeps one current accessibility snapshot per application handle across app and window objects, including repeated selections; each new read invalidates the previous snapshot. Element operations use the latest snapshot ID, so callers use IDs from the latest tree and do not assume an older ID still identifies the same control. Element IDs are opaque strings. The shared raw `getState` result sets `hasUnreadableElements: true` when the returned tree contains elements the provider could not read. Providers may omit the field otherwise. `truncated` reports a node or depth limit independently.

`getAccessibilityTree({ showDiff: true })` requests changes since the previous comparable observation. Omit `showDiff` or pass `false` for a full tree. Raw `getState` accepts the same option.

Use `getActionSchema(action)` to query an action's parameter JSON Schema.

Keyboard methods are available in the scopes a provider declares; the provider owns how input is delivered within each scope. A lost connection invalidates its handles and coordinates. An operation that loses its connection reports both its own failure and any cleanup failure. Once that call settles connection cleanup and returns, the next explicit `getCapabilities()` can open a fresh connection if held-input cleanup permits it. Select the application again and inspect fresh state before repeating input. Screenshot image errors retain the failing stage and attachment error code. Invalid request arguments reject before dispatch with a readable method, parameter and requirement.

Connect PTC with `connectCua(() => tools.cua)` or supply a custom dispatcher to `createCuaApi(dispatch)`. Observation methods return their results to the program. Call `inspect(await app.getWindows())` to display a result, or pass a filtered value. `window.getScreenshot()` returns an `Image` whose `path` is readable by the program and whose `width` and `height` describe the stored pixels. Use `inspect("before", before, "after", after)` to display selected screenshots. Read the window ID from `window.windowId`.

`tools.cua` screenshot operations return `Image` in TypeScript programs. Host-side canonical screenshot results carry encoded image data and a durable `attachment` reference; the native renderer projects coordinate metadata and the image into model content. Capture requires an attachment store and either a configured `screenshotTarget` or a resolved model route declaring image input. Admission and storage failures reject the call. Failed calls carry structured identity: native and host refusals use `NativeError` with the native or host code, such as `APP_ACCESS_DENIED`, `NATIVE_TIMEOUT`, or `MODEL_DOES_NOT_SUPPORT_IMAGES` for a model without image input, which stays on `NativeError` because it is the package's one error class and its message keeps the `CODE: ` prefix every `NativeError` carries; a missing Agent, attachment store, or model route uses `ToolContextUnavailableError`; arguments the schema cannot check use `ToolArgsError`; native cancellation after the caller cancels records `AbortError` with `ABORTED`. The object bridge preserves the screenshot bytes and validated metadata without uploading or emitting the same image again. `screenshotTarget.maxBytes` is a hard encoded-byte cap; further resizing uses the final encoded dimensions for screenshot coordinates.

Application consent precedes launch, observation, capture, and input. Session access is stored by conversation and application identity and survives DSH restart and Computer Use disablement. A delegated subagent shares the session decision of its root conversation; forked, side, and other conversations require their own consent. When a delegated subagent selects an application its root conversation has not approved, it fails with `APP_APPROVAL_UNAVAILABLE` and guidance to message the root agent through `send_message` so the root agent requests approval for the shared session. Saved grants require a platform-provided reusable application identity. Refusal and revocation close affected Agent connections, so their old objects require fresh selection. No input is replayed after cancellation, timeout, or reconnect.

Actions return a `dispatched` boolean; `mouseMove` also reports `hoverRoute` and `systemPointerMoved`, and `show()` adds `windowId` and `foregroundChanged`. Read fresh state to verify the result. Screenshots and pointer actions are available only on explicit window objects. Coordinate actions default to pixels in the latest returned screenshot; `relative: true` accepts integers from 0 to 999 after a successful AX observation covering the window or a screenshot. Selecting a window alone does not establish this observation. Values are divided by 1000 and scaled to the window dimensions, then clamped inside the window. The Host resolves attachment normalization and the selected model route’s image projection before returning the screenshot, then converts input to the provider’s native window coordinates. Resizing invalidates the screenshot mapping; `SCREENSHOT_REQUIRED` requires a new screenshot for absolute coordinates. Resizing rejects old coordinates with `WINDOW_CHANGED`; movement alone preserves window-local coordinates.

Use the least disruptive action that can complete the task. Level 4 means working in the background without restoring a window, taking focus, or using the system mouse or keyboard. Start by observing the app at this level. If a control in the current accessibility tree has the default action you need, prefer `invoke(id)` over clicking it by ID or coordinates. Invoking the control usually does not require activating the app. It never moves the pointer. Level 3 restores a minimized window in the background with `window.show()`. Level 2 brings the target to the foreground with `app.activate()`. Level 1 uses the system mouse or keyboard through `useSystemInput: true`.

When the provider supports system input and the user allows requests, it accepts `useSystemInput` on `mouseMove`, `toggleMouse`, `click`, `drag`, `pressKey`, and `sendKeyEvent`. True requests system keyboard or mouse input; omission or false keeps the provider default. Keyboard options are the third argument of `pressKey(key, modifiers, options)` and `sendKeyEvent(key, direction, options)`.

To hold a button across calls, use `win.toggleMouse('left', 'down')`, then explicitly call `win.toggleMouse('left', 'up')` on the same window. Left, right, and middle are supported. Each call sends one event at the current pointer position.

`click(target, { holdMs: 800 })` holds the mouse button for 800 milliseconds before release. `holdMs` applies only to `click`; it accepts nonnegative integers and applies to each press of a double-click; zero releases without an additional hold. The provider config `maxClickHoldMs` limits explicit holds and defaults to 5000 ms. Explicit holds use pointer input; omission preserves ordinary click behavior. The operation deadline includes the hold, and cancellation or timeout releases the button. Received input cannot be undone; forced helper termination cannot guarantee release.

### Action rows in the conversation

The Web conversation shows each `cua` call as a short action label, whether the model calls the tool directly or a `cua_run_code` program dispatches it. The label names the action in the same words in every state, for example **Click** or **Take screenshot**. Its icon groups the actions: a cursor for acting on something already on screen, a keyboard for entering content, a viewfinder for a screenshot, and a window for finding, opening, or reading an application. A failed or stopped call adds its outcome, for example **Click · Failed: …**. The row adds what the action used. Literal text that the action typed, pasted, selected, searched for, or set as a value appears in quotation marks, cut to its first line and 200 characters with an ellipsis; any other value appears as JSON, and an application selector as written. Invoking an element's default action and performing a named action both read **Perform action**, without the action name. A keystroke uses the keyboard notation of the controlled computer, with capital letters: `⇧⌘S` on macOS and `Ctrl+Shift+S` on Windows. A modifier name that only one system accepts selects the notation; otherwise the enabled native provider does, and Windows key names apply when neither is known. A scroll states its direction and line count, for example **Scroll · Down 3 lines**. A click, drag, or mouse-button action names a right or middle button in its label, and a click or drag puts its held modifiers first, for example **⌘ Middle-click**. A click with a `holdMs` above zero adds the hold to its label, for example **Click and hold**. A search with an empty query reads **List all apps**. An accessibility-tree read names its scope and whether it reads only changes, for example **Read app content** or **Read window changes**. A text selection that places the cursor reads **Place cursor before** or **Place cursor after** with the quoted text. A method without a label shows **Computer use** with the method name. Expanding a row shows the logged arguments and result. A successful screenshot shows the captured image in their place, and selecting the image opens it at full size. While the stored image cannot be loaded, and in a composition without the [attachment presentation plugin](../../client/ui-attachment/README.md), the row shows the logged arguments and a result that lists the image name and size; it tries to load the image again each time it opens.

<a id="permission-controls"></a>
### Permission controls

The application approval card includes a **Risks** tag. Hover over it, focus it with the keyboard, or tap it to read a formatted card about background access to approved apps, each app’s automation rules and possible account restrictions, and stopping through DeepSeek Harness. Moving the pointer onto the card keeps it readable and selectable.

On the Computer Use detail page, permission cards, component rows, and source facts use l3 borders, with 32px gaps between sections. Application badges retain their l1 borders.

The [Computer Use bundle](../cua-bundle/README.md) mounts this page with its native provider. On macOS, **System permissions** introduces the required permissions and groups Accessibility and Screen Recording inside one border. Each permission row shows the responsible application’s name and icon. **Request permission** delegates to the provider with the selected permission and current Client language; the [macOS provider](../cua-macos/README.md) owns the native drag guide. An outlined **Allowed** button opens settings for revocation; unknown status uses **Unknown**. Application grants remain in a separate group.

**Allow requests to use the system mouse and keyboard** is off by default on macOS and Windows. On macOS it appears below Accessibility and Screen Recording. On Windows it appears below the platform guidance. The level 1 description tells the model whether it can request system input. With the switch off, the model cannot see `useSystemInput` in the API instructions or tool schema. Supplying the option fails before consent or native input, including in sessions that previously had approval. The switch writes `ui-cua.blockSystemInput` in the active profile. Signing and helper settings stay on the native provider. An explicit `blockSystemInput` on the native provider takes precedence and makes the switch read-only. To manage an existing policy in the panel, move that field to `ui-cua`. Changing the setting refreshes the model tools, clears the session’s system-input decision and invalidates retained application handles. The permission page can still read system permissions and application grants during the change.

**Block preview windows** appears below that switch while a loaded plugin displays window previews, such as [Application cast](../app-cast/README.md), and is off by default. The switch writes `ui-cua.blockPreview` in the active profile. A plugin that displays previews declares itself with `cuaPreviewPreference.register()` and stops its previews while the preference is set. The permission page reads `previewAvailable()` and omits the switch while no such plugin is loaded. Changing the setting leaves the model tools, the system-input decision and retained application handles unchanged.

The enabled bundle highlights the experimental notice and places the PTC recommendation, which points to **Settings → Agent presets** for making PTC mode the default, in a separate paragraph. On macOS, Accessibility and Screen Recording controls appear under **System permissions**. On Windows, the page omits the system permissions section, places active warnings (helper failure, locked or unavailable desktop, or unavailable window capture) above the experimental notice, and places desktop-unlock and standard-privilege guidance between the experimental notice and the PTC recommendation.

The page refreshes on entry, window focus, and completed actions. System-permission query failures appear directly beneath the section heading with recovery guidance and **Retry**, while retaining the last observation as unknown. Opening settings or requesting permission does not establish consent. The provider owns native guidance, its configuration, and localized recovery instructions.

System-permission operations affect the computer running DSH. When accessing DSH remotely, complete authorization on that computer.

Enabling from the plugin list or detail page shows setup guidance when system permissions need attention, with **Later** and **Open settings** actions. Choose the default for new sessions in **Settings → Agent presets**.

The **Saved application permissions** section lists **Always allow** and **Always deny** applications (applications saved with **Remember my choice for this app**). Denying without **Remember my choice for this app** refuses only that request, so later requests prompt again without adding the application to this page. Session-only grants remain effective within their conversation and its delegated subagents and are omitted from this page. **Ask again** on an allowed application removes its saved always-allow decision without interrupting active sessions that already have access; other sessions and future sessions will prompt again. **Ask again** on a denied application clears that application’s persistent denial and session refusal records so future requests prompt again without granting access.

Platform providers can report permission attributes with each selection. A selection matches a saved decision when an attribute of the same name shares a value; the match adds the selection's values to that decision, so later selections can match through values learned from intermediate ones. Providers without attributes, including macOS, match by authorization ID alone. Matching never turns a session grant into an always-allowed grant. Decisions connected by shared attributes appear as one entry, and **Ask again** applies to all of them. Attributes are not displayed.

The `ui-cua` entry holds only the two permission-page switches, `blockSystemInput` and `blockPreview`; platform providers own native configuration.

<a id="computer-use-skill-switch"></a>
### Computer-use skill switch

A native provider registers the `computer-use` skill, described under [Model Experience](#model-experience), only while its `offerSkill` field is `true`. The field is `false` by default; set it on the provider entry (`cua-windows` on Windows) in a Cordis patch file such as `$DSH_HOME/cordis.patch.yml`:

```yaml
- id: cua-macos
  config:
    offerSkill: true
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Providers declaring `systemInput: true` implement explicit system input for all six methods, including keyboard modifiers around system clicks and drags. The shared executor uses `requireSystemInputApproval` for session consent, validates arguments, and rejects delegated system input before dispatch. Providers without this capability reject the option and receive no new native parameters.

Permission responses identify their platform and report only the state that platform can observe. The shared page renders the controls those observations support. Before platform identification, it shows neutral observation and input rows without system actions. Native providers use the shared build lock and compiler cleanup. The macOS provider reads its signed application receipt after compilation completes under the same lock.

<details>
<summary>Shared execution and platform ownership</summary>

Providers implementing `CuaBackend.heldInputState` return the requesting connection’s holds through `getHeldInputs({})` and acknowledge their release through `releaseHeldInputs({})`. Native records own the actual key/button, target, process identity and input mode. Successful `run_code` and `cua_run_code` programs query those records and append a system reminder when input remains held; normal program and turn endings preserve input in both DSH and MCP. Reminders travel through logged additional context in DSH and through the tool response in MCP. macOS and Windows both implement this protocol. Capability methods remain static.

Each Agent uses its own native input connection across programs and turns. A DSH stop or model failure starts cleanup. The Agent can finish the turn and resolve `whenIdle()` while the native release is pending. Subsequent CUA calls wait for its outcome. A final tool error after successful dispatch starts cleanup of that invocation’s input owner. The original tool error can return while native release is pending. Any cleanup failure is reported separately. Confirmed release queues a notice for the model and removes pending held-state reminders. A cleanup failure is reported through `agent/error` and disables CUA for that task. A failed or cancelled program, an active MCP request receiving cancellation, an environment reset, and connection or provider disposal each await their own cleanup.

The [permission store](src/permission-store.ts) uses `storageDomain` with the configured backend. The default JSON backend writes `$DSH_HOME/storages/cua_permissions_<sha256>.json`, where the digest identifies the canonical profile directory. Each authorization check opens fresh state under the profile's file lock and closes its domain afterward; native dispatch uses a separate application lock. Files on different machines or PID namespaces must not share this lock.

Host plugins can observe CUA operations through the `emit` event `cua/operation-dispatched`. CUA emits it once for each native request of an operation, inside or outside a turn, after application consent admits an operation that names an application handle. `sessionId` and `method` identify the Session and the operation. `target` is omitted when the arguments carry no application handle; otherwise its `appName` is the application name that the consent decision showed, and its `windowId` is the provider-issued window when the arguments name one. `useSystemInput` appears on `mouseMove`, `toggleMouse`, `click`, `drag`, `pressKey` and `sendKeyEvent`: true for system keyboard or mouse input and false for the provider default; a mouse-button release omits it because it follows the route of its press. The field reports the requested route, not its effect: the reply of `mouseMove` reports the route taken and whether the system pointer moved. `finished` resolves when the native request settles, whether it succeeded, failed or was cancelled. Listener failures are logged and do not affect the operation.

Legacy `allowedApps` are imported on first store access and never reapplied after migration. The old configuration can be removed after checking the permission page. Saved grants, remembered denials and the option to ask again are durable; the page still omits conversation-only grants and one-time denials. The Host offers and accepts remembered allow and deny choices only with persistent profile storage. Standalone compositions without a profile retain only process-local decisions; a profile without domain storage refuses authorization operations.

Grant executable paths are optional display metadata. Missing executable paths omit the tooltip; icon queries use `iconPath` when available, otherwise the executable path. Grants without either show the unavailable icon while retaining the application name and ask-again action. Existing stored records remain valid; new records without paths require a reader that supports the optional field. Storage failures still reject authorization and dispatch without substituting temporary permission.

Each record keeps its authorization key and may store `attributes`, a map from provider-qualified names to value lists that includes the reserved `cua.id` list of matched authorization IDs; native results cannot supply `cua.id`. [application-identity.ts](src/application-identity.ts) computes connected groups. A handle stays bound to the record chosen at selection, preferring a saved denial, then a saved grant, then the consent session's refusal, then its grant. Clearing a saved decision updates every member of the connected group in one store transaction. One Agent's concurrent selections with overlapping attributes wait for the earlier decision. Agents in the same conversation share one session grant when they first select an always-allowed application concurrently. See the [permission attributes decision](../../../.agents/notes/implemented/architecture/2026-11-26-cua-permission-attributes.md).

The permission Remote also exposes `ptcConfiguration()` and `enablePersistentPtc()` for shared PTC runtime configuration. Reads inspect the existing runtime and editable profile entry. Explicit writes obtain execution settings from the Node provider's `resolvePersistentExecution` helper and use `configEditor.edit()` to preserve other fields and apply normal Loader reload; an already-persistent runtime is left intact. CUA declares the Node provider as a peer so these settings follow the installed provider version. This setting is separate from system and application authorization.

The provider calls [installCua](src/index.ts) with its prepared helper, connection factory, guidance callback, and startup capabilities. [NativeClient](src/native-client.ts) owns request correlation, byte limits, cancellation acknowledgement, and failure settlement. The platform connector owns startup and connection cleanup. Its typed startup failures preserve their code and diagnostic through request writes and connection shutdown. The shared executor retains one connection per Agent and joins in-flight image writes during disposal. Providers can use `windowRead` to register the authorized connection for a window read and receive its native reply after successful decoding. Reads of helper-cached activity recheck consent before and after the query without taking the desktop operation lock.

The shared executor passes the effective `systemInput` flag to `CuaBackend.getGuidance(kind, systemInput)`, with `kind: 'raw' | 'standalone'`. Return the operation instructions for raw `cua` calls or `cua_run_code` programs respectively; both kinds may return the same text. Shared CUA applies the same capability-specific permission guidance, configured AX read defaults, and maximum click hold to both results.

Providers register connection-owned resource cleanup with `NativeClient.registerCleanup(cleanup)`; the returned disposer unregisters it. While the connection can send requests, the callback receives `canRequest: true` and uses `requestCleanup()` for native cleanup, awaiting its acknowledgement before returning. After forced closure, `canRequest: false` allows local cleanup only. Each resource reuses one cached cleanup Promise when program settlement and connection shutdown both request cleanup.

A request arriving during native cleanup waits for its acknowledgement before dispatch. Cancellation while waiting prevents that request from being sent. Graceful connection closure waits for registered cleanup. Native cleanup refusal or expiry invalidates the connection and its handles; cleanup failures remain visible while connection disposal proceeds. Ordinary native-request timeouts still request cancellation and wait for acknowledgement within `graceMs`. Provider unload drains its owned CUA programs; PTC programs using raw `cua` may continue unrelated work after their held input is released.

`agentPreset` defaults to `ptc`: Agents on that preset receive the raw `cua` tool and PTC guidance; every other Agent receives only `cua_run_code` and its guidance. This includes Standard, Creator, Minimal, and custom presets, Agents without a composed preset, and every Agent of a composition without the preset registry, such as the SDK, headless, and ACP profiles. A base owner uses `agent/created`, `agent-preset/selected`, the loading and unloading of the optional preset registry, and Agent-owned scopes, including Agents already present when the provider loads. It replaces each tool and prompt pair synchronously by identity, registering the raw definition or including the private program registry; unavailable program services withdraw only the program registry, leaving raw registrations intact. A failed update of one Agent after a preset selection or a registry change is logged as a warning and does not stop the updates of other Agents. Agent disposal removes its registrations and releases its retained environment. Provider unload also disposes the dedicated CUA runtime. Set `agentPreset: false` to register the raw `cua` tool globally instead; a Host that mounts the PTC root registry without presets needs this setting to expose `tools.cua`. The Host owns permissions, native connections, and cancellation; preset definitions remain unchanged.

`cua_run_code` is the entry of a private [PTC tool registry](../../core/tool-registry-ptc/README.md) that each program-mode Agent's scope includes, with one isolated Node runtime owned by the CUA provider. Each Agent has a separate retained process selected by its `stateOwner`. CUA registers an environment initializer on that runtime; it installs `cua` once per new process, including temporary escalated runs. Its owner depends only on the runtime and retains the registration while program-tool dependencies reload. Program tools are disposed and drained before the initializer unregisters and the runtime closes. The registry's only binding is the private `cua` operation tool, and it preserves nested policy checks, guards, logs, cancellation, and screenshot delivery. The private tool is absent from the model's direct tool list. While this runtime exists, the provider publishes `ctx.cuaPrograms`: `release(agent)` is the runtime's owner release for that Agent, so its program process exits, a program that is still running fails as aborted, and the next program starts a fresh process whose initializer recreates `cua`, while application grants and native connections stay; the runtime rejects that Agent's programs until the release settles, so the caller holds them back; `screenshotRequestTarget(image)` returns the request-image target a configured `screenshotTarget` selected for a stored screenshot, so a host that forwards screenshots outside a model request delivers the version the program observed.

[The operation schema](src/protocol.ts) is the authority for model parameters and Host-supplied request fields. [Native observations](src/native-observation.ts) decode private window reply fields before updating coordinates and returning public results. Native implementations enforce target identity, window geometry, resource limits, and operating-system access at execution. The permission store owns durable consent separately from the native protocol.

One object facade ([src/api.ts](src/api.ts)) builds a shared `CuaSurface` and derives `CuaApp` and `CuaWindow` from it. The derived factories inject scope parameters and the accessibility and keyboard checks for their scope; the shared base does not branch on application-only capabilities. Within one API instance, the facade keeps one current accessibility snapshot per `appHandle` across every app and window object for that handle. Selection leaves the current accessibility snapshot unchanged. Each explicit `getAccessibilityTree()` invalidates the previous snapshot before dispatch, and element operations use the latest snapshot ID. Only a `CuaWindow` captures screenshots or sends pointer input.

Provider startup capabilities are fixed at installation: platform, methods, app-level accessibility, keyboard scopes, browser support, and coordinate space. The native `getCapabilities` RPC reports runtime permissions and session lock only; `installCua` merges both layers for the model-visible result. The raw RPC remains a common operation representation rather than a capability inventory, so provider guidance states the actions its platform supports.

Check `methods` and `keyboard` in the result of `await cua.getCapabilities()` for the supported operations and input scopes. `pressKey(key, modifiers?)` presses and releases one key while holding the listed modifiers; `sendKeyEvent(key, direction)` sends exactly one key-down or key-up. `typeText` and `paste` deliver literal text at the provider's declared keyboard scope. Keyboard modifier names are plain strings that the provider interprets.


Platform providers import `CuaConfigFields` from `@deepseek-ai/dsh-cua/config` to extend the shared configuration. The root Host entry exports `installCua`, `CuaConfig`, and the Typert-discovered `CuaAccess` service; its `apply()` provides the `ui-cua` system-input and preview preferences. `/client` loads the permission UI through the existing module loader. Separate Host and Client compiler projects keep React, CSS, and browser registrations out of headless imports. `/api` owns the app/window API and its types; `/bridge`, `/native-client`, and `/protocol` retain runtime and platform consumers. `/types` exports only the named types required by generated Remote declarations. The Client uses package-local types. `/typert` supplies Host reflection and `/remote` supplies generated browser descriptors and codecs; permission authority remains on the Host.

The optional browser contribution mounts the native provider's permission Remote and reuses the Plugins activation and configuration slots. The system permission rows remain visible while unknown fields use placeholders; platform-specific guidance updates once the platform is identified. System checks, application decisions, and application icons fill in as each query completes. Application names and actions do not wait for icons; icon positions retain their space. User actions run in order without waiting for pending observation queries. Disposal waits for both actions and queries to settle before releasing the separately owned Remote mount. Known query errors stay visible while management operations or retries run, with their actions disabled. Query errors stay with the affected section, and activation guidance depends only on system checks. The injection layer observes Plugin Manager operations independently of the page. Bundle and row changes pause permission queries and invalidate in-flight results; settlement refreshes observations even after the page closes. Last known errors remain until a successful read. Disposal discards late results. When no native system observation is available, the controller reads the Host plugin inventory to identify an enabled Windows provider so startup helper failures still render the Windows warning layout. If that lookup also fails, the page shows the lookup failure in place of the native query error and offers a retry. It projects queries into the page and setup dialog; reconnects refresh it. Page entry, focus and completed actions read the current permission store. Operation notices live in the shell overlay, so closing the page does not remove them. The provider owns permission checks, persisted decisions, and cancellation; the browser owns no authorization state.
</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [macOS provider](../cua-macos/README.md)
- [Object interfaces](src/types.ts)
- [Scoped surfaces and keyboard input](../../../.agents/notes/implemented/architecture/2026-11-05-cua-scoped-surfaces-and-input.md)
- [Consent storage migration](../../../docs/upgrade-guide/v0.2.1-rc.2/cua-consent-storage/guide.md)

-----

<a id="model-experience"></a>
## Model Experience

### Authorized application operations

#### What the model sees

With the default preset selection, PTC receives `cua` through its existing `run_code` tool and every other Agent, with or without a preset, receives `cua_run_code`. Its description states: “The global cua object is ready to use; retain application and window objects across calls.” Model instructions describe the object API. When an Agent starts with history, a reminder names the affected program tool and tells the model to recreate its object handles. After the runtime closes a retained environment, the Agent receives the same reminder the next time it can call the program directly or through the PTC SDK. PTC guidance includes bridge initialization: initialize once in persistent mode, or at the start of every program in per-call mode. The program binds `tools.cua` for dispatch; ordinary tools are called outside `cua_run_code`. Calls and observations use the same app/window interface and enter normal Session history. The Web card shows the program, nested calls, and screenshots. Platform guidance is documented by the [macOS provider](../cua-macos/README.md#model-experience).

#### Token effect

The selected tool schema and CUA guidance add model input. Native `cua` calls send their result text and admitted screenshot images to the model. In TypeScript PTC and `cua_run_code`, programs select text and images with `inspect`. Retaining an app or window object in the program adds no prompt content.

#### KV Cache effect

Results append to history. Retaining objects does not rewrite previous messages; changing the mounted tools or guidance can change the request prefix.

### Computer-use skill

#### What the model sees

While a native provider's `offerSkill` is `true` and a skill registry is mounted, [`dsh-tool-skill`](../../skill/tool-skill/README.md) lists the `computer-use` skill in the session skill catalog with the description below. The field is `false` by default, so the model sees no catalog entry for the skill until a Cordis configuration file turns it on. `skill(computer-use)` returns the rules in [assets/computer-use.md](assets/computer-use.md), and a `/computer-use` token in the user’s own message injects them: routes that need no UI, what to do when a cua step fails, working while the user is using the computer, asking the user, actions that only the user does or confirms, text read on screen, privacy and traces, and checking and reporting. The rules refer to the disruption levels that the CUA guidance defines.

##### Catalog description (verbatim)

```markdown
Rules for acting on or reading the user’s apps (mail, calendar, chat, browser, file manager, system settings) and accounts, by cua, shell, scripts or app APIs, and for deleting or replacing files the user already had: not disturbing the user, when to ask, what only the user may do, what needs confirmation, privacy, checking and reporting. Load before the first such step, even a read-only one; not needed for work on a code project. Load again after your context has been summarized.
```

#### Token effect

While the skill is registered, the catalog entry adds the skill name and its 485-character description to the catalog message of every session, about 120 tokens by `ceil(characters / 4)`. Each load adds the 13,066-character rules, about 3,270 tokens by the same estimate, as one tool result or injected message. The catalog wrapper, the `skill` tool declaration, and the loaded-skill wrapper belong to `dsh-tool-skill`, and these estimates are not server usage.

#### KV Cache effect

The catalog entry is part of the session catalog message; changing `offerSkill`, or loading or unloading the native provider, while a session runs changes the catalog, which a later step publishes as a catalog update. A loaded body appends to history and rewrites no earlier message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Changing the system-input setting mid-session can append updated CUA instructions and a replacement notice to the next model request, even before the model queries capabilities or attempts input.
- Conversation decisions have no automatic retention limit or deletion when a conversation is removed. Revocation removes permission, while its generation remains to reject older handles and pending approvals.
- Native behavior and desktop validation are platform-owned; consult each provider for supported applications, input restrictions and measured coverage.
- The `computer-use` skill reaches the model only while a native provider's `offerSkill` is `true` and a skill registry is mounted. No CUA tool requires the load; the model decides from the catalog description. The skill is a runtime registration: among same-name skills in one registry layer, a project skill replaces it and it replaces skills from custom and user directories; a same-name skill registered in an Agent preset’s own layer replaces it for that preset’s Agents.
- `agentPreset` selects one preset ID and does not inspect root registries. A custom PTC preset with a different ID receives `tools.cua_run_code` inside its outer `run_code`. The nested program uses the separate CUA environment and `standaloneRunCode` limits; the outer program’s deadline and cancellation still apply. Set `agentPreset` to the custom ID to expose raw `tools.cua` there. Only the matching ID receives the raw form. A Host that mounts the PTC root registry without presets receives the same nested form; set `agentPreset: false` there.
- `cua_run_code` state is in memory only and is separate from PTC state. Process loss, Agent disposal, or provider unload discards it; application consent remains independently stored.
- Persistent variables do not reserve an application across a sequence of operations. Other Agents and the user can change its state. Pointer movement and observations do not restore the previous pointer position; [continuous interaction](../../../.agents/notes/implemented/architecture/2026-10-13-cua-continuous-hover.md) uses no cross-call ownership.
- Element IDs are opaque strings from the application's current accessibility snapshot. A later read on any window of the same application replaces the current snapshot, so callers must use IDs from the latest tree; an old string may be reused for a different control. Screenshots or pointer input require an explicitly selected window.

-----

<a id="dev-note"></a>
### Dev Note

None.
