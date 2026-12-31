---
description: "Discover Windows applications, manage application consent, and observe or operate explicitly selected windows."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-windows

English | [中文](README.zh.md)

## Summary

Discover Windows applications, obtain consent, then inspect and operate their windows through the shared [Computer Use API](../cua/README.md). Simulated keyboard and mouse input are available, including typing, pasting, key presses, individual key events, pointer movement, clicking, scrolling, and dragging. Application selection, window selection, accessibility observation, and foreground activation are separate actions. Use this page for Windows-specific semantics and safe interaction rules.

## Table of Contents

- [Setup and configuration](#setup)
- [Interface semantics](#interface-semantics)
- [Interaction rules](#interaction-rules)
- [npm release and recovery](#npm-release)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="setup"></a>
## Setup and configuration

Choose `cua` or `cua_run_code` on the preset's [`tool-cua` row](../tool-cua/README.md#use-this-package). On Web and Desktop, the Computer use switch on the Plugins page applies to all presets.

Windows x64 Desktop and npm installations include the helper under `native/bin/win-x64`. On native Windows the [source build](../../../docs/development.md#cua-helper-build) uses the .NET 10 SDK on PATH to publish a self-contained helper for the host architecture. Run `pnpm run build:native-cua` at the repository root to rebuild just the helper. Activation reads `native/.build/prepared/<arch>/selection.json` without running `dotnet`.

Set `helperPath` to the absolute path of an existing executable to override the selection, such as an ARM64 build on an installed Windows ARM64 Host. The package commands `pnpm run build:native:x64` and `pnpm run build:native:arm64` write to `native/bin` without selecting a local build. To use the standalone win-x64 ZIP, extract the entire archive and point `helperPath` at its exe. The framework-dependent `build:native` output in `native/bin/local` requires a matching Windows .NET runtime and an explicit `helperPath`.

On native Windows, `helperPath` selects only the Computer Use helper. If this package includes a capture helper for the Host architecture, [app-cast](../app-cast/README.md) can still use it for window previews.

The shared service joins a named kill-on-close Job before accepting connections, and Windows ends the service when the last handle to that Job closes, including for a `helperPath` outside the installation directory. A `--serve` connector starts the service with explicit breakaway from the connector's subprocess Job. A Windows Host process receives a handle when it starts a connector and keeps it until the process exits or is terminated, so closing the last remaining handle ends the service after every such Host exits. A WSL Host cannot hold Windows handles, so its connector holds one until the connector exits. A service without connections also exits after `connectTimeoutMs`.

The provider accepts `buildTimeoutMs` for compatibility but ignores it. `connectTimeoutMs` defaults to 600000 and `pollIntervalMs` to 25. Accessibility reads default to 2000 nodes and depth 25. Pass `maxElements` and `maxDepth` to override either limit for one read. The bundle loads this provider only on native Windows. If you configure it explicitly in a WSL source checkout, supply `helperPath`; `windowsPowerShellPath` defaults to `powershell.exe`. The WSL cache copies only the exe, so a multi-file publish cannot start from that cache.

<a id="interface-semantics"></a>
## Interface semantics

### Application discovery

`cua.listApps()` aggregates applications from eligible visible top-level windows in the current Windows session. Name searches and empty `cua.findApps` queries return installed applications from the StartApps catalog, enumerated through AppsFolder. Window observations supplement those catalog entries with running state and known executable paths. The catalog may be incomplete; if an application is missing, ask the user for its location.

Discovery results contain `id`, `identity: null`, and `isRunning`, with `name` in `listApps` and `displayName` in `findApps`. A window's ID comes from its explicit AUMID, then the package process AUMID, then the executable path. Only identical ID strings merge, using case-sensitive equality. Pass the returned ID unchanged to `cua.getApp`, or supply an existing absolute `.exe` path. Shell names, process names and executable metadata provide display labels; labels do not determine identity.

`listApps` results have `isRunning: true`. In `findApps` results, `isRunning` indicates an associated window; a catalog application without a window reports `false`. Inaccessible windows or processes are omitted. Failure to read the application catalog fails name and empty `findApps` queries. `listApps` and explicit path selection do not read the application catalog. `cua.getState().apps` comes from `listApps()`.

`cua.findApps(query)` uses case-insensitive literal substring matching on display names, IDs, and known executable paths, or checks an absolute `.exe` path directly. `""` and `null` return all catalog applications. Nonempty queries must contain a non-whitespace character and use `maxAppMatches` (default 20); excessive matches return `AMBIGUOUS_APP`. Response-size and time limits apply to all queries.

### Application and window selection

The first time a conversation selects an application without a saved decision, the approval card offers **Reject**, **Allow** (primary), and, when the profile can save decisions, a **Remember my choice for this app** checkbox. Allowing without checking **Remember my choice for this app** grants access for the current session; rejecting without checking it denies only that request. Checking **Remember my choice for this app** saves an **Always allow** or **Always deny** rule across conversations in the same profile until cleared with **Ask again** on the Computer Use plugin page. Pressing Enter in the approval details allows access according to the current checkbox state.

Application consent uses the [permission attributes](#permission-attributes) observed at selection. Versions and copies sharing an attribute can share consent regardless of executable location or signing. Permission equivalence does not merge discovery IDs, change launch targets or associate additional windows. A launcher and its runtime may share consent while remaining separate native application objects.

The approval card and permission list use the shared Computer Use presentation and copy, showing the application name and icon. The helper reads Shell artwork for packaged applications and executable artwork otherwise, falls back to the system's generic executable icon when artwork is unreadable, and reports no icon for a target that no longer exists. Reusing an application's consent within a conversation preserves its saved name and icon lookup target. Only an explicit **Always allow** choice saves a cross-conversation grant; existing session consent is not upgraded. Selecting an executable path retains that launch target even when its consent is shared with other copies.

- `cua.getApp(id)` requests application consent and returns an App on success. It does not read accessibility state or activate the application. Stopped applications are launched through Explorer after consent.
- `app.getWindows()` reads the application's current window list. One application can have multiple windows across multiple processes. Previously admitted HWNDs remain listed while valid, including hidden windows.
- `app.getWindow(windowId)` returns a Window object without reading accessibility state. Pass the opaque window ID returned by the provider unchanged. Windows checks application association on first admission, then trusts the HWND while it remains valid; later observations and input do not compare target PIDs, process start times or application identities.
- `window.getAccessibilityTree()` explicitly reads accessibility state. Element IDs belong to the current observation; reading another window of the same App replaces the facade's current snapshot. Do not mix elements or snapshots across windows.
- An element that disappears during the read, as on a web page that is still rendering, becomes an indented `[One child could not be read.]` row without an element ID; a child list that can no longer be enumerated ends with `[Child list incomplete.]`. The raw `getState` result then sets `hasUnreadableElements: true`, and the remaining rows stay usable. Use a screenshot to inspect the missing contents. Only a window root that disappears fails the read with `STALE_SNAPSHOT`.
- Pass `showDiff: true` on successive reads to receive UI Automation structure, property and text notifications for one window. The initial read and the first read after a cancellation return the observed tree. Changing the window or read options, reaching a traversal limit, or reading a tree with unreadable elements also returns the observed tree. Set `maxDiffNotifications` in the Windows provider configuration to limit distinct (event type, RuntimeId) pairs per read interval (default 50). When the count exceeds the limit or the nonempty summary reaches the current tree’s UTF-8 byte count, the first line reads `Diff too large. Showing the current tree instead.`, followed by the current tree within the requested traversal limits. A notification names the current element when available. A removal can identify a previous element. Providers can omit changes or report a whole container. Omit the option or pass `false` to read the current tree and stop listening. The helper can acknowledge connection close while unsubscription is queued on the UIA thread. It logs one diagnostic if removal fails.
- Use `getActionSchema(action)` to query an action's parameter JSON Schema.
- `window.getScreenshot()` captures that explicit window and does not read or replace its accessibility tree. Screenshots can remain usable when an accessibility read fails. The PNG excludes padding from invisible resize borders. The reported dimensions match the PNG.
- `app.launch()` requests a new application instance and waits for the selected application's HWND set to change or the launch wait limit to expire. A single-instance program may only activate its existing instance, and a launched instance may belong to another application ID.
- `app.activate()` restores a minimized window or shows a known hidden window and requests foreground focus once. Activation can switch virtual desktops. After the input gap check, the helper waits up to 100 ms for the target to be visible and in front, returning early on confirmation. If the wait expires, the call returns normally. System input checks the foreground again and can fail with `FOREGROUND_REQUIRED`. A disabled window or a rejected show request returns `FOREGROUND_DENIED`.
- `app.show()` restores a default window without requesting activation. `window.show()` restores the named window. An absent default returns `WINDOW_NOT_FOUND`; an ambiguous default returns `AMBIGUOUS_WINDOW`.

<a id="permission-attributes"></a>
### Permission attributes

Selection supplies the existing authorization digest and optional AUMIDs and executable paths to the shared [consent matcher](../cua/README.md#permission-controls). Window, package and Shell-resolved AUMIDs occupy one attribute set and compare case-sensitively; executable paths occupy another and compare case-insensitively. Empty or unavailable values do not match. Names, icons, publisher signatures, installation directories and process ancestry do not contribute.

The optional [Shell resolver](native/entry/ApplicationResolver.cs) queries a selected executable path's registered shortcut and selected windows on the STA thread. Its undocumented Windows 8+ interface can be unavailable; failed queries contribute no value and leave the other attributes usable. Application enumeration and window ownership never call it. There is no product-specific list.

These attributes group permissions, not authenticated publishers. An application declaring an already authorized AUMID can share that grant. Missing shared attributes still require separate consent. See the [upgrade guide](../../../docs/upgrade-guide/v0.2.3-alpha.2/windows-cua-identities/guide.md).

<a id="interaction-rules"></a>
## Interaction rules

For actions with an enabled input policy, the Windows helper checks for a quiet interval, repeats at that interval while input remains recent, and checks once at the deadline. The helper checks the input interval under the desktop slot and holds it through target validation and dispatch. It releases the slot before waiting to retry. A request that waits for the Host's answer to the `prepare` frame behind `cua/operation-prepare` also releases the slot for that wait; afterwards it takes the slot, checks the input interval and validates its target again before it dispatches. The policies are independently configurable through Cordis:

```yaml
inputGap:
  show: off
  activate:       { quietForMs: 1000, maxWaitMs: 4000, events: keyboard }
  useSystemInput: { quietForMs: 500,  maxWaitMs: 1000, events: all }
```

`show: off` skips input sampling and the input-gap deadline; normal desktop serialization, authorization, target validation and cancellation still apply. A `show` policy object enables the check, with omitted fields defaulting to 500 ms quiet, 2000 ms wait and `keyboard` events. `events` accepts `keyboard` or `all`; both time fields are positive integer milliseconds. A partial override retains the other defaults. `typeText`, `paste` and `scroll` always send system input on Windows and use `useSystemInput`'s policy. Launch uses `activate`'s policy because Windows can foreground the application. Reads, ordinary background input and explicit releases bypass the check. An admitted drag continues to its endpoint; task cancellation still releases its input.

`USER_ACTIVE` means the final check found recent input. `DESKTOP_QUEUE_TIMEOUT` means the request did not acquire the desktop queue by its deadline. `INPUT_GAP_TIMEOUT` means a delayed check could not confirm a gap at the deadline. All three are tool failures before this action's first desktop effect; dependent input must stop. The next action checks again, including when window watches are off.

A window accessibility read or screenshot starts a watch at sampling and confirms it on success. Dispatch to a window also starts or renews its watch, for 30 seconds by default. The first external key event, button press, wheel event or peer Agent dispatch on that window consumes the watch. Before the next model request, the Host verifies grants and combines hits into one reminder, sorting and deduplicating window IDs within each source. Pending hits survive turn boundaries until collected or disconnected. Set `recentActivityWindowMs` to a positive duration in milliseconds or `"off"` to disable watches independently of input admission. [WindowInputMonitor.cs](native/entry/WindowInputMonitor.cs) handles window attribution for external keyboard, button, and wheel input.

To test interruptions, [set `simulateUserInput: true`](../cua/README.md#simulate-user-input) on the Windows provider.

1. Check `cua.getCapabilities()` before choosing an operation. Accessibility and keyboard input are window-scoped on Windows; screenshots and pointer actions also require a Window object.
2. Read an accessibility tree before using element IDs. Absolute pointer coordinates use pixels in the latest returned screenshot, relative to that window. `normalized: true` uses integer thousandths from 0 to 999 after an appropriate AX observation or screenshot. Capture again after a resize. Window-directed `moveBy` uses physical pixels. Posted mouse messages scale the client offset by the ratio of the receiving window’s DPI to the DPI of its monitor. Each move starts from the center of the client area and is clamped to its edges. Repeating the same displacement sends the same position without moving the desktop pointer. With `useSystemInput: true`, `moveBy` passes `[dx, dy]` directly to `SendInput`. The target window must be in the foreground. The pointer can be outside it or over another window. Windows routes motion to the window holding mouse capture or, without capture, to the window under the pointer. Mouse speed and acceleration settings may affect the actual distance. For system motion, `systemPointerMoved` reports whether Windows accepted a nonzero displacement, even if the app locks the pointer.
3. `pressKey`, `click`, and `drag` accept `ctrl` (or `control`), `alt`, and `shift`. Only `click` and `drag` accept `win`. With `useSystemInput: true`, keyboard and pointer input require the intended foreground window; explain any necessary focus change, explicitly activate the application or ask the user to focus the target, and observe again. Omitted or false posts window messages without changing foreground. Do not assume that selecting an App or Window changes focus.
4. For window-directed `mouseMove`, `dispatched: true` means the helper located the recipient and called `PostMessage`. Only a successful post updates the saved pointer position. Observe the result before continuing. On a changed window, stale snapshot, timeout, or cancellation, do not blindly repeat input or switch to another window.
5. Respect denial and revocation. After a reconnect, select the application again to obtain a fresh handle.

In the Computer Use plugin details, **Allow requests to use the system mouse and keyboard** is on by default. The [profile’s system input policy](../cua/README.md#permission-controls) governs explicit requests. Background window messages remain available when the switch is off.

`useSystemInput` selects the route for one `mouseMove`, `toggleMouse` (`down`), `click`, `drag`, `pressKey`, or `sendKeyEvent`. Omitted or false posts window messages to the selected window without changing foreground. True uses the system keyboard and mouse queue and requires the intended foreground window. Absolute mouse moves, button presses, clicks and drags also check which window receives the pointer.

`win.toggleMouse(button, direction)` sends one mouse button event at the current pointer. `down` selects the route: `useSystemInput: true` requires the foreground window under the pointer, while omitted or false posts window messages. `up` follows the press route, releasing a held system button without switching focus or moving the pointer, through the original Window object.

<a id="npm-release"></a>
## npm release and recovery

For npm releases, the Windows packaging runner also builds the `win32-x64` [app-cast](../app-cast/README.md) helper into the same `native/bin/win-x64` payload directory, signs both helpers with Authenticode, and verifies the release certificate and timestamp. Before running any npm command, the publisher requires exactly one `@deepseek-ai/dsh-cua-windows` package in `publish-order.txt`. It checks the packaged manifest’s commit against the release checkout, requires Authenticode signing status, and verifies every file under `native/bin/win-x64` (including the bundled app-cast helper, license, and build record) against the manifest. Other native directories are rejected.

In **Release publish (dsh)**, leave `cua_windows_run_id` empty to search the last 14 days for a signed win-x64 ZIP from the same commit and .NET SDK version. A match skips dependency installation, compilation and signing. A miss builds a new ZIP. To require a specific ZIP, enter the original producer run ID from the pack summary. An unavailable or incompatible selection stops the release. Manual helper builds and internal releases produce unsigned ZIPs and cannot supply this input.

After a partial npm publication, rerun only **Publish to npm** with the original `dsh-npm-tarballs` (retained for 7 days). If repacking is unavoidable, specify both original producer IDs, `cua_windows_run_id` and `cua_macos_run_id`. Signing again changes the timestamp and the package hash. Stop if the original artifacts are unavailable or a published version has different bytes.

<a id="model-experience"></a>
## Model Experience

### Explicit application and window operations

#### What the model sees

The program receives application and window identifiers, observations, and action results. Selection alone does not provide an accessibility tree. After a successful program, a reminder lists any held keys and buttons with their window and desktop input mode. While one connection holds a key or button, another connection can use different keys or buttons. On program failure, cancellation or reset, the helper attempts to send system and window releases in reverse press order. Applications may process them in a different order. It tracks a window press only when Windows queues the message. Cleanup targets the original control and drops the record even if the control is gone or the post fails. Only queued window releases appear in the reminder. System releases still go to the desktop. At disconnect, the helper makes a final bounded release attempt. If it fails or times out, the helper silently discards that connection’s records.

##### Recent window activity

```markdown
<system-reminder>
A user or an automated program interacted with windows 7 and 8.
Another agent interacted with window 7.
Recheck any listed window before relying on an earlier observation.
</system-reminder>
```

#### Token effect

Process returned trees and screenshots in memory. In a CUA program, call `inspect(...values)` with the text or images to display.

#### KV Cache effect

Inspected results append to model history. Retaining an App, Window, or returned observation in the program preserves the existing prompt prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Installed packages include only the win-x64 helper. On Windows ARM64, set `helperPath` to a [matching build](#setup).
- `scroll` uses the system pointer for wheel input. It has no window-message route or `useSystemInput` option and does not request separate system-input approval.
- Background input (`useSystemInput` omitted or false) does not support UWP applications for keyboard because their input threads cannot be attached, and does not support UI frameworks with mouse-in-pointer enabled (UWP, WPF, WinUI) for mouse; Chromium-based applications are known to work. Held modifier and multi-key combinations rely on window-message delivery and can be unreliable.
- When a window straddles monitors, window-directed mouse message positions may be calculated incorrectly.
- Drag checks the topmost window only at its starting point. An overlay from another application along the path or at the destination can receive the drop even while the selected window stays in the foreground.
- Held-input reminders and cleanup use the helper's own dispatches. If you press the same key or button while the helper holds it, its next up can also interrupt your press.
- Windows routes input through the desktop. After focus changes or the original window closes, a confirmed release means the desktop accepted the up. The original window may not receive the event. Releasing a held input does not check the current foreground window or lock state. The release uses the saved up event and reports `foregroundChanged: null` for an explicit up. If Windows refuses an explicit cleanup request, further CUA input for the task is blocked. Inspect the desktop before starting another task.
- Cleanup of temporary input inside complete actions does not check each key or button release. If an input remains held after a failure, release it manually before continuing.
- Stop Hosts using the same output directory before rebuilding to avoid locked files.
- The Windows handshake requires a positive `maxClickHoldMs`. With zero, it fails with `INVALID_CONFIG` before ordinary clicks or status queries can run.
- App-level accessibility is unavailable; select an explicit window before reading its tree.
- If `getWindows()` is empty after launch, ask the user to open the required window.
- UI Automation enumerates children one sibling at a time. When an element disappears, Windows can refuse to step past it, so its later siblings are replaced by `[Child list incomplete.]` until a fresh read.

<a id="dev-note"></a>
### Dev Note

None.
