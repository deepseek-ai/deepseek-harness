---
description: "Inspect and operate native macOS applications through scoped app and window objects."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-macos

English | [中文](README.zh.md)

## Summary

Inspect macOS permissions, select running applications and windows, read accessibility trees, capture screenshots from a selected window, and send input. By default, Standard, Creator, and Minimal use retained objects through `cua_run_code`. PTC uses its existing runtime. The built-in Chat preset excludes CUA tools. The Swift helper uses macOS frameworks directly and adapts selected MIT-licensed Cua Driver behavior. The [shared CUA package](../cua/README.md) owns tool registration and the dedicated runtime; this provider owns native operations.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

The helper supplies bounded 64-pixel PNG application icons for permission prompts and saved-application lists. An installation without readable artwork uses the system's generic application icon, while a saved target that no longer exists has no icon. Icon reads do not launch an application or inspect its windows; icons do not determine reusable consent.

The helper runs through LaunchServices as an independent application: `DSH Computer Use.app` for release builds and `DSH Computer Use Dev.app` for source builds. Accessibility and Screen Recording permissions belong to this application. Permission guidance uses the responsible application’s bundle URL, identifier, filename, and system icon captured at startup; unavailable system attribution falls back to the independent helper’s own bundle. Dragging and Finder selection read the current on-disk bundle identifier and executable through the application-discovery reader. The page and guide both display the application’s `.app` filename. Existing connections retain their running application generation when another build updates `current.json`. When bundled inside another `.app`, it starts from a verified standalone copy; see [application storage](native/README.md#build-and-service).

Permission requests open the selected privacy pane and a native floating guide. The guide selects the largest settings window once and follows that window by ID. It uses the normal window level, ordered immediately above the selected window so authentication dialogs remain above it. The guide opens below Settings when space permits, then tries the top and sides. On crowded displays it sits near the top, leaving the list footer accessible. Placement reads window bounds without requesting Accessibility access. The guide stays hidden until the settings window is identified; a failed settings-open request displays manual navigation instructions independently. A soft blue shadow outlines the rounded panel. The latest request replaces the shared guide, and only its owning connection can close it during cleanup. Navigation is attempted even when the application is unavailable, and the page reports that failure. Already-granted permissions open settings without a guide; explicit settings navigation dismisses previous guidance. A rejected settings-open request reports `SETTINGS_UNAVAILABLE`; missing or replaced application targets report `APPLICATION_UNAVAILABLE`. System Settings owns drag acceptance and any relaunch requirement.

The provider resolves guide and recovery copy from the current Client language, with English for unsupported languages. Hover over the application row to highlight it, then drag it directly into the permission list and enable its switch; enable the existing entry when already listed. The guide hides during dragging, closes when a drop is accepted, and returns after a canceled or rejected drag. The back button closes it and returns to the previous application. Right-click the row, or click it for keyboard focus and press Return or Space, to reveal the bundle in Finder. While you drag the Settings window, the guide groups drag events by display frame and aligns once more on release. Between drags its display link stays paused. The guide also checks permission and window position every `permissionPollIntervalMs` (default 1000 ms), and closes after a confirmed grant, dismissal, disappearance of the settings window, or its owning connection’s cleanup. Dragging does not establish consent. Follow any macOS quit-and-reopen prompt; the shared helper is not automatically terminated.

-----

<a id="use-this-package"></a>
## Use this package

`getAccessibilityTree({ showDiff: true })` starts a numbered tree for the selected app or window. Apply subsequent edits in order to reconstruct the current visible tree. `~ID` updates the row body. `+ID` inserts a row and `>ID` moves the existing subtree without changing its IDs. A position immediately after the ID, such as `7^3` or `7>4`, places row 7 first under parent 3 or immediately after sibling 4; `^root` places it first among roots. Contiguous insertions share an anchor: use indentation to place each bare `+ID` as the first child of the previous added row or after its most recent added sibling at that depth. The final removal ranges list every deleted ID. Apply the current focus or selected-text summary in place of the previous one, clearing it when absent. Use only current actionable IDs for input. Omit the option or pass `false` for a full tree, which renumbers an active series. Incomplete observations, failures, and incompatible read options or tree framing require a fresh baseline.

This package is an optional macOS dependency. For local development, run `pnpm --dir packages/computer-use/cua-macos run build:native` to generate an ad-hoc-signed application and `current.json` under `native/bin`. Release packaging requires `--identity "Developer ID Application: <name> (<team>)"` and notarization; see [native build and service](native/README.md#build-and-service). Installed packages preserve the distributed signature. A package inside an Electron `app.asar` archive reads its application from the sibling `app.asar.unpacked` directory, which the Desktop installer populates; an installed package without the application fails preparation with an error naming the expected directory. Source preparation requires Swift and Python 3 from Apple Command Line Tools.

For repository Web use, enable [Computer Use](../cua/README.md) in Plugins. This prepares the local executable on macOS 14 or later. Subsequent builds check it while the existing Web profile keeps Computer use enabled. Disabled profiles do not prepare native components. Explicit source composition is also available:

```sh
pnpm dsh headless --patch packages/computer-use/cua-macos/examples/macos.cordis.yml --dump-config
```

The dump command checks profile composition without a model request. For a real task, replace `--dump-config` with a prompt and configure the profile’s model credentials. The overlay mounts the computer-use registry and this provider; remove an existing competing provider before using it. The helper needs Accessibility permission for AX/input and Screen Recording permission for capture; use the Computer Use permission page to open System Settings and add the helper. Source builds use the bundle filename `DSH Computer Use Dev.app` and declare `DSH Computer Use Dev` in Info.plist; select the development entry when granting access. `getCapabilities` returns the provider’s declared capabilities with observed permissions and session lock state. Locked or unavailable desktop sessions reject UI observations and input before dispatch; the user must unlock macOS before resuming. `listApps` lists running applications. `cua.getState().apps` comes from `listApps()`. `findApps(query)` searches standard macOS application directories by name, bundle ID or absolute path. An empty string or null lists all scanned installations; use a non-null `identity` to distinguish copies sharing an ID. `getApp` selects a unique name, bundle ID, path or running PID, obtains application consent, and launches a stopped app in the background when needed. A stopped application’s bundle identifier and executable path are read from disk before approval and rechecked before and after launch; applications without a bundle identifier use their canonical executable path for reusable consent. When a selector resolves to an installation, `getApp` matches its executable path to running processes, regardless of their localized names. If launch is needed, macOS opens that installation and can reuse a process started during approval. The helper waits for launch to complete before reporting the running state. A post-launch verification failure expires the pending handle but can leave the process running; inspect running applications before selecting a fresh handle. The returned object does not read AX or activate the app. Launch cancellation may leave the application running. Model guidance starts with background observation and input, without activation during initialization or before each action. Use `app.show()` to display the running app. It keeps an already visible window in place, restores a minimized window when available, or asks the app to reopen once and returns the visible window ID. `window.show()` acts only on its original window ID. If the window was closed, use `app.show()` and select the returned window. Showing prefers background restoration and returns focus after a temporary switch. In Stage Manager, a window in the strip is added to the current group. The helper verifies its full size after returning focus. Use `app.activate()` to keep the app in front.

Source builds default to `sourceSigning: ad-hoc`, without creating certificates or keychains. Changed binaries can require new permission grants. To reduce repeated grants during rebuilds and across worktrees, select an existing certificate and its absolute keychain path in the DSH home’s `cordis.patch.yml`; `cua-macos` is the entry ID loading `@deepseek-ai/dsh-cua-macos`:

```yaml
- id: cua-macos
  config:
    sourceSigning:
      identity: "<certificate SHA-1 fingerprint>"
      keychain: "/Users/<user>/.cua-macos-keys/dev/signing.keychain-db"
```

`identity` is an existing certificate name or SHA-1 fingerprint; `keychain` is a required absolute path. Developers own creating and unlocking the keychain; builds only use the selected certificate. Preserve the entry’s other configuration fields when merging this patch. The repository’s [developer signing skill](../../../.agents/skills/dsh-cua-macos-signing/SKILL.md) guides Agents through creating, reusing, and removing identities under `~/.cua-macos-keys/`, with only their selection stored in DSH home.

| Field | Default | Meaning |
| --- | --- | --- |
| `agentPreset` | `ptc` | Register raw `cua` for this preset and `cua_run_code` for other Agents while its [program services](../cua/README.md#use-this-package) are available. `false` registers raw `cua` globally. The preset’s tool restrictions still apply. |
| `offerSkill` | `true` | Register the [`computer-use` skill](../cua/README.md#computer-use-skill-switch) while a skill registry is mounted. |
| `standaloneRunCode.runtime` / `standaloneRunCode.executor` | shared Node / PTC limits | Resource, launch, and nested-call settings for the dedicated CUA runtime; see [CUA](../cua/README.md). |
| `screenshotTarget` | unset | Fixed `{ longEdge, maxBytes }` request-image target for screenshots. Unset resolves the target from the Agent's model route and refuses capture when that route declares no image input. |
| `allowedApps` | `[]` | Legacy path/signature grants, imported once for removal; they do not authorize new bundle-ID identities. |
| `helperPath` | package-owned executable | Absolute executable inside the signed helper `.app`; a bare binary fails with `NATIVE_APPLICATION_REQUIRED`. |
| `blockSystemInput` | `false` | Hide and reject explicit system input, including previously approved use. |
| `requireSystemInputApproval` | `true` | Ask once per session before explicitly requested system keyboard or mouse input. |
| `sourceSigning` | `ad-hoc` | Source signing: `ad-hoc`, or `{ identity, keychain }` for an existing certificate and keychain path. Ignored for installed packages and `helperPath`. |
| `buildTimeoutMs` | `300000` | Maximum native preparation time. |
| `timeoutMs` | `30000` | Per-operation deadline; cancellation can leave partial input. |
| `simulateUserInput` | `false` | [Simulate user input](../cua/README.md#simulate-user-input) for all Sessions using this provider. |
| `recentActivityWindowMs` | `30000` | Watch duration in milliseconds after each window use. Set to `"off"` to disable watches for this connection. |
| `inputGap.show` | `{ quietForMs: 500, maxWaitMs: 2000, events: keyboard }` | Before showing a window. |
| `inputGap.activate` | `{ quietForMs: 1000, maxWaitMs: 4000, events: keyboard }` | Before activating an application. |
| `inputGap.useSystemInput` | `{ quietForMs: 500, maxWaitMs: 1000, events: all }` | Before dispatching system keyboard or mouse input. |
| `connectTimeoutMs` | `5000` | Deadline for connecting to or starting the shared helper. |
| `permissionPollIntervalMs` | `1000` | Interval in milliseconds between permission and position checks while the native guide is open. |
| `screenshotTimeoutMs` | `5000` | Screenshot deadline including queue time, capped by `timeoutMs`. |
| `axTimeoutMs` | `3000` | Deadline per Accessibility system call, configured independently of the complete operation. |
| `maxRequestBytes` / `maxResponseBytes` | `1048576` / `33554432` | UTF-8 request and response limits. |
| `maxClipboardBytes` | `33554432` | Maximum original clipboard bytes preserved during a paste; oversized contents reject before replacement. |
| `pasteReadTimeoutMs` | `1000` | Clipboard read deadline after the Paste command returns; expiry reports `PASTE_NOT_CONSUMED`. |
| `maxAppMatches` | `20` | Maximum matches for nonempty searches; broader queries reject. Empty-string and null queries bypass this count limit. |
| `maxElements` / `maxDepth` | `5000` / `50` | Defaults for tree reads. Each read can raise or lower either value. Paste menu discovery always uses the configured limits. |
| `maxClickHoldMs` | `5000` | Maximum explicit click hold in milliseconds; accepts nonnegative integers. Zero only permits immediate release. |
| `dragDurationMs` / `dragSteps` | `400` / `20` | Duration and movement segments for a drag. |
| `textEventIntervalMs` | `0.25` | Delay after each Unicode down/up event, from 0 to 999 ms. Keystroke timing is independent. |

A window accessibility read or screenshot watches for input from the start of sampling. A successful read keeps the watch. A failed refresh preserves the previous watch and its original expiry. Dispatching an action to an identified window also starts a watch for that Session. Using the same window again renews the watch. The first external mouse button press, scroll, keyboard input or action dispatched by another Agent on that window consumes the watch. Before each model request, the provider combines authorized hits into one reminder, listing each window once per source. A single window with a single source keeps its individual reminder text. A running program continues.

Each Session watches its windows independently. Watches expire or end on disconnect. Keyboard input uses the receiving process’s focused window at dispatch. Text input follows focus changes within a call. If the app cannot report focus changes, only the first and last characters are checked. For external key events, the listener uses the event’s window number when available and otherwise checks the target process’s focused window. It skips input it cannot attribute to a window. The last watch ending stops the listener. Notices contain only the window ID and input source.

Each `inputGap` action accepts independent overrides. Set `events` to `keyboard` for key presses, releases and modifier changes, or `all` for any desktop input, including pointer movement and scrolling. The helper checks immediately, every `quietForMs` while busy, and at `maxWaitMs`. It dispatches on the first quiet check, including after approval. For example, to allow more time for the pointer to settle after approval, set only the following field in the plugin’s `config`.

```yaml
inputGap:
  useSystemInput:
    maxWaitMs: 1500
```

Three errors mean the action was never dispatched. `USER_ACTIVE` means the selected input was still active at the last check. `DESKTOP_QUEUE_TIMEOUT` means the action could not acquire the desktop slot in time. `INPUT_GAP_TIMEOUT` means a delayed check could not confirm a full quiet interval by the deadline. Stop steps that depend on the refused action.

User input during an admitted drag is considered when admitting the next action. A drag posts its release at the endpoint unless the gesture itself fails or the task is cancelled. Releases and cleanup bypass admission. Disabling window activity notices still permits these checks.

The [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-cua-macos) lists all fields. Native tool calls use `{method, params}`; the complete method-specific schema is exposed to the model. `getApp` returns the `appHandle` used by every app-targeted operation, and `app.getWindow(windowId)` returns the object that owns screenshots and pointer input.

`pressKey(key, modifiers?)` presses and releases one key. For shortcuts, pass held modifiers separately, as in `pressKey('a', ['command'])`. Pressing a modifier itself, as in `pressKey('shift')`, sets its flag on press and clears it on release. A symbol that the US keyboard layout types with Shift, such as `+`, `?`, or `~`, sends Shift with its key, and `plus` names `+`. `sendKeyEvent` refuses these names; send `shift` and the unshifted key as separate events. For `pressKey`, `click`, and `drag`, use `command`, `shift`, `option`/`alt`, `control`/`ctrl`, or `fn`. Only `pressKey` accepts `cmd` as a modifier alias for `command`. `typeText` sends literal text, including its line breaks and tabs. Use the App object's `pressKey` for a short press.

Each platform chooses its own preferred key names and aliases. A name may be unavailable on another platform or refer to a different key. For example, `Delete` means `Backspace` on macOS and `ForwardDelete` on Windows.

[Key names on macOS](native/Sources/CuaNative/KeyChord.swift) ignore case. Held keys use their preferred names. Use `Numpad0` through `Numpad9` for keypad digits. For example, `KP_1`, `Keypad1`, and `KP1` all appear as `Numpad1`. Use `NumpadAdd` or `KP_Add` for keypad addition. Use `ArrowLeft` for `Left` or `Left_Arrow`, `PageUp` for `Page_Up`, and `-` for `minus`.

For a long press, call `app.sendKeyEvent('w', 'down')`. Explicit key and mouse downs remain held across programs and turns until an explicit up releases them at their saved target. Successful programs report remaining holds in a system reminder, including the target and actual input mode. Program failure, user cancellation, connection closure, reset and disposal release owned keys and buttons together in reverse dispatch order. Complete `pressKey`, `typeText`, `click` and `drag` operations retain their immediate cleanup.

Agent disposal and plugin unload cancel and await the complete tool call, including image admission and attachment storage. An image write already in progress must settle before disposal returns; a canceled call cannot return a successful screenshot.

Application consent is enforced before AX reads, window-title reads, screenshots, activation, and input through the CUA tool. The first selection asks the human for session access, denial, or saved access when profile persistence is available. Session access is stored by conversation and application identity and survives DSH restart and Computer Use disablement. Other conversations require their own consent. Application identities use the case-sensitive bundle identifier, so versions and copies at different paths share consent and revocation regardless of signing. A valid running bundle identifier remains sufficient when the operating system cannot supply the running executable path. macOS application metadata supplies that path, so applications that run from a temporary code-signing copy, such as Google Chrome, remain selectable; the kernel process path supplies it only for processes without that metadata. An available path must still match the selected target. Process-instance and window ownership checks remain mandatory. Without a bundle identifier, consent requires the canonical executable path. Restarting or updating at that path retains consent; moving or copying the executable to another path requires a new decision. This policy does not authenticate the publisher: another program declaring the same identifier, or replacing an approved executable at the same fallback path, inherits consent. Denial prevents repeated prompts in that session. Revocation reads and removes saved access in the same queue as grant creation, invalidates each affected Agent connection, and awaits its native cleanup without replaying input. Every app handle on those Agent connections becomes unusable; other applications need fresh selection, but their session and saved grants remain reusable. These checks govern CUA calls; persistent PTC and separately authorized shell tools are not an operating-system sandbox.

Raw `getState` exposes validated state fields and the complete text for the requested disclosure options. The native helper also returns structured element diagnostics with opaque string `elementId` values for native checks; the tool projection omits that duplicate array from model text and structured tool values.

AX observations show menu-bar entries by default. Use `app.getAccessibilityTree({ includeMenus: true })` to expand menu contents and `app.getAccessibilityTree({ details: true })` for identifiers, global-point bounds and complete action names. These options also apply to raw `getState`. Every read replaces the application's current snapshot; use element IDs from that read. Pass `maxElements` or `maxDepth` to override either configured limit for one read. Truncation identifies the reached limit. Unreadable children have separate markers in the tree and set the optional raw `hasUnreadableElements` flag. A marker beside an observed control does not prevent acting on that control by its element ID. When an action must search again, macOS recovers readable children using the same range reads as observation.

Values and placeholders are separate. Named, stateful or actionable groups and scroll areas retain their own rows. Repeated names, descriptions and help text on one node are shown once. Values, placeholders and URLs keep their distinct meanings even when their text matches; body text shared by distinct nodes remains intact. Writability is explicit on relevant controls, including `AXIncrementor`; `unknown` means the system did not report it. Missing optional state fields do not imply false. During tree observation, an AXValue or AXSelectedTextRange writability probe returning -25200 leaves that field unknown and preserves the remaining nodes. Actual writes remain strict; permission, communication and invalid-element errors still propagate. UTF-16 ranges outside the observed value are marked unavailable. Compact tree labels can omit AppKit target and selector details. Pick an exact name from `win.listActions(elementId)`, read `win.getActionSchema(name)` to see whether it requires an argument, then call `win.performAction(elementId, name, argument?)` with the direct value. A schema queried by name can describe the allowed types but cannot report a particular control’s numeric limits.

Call `inspect(await app.getAccessibilityTree())` to display the tree, or filter the returned text and pass the matches to `inspect`. Text inspected before a later screenshot failure remains visible.

Screenshot diagnostics use `[cua-screenshot]` records keyed by the tool request ID. Native phase records return over the originating Agent connection and cover window/AX geometry checks, system capture, PNG/Base64 encoding and response writing. Host debug logs add dispatch, reply and cleanup timings. Each request retains at most 8192 bytes of complete diagnostic records, with explicit truncation; screenshot failures append these records to the error for Session export. Records contain stages, timings and error codes, not window titles, AX text or image bytes.

Native preparation serializes building and signing with a file lock. It retains complete applications under content-addressed `native/.build/prepared` directories and atomically selects a generation through `current.json`. Existing connections retain their application; identical builds reuse its files, and corrupted copies are rejected. Cancellation and failure finish managed process cleanup before releasing the lock.

### Connect an external execution environment

To run through persistent PTC, add `--patch packages/computer-use/cua-macos/examples/persistent-ptc.cordis.yml` after the macOS overlay. This provider keeps variables for the live Agent and applies the selected file sandbox policy. The caller imports the bridge and supplies the current authorized `tools.cua` binding. Persistent PTC receives an installation-owned bridge file URL in its CUA instructions, so the project does not need to install this package. The example below is for an external host that resolves the package from its own installation and supplies `tools`. When available, `cua_run_code` already supplies the global object and retains variables through the [shared CUA package](../cua/README.md):

```javascript
import { connectCua } from '@deepseek-ai/dsh-cua/bridge'
const cua = connectCua(() => tools.cua)
const app = await cua.getApp("com.apple.TextEdit")
const windows = await app.getWindows()
if (windows.length === 0) throw new Error("Open a TextEdit window first")
const window = await app.getWindow(windows[0].windowId)
inspect(await window.getScreenshot())
```

An independent floating panel has its own window ID. Select it from `app.getWindows()` to capture or click the panel.

Use the `cua` API to discover and select the application (`listApps`, `getState`, `findApps`, `getApp`); use the selected app to activate it, enumerate its windows, and select one. Window selection is required for screenshots and pointer input, not only when several windows exist. `getApp` and `app.getWindow(windowId)` return without reading AX; choose the window from `getWindows()` by its title and bounds.

`getWindow` sends no native request; screenshots and pointer input reject a closed or foreign window. Read `getAccessibilityTree()` explicitly before element operations. Screenshots do not require a successful AX read. All coordinate input, including normalized coordinates, requires a successful AX observation covering the window or a screenshot; absolute pixel coordinates require a delivered screenshot. An owned window without an AX surface returns an empty snapshot only when window and sheet discovery completes without unreadable elements. Within one API instance, the facade keeps one current accessibility snapshot per application handle, shared by every app and window object for that handle, including repeated selections. Reading any window replaces that snapshot; element operations use the latest snapshot ID, so use IDs from the latest tree and do not assume an older ID still identifies the same control. Local invalid AX nodes return a successful partial snapshot with explicit unavailable-branch markers; raw state includes `hasUnreadableElements: true`. These branches have no element IDs and unknown contents; inspect them with a screenshot. Fatal observation errors publish no snapshot. See the [native observation and error semantics](native/README.md#observation-and-input) before handling errors; do not repeat preceding input automatically. Window objects own screenshots and pointer input. Keyboard methods stay on `app` because input follows the app’s current focus.

Ordinary `mouseMove(target)` defaults to AX hover. Without both `AXShowAlternateUI` and `AXShowDefaultUI` on an enabled target or ancestor, it returns `HOVER_UNAVAILABLE` without prompting. Only when the task requires physical movement should the main task call `win.mouseMove(target, { useSystemInput: true })`. On approval the Host rechecks the window and point and dispatches this move. Pass `useSystemInput: true` on every physical move. Later explicit moves reuse the decision until the session closes or DSH restarts. For a position or element, omitting the option or passing `false` uses AX. Refusal sends no input. With `moveBy: true`, the window receives a motion event at its center or a drag at the held button’s press point. Some apps ignore background events. Only `useSystemInput: true` sends motion through the system at the current pointer over the foreground window. Both routes preserve the system pointer position. Use `moveBy` for applications that consume relative motion, such as games with mouse capture. For ordinary windows and menus, use absolute coordinates or element IDs.

`win.toggleMouse(button, direction)` defaults to window events. Down must hit the selected foreground window. After a window-directed `moveBy` drag, up uses the original press point in the window even if the cursor or window moves. Without a drag, up uses the current cursor position. For system button state, pass `{ useSystemInput: true }` on down; this shares the drag approval. Up always uses the saved route, even after focus changes or window closure. System-button cleanup still releases at the current pointer if the original process exits. PID-directed release verifies the saved process identity and skips an exited or reused PID.

By default, drag posts mouse events to the target window. For controls that need system button state, use `win.drag(from, to, { useSystemInput: true })`. This shares the session permission for system-pointer moves. The start and path must hit the foreground window. Cancellation or loss of the target releases the button at the last posted point.

With **Allow requests to use the system mouse and keyboard** on (the default), `useSystemInput` selects the route for one `mouseMove`, `toggleMouse`, `click`, `drag`, `pressKey`, or `sendKeyEvent`. Omitted or false keeps accessibility or process-directed input. True uses the system keyboard and mouse queue and requires the selected foreground app; system pointer actions also check an unobscured target window and return `WINDOW_OBSCURED`, naming what covers the point, the covered area and an alternative, when another window or the Dock receives the pointer there. System clicks and drags press requested keyboard modifiers, dispatch the mouse gesture, then release the mouse before releasing modifiers in reverse order, including on cancellation. Already-held system keys return `INPUT_BUSY` and are not released by a new operation. `pressKey` takes options as its third argument; `sendKeyEvent` down and up must select the same route, and up can release after focus changes. `typeText`, `paste`, `scroll`, and AX actions retain their fixed routes.

`paste(text, { format: "text" | "html" })` temporarily publishes the requested clipboard format and invokes the application’s enabled standard Paste menu command. It keeps the temporary format until a pasteboard reader requests its data, then restores every captured original format while it still owns the clipboard, preserving a later copy. Paste operations share a cross-process lock and cancellation joins helper cleanup. A forced process exit can prevent restoration. Unsupported Paste commands fail without typing fallback; `typeText` remains separate key-event input.

`selectText` selects a unique literal occurrence or places the cursor before/after it through writable `AXSelectedTextRange`. Adjacent prefix/suffix disambiguate repeats. Selection preserves the remaining text and formatting, and verifies the resulting UTF-16 range; unsupported, missing, ambiguous or changed text fails without keyboard fallback. AX text includes `selectionWritable`, selection ranges and selected text when available.

Screenshot capture requires an attachment store and a resolved model route declaring image input. The shared attachment admission validates canonical Base64, the raster and its configured capacity, then stores the image once. Native data remains available to programmatic callers; model content carries coordinate metadata and the durable image reference. Response byte limits apply before parsing.

Use `win.click(id)` to send mouse events at the center of an element, or `win.click([x, y])` to click a point. For both `click(id)` and `mouseMove(id)`, the element must belong to the selected window. Prefer `invoke(id)` for a background control’s default action. By default, clicks can be sent to background windows without moving the system pointer. Some apps ignore them. Mouse clicks on system Open and Save sheets are routed to their verified panel-service window. On macOS 14.2 and later, a window screenshot excludes its attached window group so the image uses the selected window’s bounds.

Absolute coordinates for `mouseMove`, `click`, and `drag` use `[x, y]` tuples; `scroll` uses named `x` and `y`. All use pixels in the latest returned screenshot. Pass `normalized: true` for integer thousandths of window width and height, from 0 to 999; omission or `false` uses pixels. Normalized input can use a successful AX read or screenshot, while absolute input requires a screenshot. The Host maps the delivered image to native points, including attachment and model-request resizing. A value of 999 remains inside the window edge. Coordinate options do not apply to element IDs. A width or height change since the latest observation returns `WINDOW_CHANGED` before input, including raw coordinate calls without a snapshot ID; read fresh AX or take a new screenshot before proceeding. Window movement alone preserves window-local coordinates. Capture and pointer input reject known disagreement between the selected window’s accessibility frame and displayed bounds with `WINDOW_CHANGED`, before posting pointer events. This includes Stage Manager transformations when AX retains the full window frame. Read fresh state; any activation or window raise remains explicit. Advertised AX actions remain available. Missing AX geometry retains the AXless path and does not establish that a transformed window can be operated.

Retained objects resolve the current tool binding on every call. The external runtime owns persistence, imports, cancellation and completion-value serialization. Screenshots return stored `Image` values for explicit display through `inspect`. A caller with another program dispatcher can build objects through `createCuaApi(dispatch)` from `./api`.

An AppKit sheet can appear in its document window’s tree with a separate window ID. For pointer input on the sheet, use `app.getWindow(sheetId)` and an element ID from that window’s tree. Keyboard input follows a system Open/Save panel only when the application’s focused sheet identifies one Apple panel-service window and that service still focuses the same panel. Unrelated or ambiguous remote recipients fail before dispatch.

Element clicks use opaque element IDs from the current snapshot. Left clicks support a single or double click; right and middle clicks support one. Click and drag options accept a button and modifier names. Drags hold that button and carry its modifiers through every movement and release. AX text marks disabled controls, `valueWritable=true`, and available `selected` state. Actions report dispatch, not application success. A visual pointer or click marker can be rendered independently of input; AX actions do not require moving the system cursor. Window-directed mouse input can still change application focus, selection or dialogs. Read state after input. `STALE_APP` requires acquiring the application again; `STALE_SNAPSHOT` requires a fresh AX read. Request timeout/cancellation waits for native acknowledgement and preserves usable handles. Missing cleanup acknowledgement closes that Agent’s connection. A screenshot RPC still awaiting its system callback occupies the single capture slot; further screenshots return `CAPTURE_BUSY`, while AX and input remain available. A late capture result is discarded, and its real completion releases that slot. Only an unresponsive operation or failed cleanup can invalidate the shared process and all its handles. Never retry uncertain input automatically. Closing an Agent releases its connection and AX references, without undoing changes to applications.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The shared helper's `HeldInputs` records connection, process generation, application/window and actual input route before dispatch. One lock orders posts, state queries and releases. Program middleware queries native state after successful execution and defers a logged reminder to the outer tool result. Failure and cancellation close input admission and await `releaseHeldInputs` using an independent bounded request. Native connection shutdown cancels and joins in-flight work before fallback release. A killed host relies on that disconnect path; host callbacks cannot be guaranteed.

Through `cuaCompanionLauncher`, the Host requests `startCompanion` with kind `app-cast` and a listening Unix socket. The helper application verifies and starts its signed `Contents/Helpers/dsh-app-cast-helper` child with the socket as standard input and output, and replies with `{ ready: true }` after the child writes its capture protocol handshake to that socket. macOS attributes screen capture to the helper application, so previews use its Screen Recording grant. Closing the control connection stops the child. When the provider begins unloading it rejects new companion starts and waits for existing control connections to close.

<details>
<summary>Dispatch and resource ownership</summary>

The object facade translates app/window methods into JSON operations. Within one API instance it keeps one current accessibility snapshot per application handle, while the native helper retains its own application and optional-window snapshots behind it. The bridge routes operations through the normal tool pipeline, preserving authorization, nested logs and image admission. Agents and Hosts belonging to one user share a helper for the same native build. Each connection retains independent handles, snapshots, configuration and cancellation state; desktop operations use a global queue. The managed launcher transfers service lifetime to these connections, and the helper exits after the last connection finishes cleanup. Process locks cover both build identity and the real executable path, preventing duplicate startup and path collisions after a running executable is replaced. Native handles bind a process identity to its kernel start time, and snapshots retain native AX references only inside that helper.

[Zod operation definitions](../cua/src/protocol.ts) own model parameters and separately declare Host resource fields and private continuations. Public data types derive from those definitions. `pnpm exec tsx packages/computer-use/cua-macos/native/generate-protocol.ts` generates the native JSON Schema and Swift field/enum admission tables; the package test lane checks freshness and rejects Host-only fields at model admission. Native target validation, resource limits and operation behavior remain enforced at execution.

[AX text formatting](native/Sources/CuaNative/AXTextFormatter.swift) consumes already-read node data. The AX walker alone assigns opaque element IDs and retains native references, so formatting owns no second snapshot or target registry.

Native request IDs match the logged tool call IDs. Successful activation results retain foreground request details and immediate before/after focus observations in the raw tool result. An already-frontmost app skips redundant activation. Unknown observations retain the requested operation. These observations do not establish who caused an unrelated focus change or verify completion.

Node roles and metadata share one AX batch per observation. Transparent containers omit their own text and bounds while their children remain traversable. Unsupported batching retains individual attribute reads. AX traversal visits each native identity once, including proxy references that compare equal, so cyclic accessibility children cannot repeat whole subtrees. The [source manifest](native/upstream.json) records adapted upstream behavior and local Swift modules. AppKit runs on the main event loop; a separate serial executor owns AX references and synchronous input. A request retains exclusive execution through capture and response delivery. No invariant companion is published: there is no independently projected registry or durable evaluator state to reconcile. Protocol validation, target identity and resource cleanup are checked by their owning implementations.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer-use registration](../computer-use/README.md)
- [Native protocol](native/protocol.schema.json)
- [Object interfaces](../cua/src/types.ts)

-----

<a id="model-experience"></a>
## Model Experience

### Native application operations

#### What the model sees

The configured PTC preset receives one `cua` operation tool with method-specific parameters through `run_code`. In presets that expose `cua_run_code`, the global `cua` object is ready to use and the program binds only `tools.cua`. The block below shows the default PTC guidance. Turning off system input requests changes level 1 to say that requests are disabled and removes the approval rules, `useSystemInput` options and system input timing requirements. The PTC guidance uses `tools.write`, `tools.grep`, and `tools.read` for large AX trees. The `cua_run_code` variant uses `node:fs/promises` to save a tree and ordinary session tools outside the program to search it; initialization and program instructions are selected by the [shared CUA package](../cua/README.md#model-experience).

##### PTC operation guidance (verbatim)

```markdown
macOS: accessibility tree operations are available at app or window level. Simulated keyboard input is available at app level. Simulated mouse input is available at window level. pressKey, click, and drag accept command, control (or ctrl), option (or alt), shift, and fn. pressKey also accepts cmd for command. For pointer input on a sheet, select its window ID with app.getWindow(id). For menu items outside a window, use app.invoke(id). findApps searches /Applications, /System/Applications, and ~/Applications. Use the Computer Use permission page to grant the helper application Accessibility and Screen Recording permissions in System Settings. Native window and AX bounds use macOS points, while delivered screenshots carry their own pixel dimensions. show() restores a window on its own Space without taking focus; app.activate() may switch Spaces. Stage Manager can present reduced window geometry; explain any required foreground step before calling app.activate() or performing an advertised AXRaise action.

Use cua to observe and operate native applications. Always use cua.getCapabilities() to confirm whether a specific API is available on the current platform; its reported capabilities take precedence over availability statements in these instructions. All methods are async. Actions report dispatch evidence, not verified completion. If sessionLocked is true or an operation reports SESSION_LOCKED, stop UI actions and ask the user to unlock the desktop session; null or unknown means verify a usable unlocked desktop session first. cua.getApp requests user consent; if access is denied or revoked, stop using that application until the user explicitly permits another request, and never bypass a refusal or switch tools to avoid it. Never replay uncertain input without a fresh observation.

Computer Use actions have four levels of disruption:

1. **Level 1 — System input.** The action uses the system mouse or keyboard and can interrupt the user’s own input. You can request system input.
2. **Level 2 — Foreground focus.** Activating the target app takes focus from the user’s current window. This does not prompt for approval.
3. **Level 3 — Background window restore.** Restoring a minimized window changes the desktop layout without taking focus. Other windows may still cover it.
4. **Level 4 — No interruption.** The action runs in the background without restoring a window, taking focus, or using the system mouse or keyboard.

Use the least disruptive action that can complete the task. Start in the background. When a control in the current accessibility tree has the default action you need, prefer invoke(id) over click(id) or a coordinate click. invoke usually does not require activating the app. It never moves the pointer. If a minimized window must be visible, use window.show() to restore it in the background (level 3) and check its state. Use app.activate() only when the operation needs the foreground (level 2); explain the focus change first.

System keyboard or mouse input is the most disruptive option (level 1). Pass useSystemInput: true only when less disruptive actions cannot complete the task. Omitting the option or passing false uses the provider default. When approval is enabled, the first explicit system input requests permission; otherwise it executes immediately. The approval question interrupts the user; approval or refusal lasts until this session closes or DSH restarts. Approval does not change later calls: pass true on each system operation. If the user dismisses the request, ask again only if they request it. Wait for an outstanding request to finish. Subagents cannot request system input.

Call inspect(...values) to display selected observation results.

Signatures show resolved return values after await. ActionResult = { dispatched: boolean, foregroundChanged?: boolean | null }; foregroundChanged is omitted when not sampled and null when the sample is unavailable. JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }; numbers must be finite. App is the application object with readonly app.appHandle: string (opaque) and the methods listed below for app level. Window is the window object with readonly window.windowId: string and the methods listed below for window level. Window IDs are opaque provider-issued strings; preserve them verbatim.

CuaAppInfo = { id: string, displayName: string, identity: string | null, isRunning: boolean, pid?: number }. Pass id unchanged to cua.getApp. For entries sharing the same id, pass identity unchanged or String(pid), when available, to select the intended entry. On macOS, identity comes from the canonical application bundle path. For installations sharing an id, pass their non-null identity unchanged to cua.getApp. To select a specific running instance, pass String(pid); instances of the same installation can share both id and identity. Running records include a pid; stopped records omit it.

Supported modifier names depend on the platform and the operation; see the platform guidance.

Setup and discovery:
- cua.getCapabilities() -> { platform: string, permissions: { accessibility: boolean, screenRecording: boolean }, appLevelAccessibility: boolean, systemInput: boolean, keyboard: ('app' | 'window')[], sessionLocked: boolean | null, methods: string[], coordinateSpace: 'screenshot-pixels', browser: false } — inspect reported permissions, sessionLocked, methods, and keyboard scopes without requesting permissions.
- cua.listApps() -> CuaAppInfo[] — list running applications exposed by the provider. Each row represents one running process.
- cua.findApps(query: string | null) -> CuaAppInfo[] — query is a partial-match search string for discoverable applications, including stopped apps. Discovery does not launch applications. Pass an empty string or null to list all discoverable apps without a match-count limit. Excessive matches for a nonempty query reject instead of truncating. Whitespace-only queries reject; strings are not trimmed. Response-size and operation-time limits still apply. Each row represents an installation.
- cua.getState() -> { apps: CuaAppInfo[], browsers: [] } — return the running application list from listApps(), together with an empty browser list.
- cua.getApp(selector: string) -> App — select an application by a returned id or non-null identity, or by an exact name, bundle ID or absolute path where supported, and return without reading the accessibility tree or activating a window. If the application isn't running, launch() is implicitly called to start it in the background.
- app.getWindows() -> { windowId: string, appName: string, title: string, bounds: { x: number, y: number, width: number, height: number }, isOnScreen: boolean, onCurrentSpace: boolean | null }[] — enumerate windows with global native bounds; null onCurrentSpace means unknown Space membership.
- app.getWindow(windowId: string) -> Window — select a window by an ID from getWindows without reading the accessibility tree. Use IDs from the intended app; window validation follows platform rules.
- app.launch() -> ActionResult — use only when the task requires a new application instance. To work with the app selected by cua.getApp(), use the returned App directly, for example with app.getWindows().
- app.activate() -> ActionResult — request explicit foreground activation; use only when foreground access is required. dispatched is false when the app was already in front.
- app.show() -> { dispatched: boolean, windowId: string | null, foregroundChanged: boolean | null } — show an application window. Use the returned windowId to select it. If a window is already visible, no action is taken. Otherwise restore a window or ask the app to reopen one; the resulting window ID may be new.
- window.show() -> { dispatched: boolean, windowId: string | null, foregroundChanged: boolean | null } — show the specified window. If the selected window was closed, call app.show() and use the returned windowId. Use app.activate() to keep the app in front.

## Accessibility tree
Available at app or window level depending on the platform.

Read getAccessibilityTree explicitly before using element ids. Selection and screenshots do not read or replace the current accessibility snapshot. Element ids are opaque strings from the latest successful tree; the object facade keeps one current snapshot per app across its repeated app and window objects, a new read replaces it, and a failed read invalidates the previous one. Repeated strings can appear for different elements, so do not reuse an old id blindly, and element operations do not fall back to pointer input or typing.
- getAccessibilityTree(options?: { includeMenus?: boolean, details?: boolean, showDiff?: boolean, maxElements?: number, maxDepth?: number }) -> string — set the node count or depth for one read. Omitted limits use the provider settings. includeMenus expands menu contents and details adds identifiers, native bounds, and complete action names. Pass showDiff: true for a numbered tree, then apply edits in order: ~ updates a row, + inserts one, > moves its subtree. The position suffix ^P means first child of P (^root for the first root); >S means after sibling S. Unanchored + rows continue an insertion by indentation (first child or next sibling). Remove the listed IDs last. Use current actionable IDs for input. Omit showDiff or pass false for a full tree. macOS accepts maxElements up to 100000 and maxDepth up to 512. If the tree is truncated, select a narrower window or raise the reported limit on the next read. In persistent PTC, capture a large tree with const tree = await win.getAccessibilityTree(). Filter its lines in memory, or save it with await tools.write({ file_path: path, content: tree }) to a new workspace file. Search its contents with tools.grep({ path, pattern }) and use tools.read around a matching line. Use inspect to display the matches you need. Use element ids from the file only while that observation is current.
- listActions(elementId: string) -> string[] — list the actions an element advertises.
- getActionSchema(action: string) -> JSON Schema — query the parameter schema for an action.
- invoke(elementId: string) -> ActionResult — invoke the element's default action; dispatched is false when it has none.
- performAction(elementId: string, action: string, argument?: JsonValue) -> ActionResult — perform an observed action with an optional direct JSON argument.
- setValue(elementId: string, value: JsonValue) -> ActionResult — write a control value.
- selectText(elementId: string, text: string, options?: { prefix?: string, suffix?: string, selectionType?: 'text' | 'cursor_before' | 'cursor_after' }) -> ActionResult — select one literal occurrence or place the cursor beside it, using adjacent context to disambiguate.

## Screenshots
Use an explicit window for screenshots.
- getScreenshot() -> Image — capture the selected window as a stored image with readonly attachmentId, path, width, and height. Pass selected screenshots to inspect(...values) to display them; read the window ID from window.windowId.

## Simulated mouse
Leave useSystemInput unset for ordinary operations, even after approval. Prefer selectText for a supported text range and ordinary window-directed drag for a draggable control. If the effect is unclear, inspect the window before choosing another action.

Use an explicit window for pointer input. Pixel positions require a screenshot. Normalized positions require getAccessibilityTree or a screenshot of that window.
- mouseMove(target: string | [number, number], options?: { normalized?: boolean, moveBy?: true, useSystemInput?: boolean }) -> { dispatched: boolean, foregroundChanged?: boolean | null, hoverRoute: 'accessibility' | 'system-pointer' | 'window-message', systemPointerMoved: boolean } — With moveBy: true, no screenshot or accessibility tree is required. Use signed 32-bit integers for [dx, dy]. Positive x moves right and positive y moves down. Using moveBy and normalized together is not supported. hoverRoute identifies delivery. systemPointerMoved reports requested pointer movement, not the final position. Later calls do not restore it. For positions and elements, macOS defaults to accessibility hover and returns HOVER_UNAVAILABLE if unavailable. On macOS, moveBy sends relative motion events. Use it for applications that consume relative motion, such as games with mouse capture. For ordinary windows and menus, use absolute coordinates or element IDs instead. System input requires an unobscured foreground target. For moveBy, the pointer must already be over that window. It stays in place even with useSystemInput: true. For moveBy, match useSystemInput to the held mouse button.
- toggleMouse(mouseButton: 'left' | 'right' | 'middle', direction: 'down' | 'up', options?: { useSystemInput?: boolean }) -> ActionResult — press or release the specified mouse button at the current pointer position without moving it. No coordinates are accepted. Send 'up' to release a held button immediately. Press over the selected foreground window. By default the window receives the events, even a release outside it, and the system button stays up. Pass useSystemInput: true on each down to hold multiple system buttons in the same window. Up uses the route and window saved for that button. Physical moves can then drag, including your own mouse movements.
- click(target: string | [number, number], options?: { mouseButton?: 'left' | 'right' | 'middle', clickCount?: 1 | 2, modifiers?: Modifier[], holdMs?: number, normalized?: boolean, useSystemInput?: boolean }) -> ActionResult — click an element id or point, or perform a left-button double-click; holdMs controls the press duration of each press. By default, win.click(target) sends mouse events to the selected window without moving the system pointer. The window can be in the background. Some apps ignore background clicks. win.click(id) targets the center of the element’s full bounds. If that point falls outside the window, use win.click([x, y]) on a visible part of the control. With useSystemInput: true, the app must be in front and the click point unobscured. The system pointer moves to that point. Requested modifier keys are held for the click and released even on cancellation.
- scroll(options: { x: number, y: number, deltaLinesX: number, deltaLinesY: number, normalized?: boolean }) -> ActionResult — scroll at a point; deltas are integers from -10 to 10 with at least one nonzero, and positive values reveal content above or left.
- drag(from: [number, number], to: [number, number], options?: { mouseButton?: 'left' | 'right' | 'middle', modifiers?: Modifier[], normalized?: boolean, useSystemInput?: boolean }) -> ActionResult — drag between two points of one window. Omitting useSystemInput or passing false directs the drag to the window without asking for mouse control. System input requires an unobscured foreground target, presses the requested keyboard modifiers, and releases the mouse button before those modifiers, including on cancellation.

A string target is an element id; coordinate targets are [x, y] and are pixels in the latest returned screenshot by default. With normalized: true they are integer thousandths of the window width and height from 0 to 999, based on the current accessibility observation or screenshot. Left clicks support one or two presses; right and middle clicks support one. On FOREGROUND_REQUIRED, check whether an accessibility action can complete the task in the background. If foreground input is necessary, explain why, call app.activate() and observe again. WINDOW_OBSCURED means another window or system interface covers the target point; do not repeat the same input, and follow an alternative that the error names. Read fresh state after actions, and treat WINDOW_CHANGED, STALE_SNAPSHOT, and SCREENSHOT_REQUIRED as requiring the stated fresh observation or capture before any retry.

## Simulated keyboard
Available at app or window level depending on the platform.
- typeText(text: string) -> ActionResult — type literal text at the app's current focus; line endings send Return and tabs send Tab.
- paste(text: string, options?: { format?: 'text' | 'html' }) -> ActionResult — deliver text or HTML through the app's Paste command, restoring prior clipboard contents unless another writer changes them; a Paste failure is surfaced without substituting typeText, and PASTE_NOT_CONSUMED means inspect before any retry.
- pressKey(key: string, modifiers?: Modifier[], options?: { useSystemInput?: boolean }) -> ActionResult — press and release one complete keystroke. For example pressKey('Tab', ['shift']) or pressKey('+'). Key names are platform-defined strings. Pass key and modifiers separately; do not pack them into a chord string. System input requires the selected foreground application and sends modifiers and the main key through the system keyboard queue, then releases them in reverse order.
- sendKeyEvent(key: string, direction: 'down' | 'up', options?: { useSystemInput?: boolean }) -> ActionResult — send one key-down or key-up event; key accepts a single key name, including a modifier. For example W down, D down, D up, W up. A repeated 'down' for an ordinary held key sends one repeat without adding another hold. System down requires the selected foreground app; use the same useSystemInput value for explicit key up.

Explicit downs from sendKeyEvent and toggleMouse remain held across programs and turns until an explicit up releases them through the same target. After a successful run_code or cua_run_code, a system reminder lists any remaining keys and mouse buttons, their targets and input modes. No reminder is added when none remain. Program failure, a received cancellation, connection closure, and disposal release owned inputs together in reverse dispatch order. After a DSH stop, the next CUA operation waits for any pending cleanup. A client pause between completed MCP calls is not observable by the server, so held input can remain pressed. pressKey, typeText, click, and complete drag release their own inputs within the operation.

click, drag, and pressKey are convenience operations; sendKeyEvent, mouseMove, and toggleMouse are primitive operations. For complex action combinations, decompose convenience operations into sequences of primitive operations supported by the current platform.

Before dispatch, macOS checks for a quiet interval. If input is recent, it checks again at the interval shown below and once at the deadline.

- `show()` requires 500 ms without keyboard input and waits up to 2000 ms.
- `activate()` requires 1000 ms without keyboard input and waits up to 4000 ms.
- An action using `useSystemInput: true` requires 500 ms without desktop input and waits up to 1000 ms. Explicit releases skip this check.

USER_ACTIVE means the helper exhausted the wait budget and the action was not dispatched. Continue with background work if possible, or wait for the user before retrying.

After you read or act on a window, a notice identifies the first subsequent interaction by another agent or external input during its watch interval. Check the window before using an earlier observation.

Accessibility tree defaults: maxElements=5000, maxDepth=50.

Maximum click holdMs: 5000 ms.
```

#### Token effect

A visible CUA tool adds a fixed schema and guidance. Native `cua` calls send result text and admitted screenshot images to the model. In TypeScript PTC and `cua_run_code`, programs select text and images with `inspect`. Retaining an app or window object in the program adds no prompt content. A higher default or per-read override can return more AX text when the window has more nodes to visit. Each visible auxiliary window, such as a status item, menu or tooltip, adds one window record to `getWindows()` and raw `getState` output; it does not automatically add a screenshot.

#### KV Cache effect

Tool results append to Session history. Changing plugin configuration or tool presentation can change the request prefix; retaining an app object does not change existing history.

## Known Limitations and Deferred Work

External monitoring covers session-stream input; PID-directed background input and AX-only automation may bypass it. macOS Input Monitoring or Accessibility access is required. Unavailable monitoring does not block application operations, and missing notices do not prove inactivity.

The native operation deadline (`timeoutMs`), per-AX-call timeout (`axTimeoutMs`), and response size limit (`maxResponseBytes`) still apply to larger tree reads.

The queue orders individual native requests. A request that waits for the Host's answer to the `prepare` frame behind `cua/operation-prepare` leaves the queue for that wait; afterwards it joins the queue again, and the helper confirms the input gap and makes the request's checks again before it acts. Holding an app object does not reserve its application across a Session; continuous interaction does not reserve an application across calls. Capture RPCs that never return occupy the single capture slot; creating new app objects does not reset that system connection.

<a id="known-limitations-and-deferred-work"></a>

- The native acknowledgement confirms event dispatch, not application processing. If turn cleanup is refused, times out, or loses its connection, CUA reports the uncertainty and blocks all CUA operations in that task. Inspect the desktop manually before starting a new task.
- macOS 14 is the minimum supported version; settings navigation, drag acceptance, and permission refresh require qualification on each supported release. If macOS requires quitting and reopening the helper after a Screen Recording change, its preflight check can remain denied until that restart. The guide can be dismissed without terminating other connections.
- The guide closes when its selected settings window leaves the visible-window list, including when a Space switch or minimization removes it. Request permission again after returning to reopen the guide.
- This provider supports macOS. For Windows, see the [Windows provider](../cua-windows/README.md#setup). Browser tabs, unassociated system panels and accessory-only apps are unsupported.
- Element IDs belong to the application's current accessibility snapshot; a later read replaces them. Screenshots and pointer input require an explicit window object.
- Coordinates use the returned screenshot pixels, including the title bar; `normalized: true` selects integers from 0 to 999. Native point conversion is Host-owned. Window movement, application changes and other desktop users can race observations and input.
- macOS Stage Manager can reduce background window bounds and screenshots to thumbnails. Full-window observation and coordinate input in this state are not guaranteed; model guidance requires explaining foreground needs and avoiding repeated focus reclamation.
- For a Stage Manager strip window on another Space, `show()` briefly makes the window key through private SkyLight process functions and raises it, so the Dock switches its display to that Space and Stage Manager expands the window. It then raises the previously focused window the same way. That display returns to its Space only when it holds the focused window; another display keeps showing the window’s Space. Accessibility usually does not expose windows on other Spaces; reading their trees returns `WINDOW_ON_OTHER_SPACE`.
- System drag checks the selected window at every movement. An input-receiving popup can interrupt the gesture even in the same application. Window checks and event delivery add to the requested movement duration. The default route carries modifiers only on mouse events, which applications polling system keyboard state may ignore; `useSystemInput: true` sends system keyboard down and up events.
- Background input depends on private SkyLight symbols; macOS updates can make them unavailable. Validate each target OS version.
- Key names for characters use the key codes of the US keyboard layout. When the target application uses another layout, the same key can type a different character; use `typeText` for literal text.
- Observed failures include dispatched Unicode text not appearing in Blender and background Command+A not selecting all text in AppKit. Inspect application state after input; a successful tool result confirms dispatch only.
- Source builds default to `ad-hoc` and can require new grants after binary changes. The [developer’s fixed identity](../../../.agents/skills/dsh-cua-macos-signing/SKILL.md) lives outside DSH home; deleting DSH home removes its selection, not the certificate or private key. Release distribution needs a stable Developer ID signature and notarization; the build command accepts `--identity`, and installed packages preserve the distributed signature. The [permission page](../cua/README.md) offers helper authorization and target-application revocation.
- Release packaging does not automatically verify GUI startup, helper identity or exit cleanup. Release maintainers can run the [distribution smoke](native/README.md#build-and-service) on a logged-in Mac before publication; a successful package build does not establish those runtime results.
- Saved permission rows show the name, path and icon of one approved copy, not an inventory of every installation sharing its identity. Removing that copy can leave its icon unavailable. Revocation still applies to every copy with the same identity.
- If macOS does not expose a running application’s bundle identifier, the helper checks its reported bundle only when its executable matches the running executable path, then falls back to that path. Consent identity creation fails only when both the bundle identifier and the running executable path are unavailable; process-instance verification can still fail independently.
- The shared CUA package and PTC providers own program execution and retained state; this package owns native operations. Real-model task success requires separate evaluation beyond native and protocol fixtures.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
