---
description: "Preview the application window selected by a Session’s Agent through Desktop shared textures."
kind: "package-reference"
---

# @deepseek-ai/dsh-app-cast

English | [中文](README.zh.md)

## Summary

Desktop automatically displays a headerless floating preview when the current Session’s Agent accesses a window through CUA. Each independent work window has its own movable, resizable preview. On macOS, siblings have separate previews until their parent is in use. A hidden child reappears when the parent preview closes if the child is still in use. On Windows, menus and attached panels reuse their document’s preview. On macOS, a menu, sheet or popover with no identifiable document opens no preview.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The **Application cast** row of the [Computer Use](../cua/README.md) is on by default. An authorized window operation opens or revisits its document preview. Previews float above the application and the right Sidebar's floating panels, and below dialogs, menus and notifications. A preview opens with a 360 px long edge in the window's aspect ratio; until the window's size arrives it shows a loading indicator in 16:9. A failed preview uses the 16:9 default so its message and buttons stay visible. The first preview takes a default position, and each later one opens beside a preview already shown, inside the window and without overlapping another preview.

Drag the picture to move a preview. Releasing the pointer outside the preview still completes the drag. If the window loses focus or the system cancels the drag, the preview returns to its previous position. Dragging past a window edge meets resistance, and on release the preview eases back inside; with reduced motion requested by the system it stops at the edge instead. Drag a corner to resize proportionally around the opposite corner, from 240 to 720 px on the long edge and within 60% of the window on each axis. Pressing a preview brings it to the front. Hover over a preview or move keyboard focus into it to reveal its title and close button. Closing a preview keeps that window hidden for that Session until the plugin or application restarts. At capacity the least recently accessed idle window leaves first. Each document preview closes when the document closes or its last operation has been idle for `idleTimeoutMs`. At turn end, every live preview in that Session starts a fresh `turnEndTimeoutMs` countdown. The countdown continues when the next turn starts. Accessing a document or its menu during the countdown restores the normal idle timeout for that document. With previews enabled, each preview shows a virtual pointer when [Computer Use animations](../cua-animations/README.md) provides one for this Session. Turning off operation animations keeps the static pointer. A missing plugin or unavailable pointer data leaves the window preview working. The preview excludes the system pointer when the platform supports it. To stop previews, switch off **Show live previews** under **Preferences** on the Computer Use permission page: live previews close, and window operations open none until the switch is on again. Switching the row off in the plugin details also stops previews and removes that switch. Computer Use itself keeps working either way.

The capture helper is this package's own process on both platforms. On macOS the Computer Use helper application bundles the executable built by app-cast and starts it as its child: the operating system attributes a child's screen capture to the application that started it, so the Screen Recording grant Computer Use already holds covers previews and DSH Desktop needs none. A missing grant shows localized instructions, a shortcut to the Computer Use permission page and a retry button. A failed preview stays available through idle expiry so you can return after granting permission. A successful retry starts a fresh idle interval when the picture is ready. Windows, which has no per-application grant, starts the helper directly. The plugin also requires a built helper, Desktop GPU frame forwarding and a CUA provider, and reports the reason in the preview when any is unavailable. An individual dropped frame is reported in diagnostics; a terminal display failure appears in the preview.

The helper uses the native producer SDK shipped with LibreOffice Kit. Windows ARM64 compiles the bundled SDK sources with the helper so both use the same MSVC standard library. Other targets link the prebuilt SDK. On Windows, `pnpm run dev:desktop` builds it for the target into `native/bin/win32-<arch>/` in the MSVC developer environment for the target, while Desktop and npm ship it in `@deepseek-ai/dsh-cua-windows` under `native/bin/win-<arch>/`. The npm release signs the x64 helper with Authenticode. This package ships no compiled binary, so macOS npm installs skip the Windows helper. The build writes a record of the helper's target, hash and SDK version. Packaging checks the record against the helper and against the LibreOffice Kit version it ships before signing the helper with the application. On macOS the build of the Computer Use helper application compiles the copy it bundles, and Desktop builds and ships no other. To build it by hand, run from the repository root:

```sh
node packages/computer-use/app-cast/native/build.mjs
```

| Field | Default | Meaning |
|---|---|---|
| `frameRate` | `15` | Maximum visible capture frames per second. |
| `resizeSettleMs` | `120` | Wait before applying changed capture dimensions. |
| `maxWindowsPerSession` | `3` | Maximum displayed windows per Session. |
| `minWindowSize` | `80` | Smallest width and height, in points, that a window needs to open a preview of its own. System accessories and other windows below this size present no preview. |
| `idleTimeoutMs` | `60000` | Idle lifetime of a live preview after the last operation or a successful retry. |
| `turnEndTimeoutMs` | `10000` | Milliseconds from turn end until its visible previews close. |
| `helperTimeoutMs` | `10000` | Helper readiness, command and shutdown deadline, and the total deadline of the lookup that finds an accessed window's document. A lookup timeout fails at most its own preview. A readiness or other command timeout ends the helper and fails every preview it serves. |
| `axTimeoutMs` | `350` | Longest wait for one macOS accessibility message during a document lookup. |
| `connectTimeoutMs` | `10000` | Per-producer connection deadline. The Host allows another `helperTimeoutMs` for the reply. A connection timeout closes only that preview channel. |
| `reconnectDelayMs` | `1000` | Wait before the Client reopens an ended or interrupted preview subscription for the current Session. It is a volatile field synced to the Client, which reads it before each wait. |

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This plugin listens for `cua/operation-submit`, which CUA emits for every operation it submits to the native client. It follows the operations that name a window while their Session has an open turn. Every viewing connection of that Session starts its own capture and owns its producers and receive channels. Before allocating a preview or a GPU channel, the Host asks the capture helper to resolve the accessed window. Windows follows the owner of a transient within its process. Each macOS viewer has its own capture helper. When its live windows change, the helper checks the full set independently against WindowServer and accessibility relationships. It hides a window if either identifies a live ancestor in the same process. If the two hierarchies reverse the parent and child, both previews are hidden. Hidden windows keep their channels and independent expiry timers. Only displayed previews count toward the limit. If the private WindowServer query is unavailable, only the accessibility pass applies. While a window is shared, macOS adds a window-sharing indicator to the captured application; the helper recognizes that indicator and presents the window it marks instead of a preview of its own. A window whose width or height is below `minWindowSize` points opens no preview. This lookup is bounded by `helperTimeoutMs` in total and, on macOS, by `axTimeoutMs` for each accessibility message. An unanswered message yields no value, and the lookup continues without it. When capture starts, the helper reads the window's owning process from the operating system, and returns the window title and size to the Host. The preview is named with the application name from the event, the name the CUA consent decision showed. Capture stops when the window closes or its owning process changes. Dismissal, idle expiry, `turnEndTimeoutMs` after turn end and Agent disposal also stop capture. Dismissing a preview records its `(windowId, sessionId)` in memory on the Host plugin instance, closes that window's previews across every viewer of the Session, and ignores later accesses to that window in that Session until the plugin or application restarts. Revoking the application's CUA access stops the model's later operations and leaves the preview to end by these rules. While loaded, the plugin declares itself to [CUA](../cua/README.md)'s `cuaPreviewPreference`, so the permission page offers **Show live previews**. While `ui-cua.blockPreview` is set, the Host starts no capture for a window access and closes the captures it has.

A direct access to a streaming document renews its activity immediately, even while another window lookup is pending. The Host applies visits in access order when choosing a preview to evict. A lookup that exceeds its total deadline fails at most its own preview. The helper keeps serving the other previews, and the Host discards the late reply. A helper that exits or misses another deadline fails every preview it serves. A retry or the next window access then starts another helper.

Host plugins publish preview data with `ctx.appCastOverlays.register({ key, watch })`. Register each key once through `scope.effect` inside `ctx.inject(['appCastOverlays'], …)`. The source's `watch(target, changed)` receives the Session, target window and document and returns an unsubscribe function. Call `changed({ data, rect })` with the latest snapshot of string, number or boolean fields, or pass `undefined` to hide it. The optional rectangle is relative to the document's top left. Omitting it covers the whole document. A shared preview follows the most recently accessed window in its group. When that window closes or expires, the overlay follows the most recently accessed remaining window. Native window IDs stay on the Host.

For each snapshot the Client renders the matching component in the keyed `app-cast.overlay` slot. It receives `data`, the target rectangle's `width` and `height`, and the preview `frameRate` as owner props and validates its own input. Overlays stack in registration order above the video, scale with the preview and ignore pointer input. Removing a component or source leaves the document and other overlays running.

On macOS 14.2 and later, ScreenCaptureKit includes child windows unless WindowServer identifies the capture target as a child. ScreenCaptureKit scales the selected macOS window into frames of the preview's pixel size, bounded by the window's native size, so WindowServer composites only preview-sized frames; Metal blits each frame into the SDK surface and scales only a frame captured at an earlier size. Apple GPUs use shared textures. Intel and AMD GPUs use managed textures and synchronize the output before submission. A settled preview resize reconfigures the running stream, which keeps the window-sharing indicator visible. The helper holds the last complete frame while visible, including when the window is static. Hiding it stops capture until the preview becomes visible again. On Windows 11 24H2 and later, WGC includes qualifying secondary windows within the document bounds. Earlier versions capture the document alone. The WGC session captures at the window's resolution, at most `frameRate` times per second on Windows 11 24H2 and later, and D3D11 samples the newest frame directly into the settled output size; that frame stays checked out of the capture pool until the next one, so a preview resize redraws it without a copy. The helper also checks that the HWND still belongs to the process that it resolved at start while the preview is visible or hidden. In steady state both helpers submit frames at multiples of the frame interval on the system monotonic clock, so previews that share a `frameRate` receive their frames together and Chromium composites them in one pass. The preview size and DPR determine forwarded frame dimensions, bounded by the source resolution. Continuous pixels stay out of JSON and React state. Each preview mounts the document stream in a video element.

Each viewing connection is the preview subscription that one Client keeps for its current Session while it is connected to the Host. A Session change or a new Host connection opens a new subscription. The Client also subscribes to the same Session again after `reconnectDelayMs` when the Host ends the subscription, when the subscription loses its carrier, or when the Host endpoint is unavailable, as during a Host reload. It removes its previews first, the Host stops the captures of the ended connection, and each window that was not dismissed returns at its next access; a Host reload also clears dismissed windows. Any other subscription error is reported in diagnostics and is not retried.

The Client registers one `shell.overlay` entry that renders the previews in a layer portalled to the document body. ui-theme defines no z-index scale, so the layer states its own stacking level, 65: above the right Sidebar's floating panels (60) and below the narrow-window drawer and DockKit menus (70). `CastFloats` publishes each displayed capture's rectangle, stacking order and whether the user moved or resized the preview, and drops that entry when the capture leaves. Placement measures the other previews at the size they draw at. A smaller window draws previews fitted inside it without changing their recorded rectangles. When a window's aspect ratio arrives or changes, a preview the user has not moved or resized is placed again at its new size and keeps its position if the new size still fits there; a moved or resized preview keeps its top-left corner and long edge.

While a preview is being moved or resized, the pressed handle covers embedded pages with a transparent layer. The preview can then receive the release over a browser tab or HTML preview even if pointer capture ends early. The layer disappears when the gesture ends or the preview closes.

On an interactive Windows D3D11 desktop, run `node --test packages/computer-use/app-cast/native/tests/windows-capture.test.mjs` from the repository root in an MSVC developer shell after building the helper and Desktop’s native modules. On macOS, run `node --test packages/computer-use/app-cast/native/tests/macos-capture.test.mjs` the same way from a terminal with screen-recording permission; it skips when the permission is missing.

</details>

<a id="model-experience"></a>
## Model Experience

### Live preview

#### What the model sees

The preview adds no tools or images to model context; application operations remain in `cua_run_code` or PTC. CUA retains its existing explicit screenshot and logged operation behavior.

#### Token effect

Preview frames consume no model tokens. Explicit screenshots retain CUA’s normal token cost.

#### KV Cache effect

Target and viewport updates do not modify model requests or their cached prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Live frame transport supports macOS and Windows Desktop.

- Previews always float; they cannot dock into the right Sidebar. Their positions and sizes last only while their capture is displayed, so after idle expiry, a Session switch or a reload a window opens at the default placement again.

- A short operation can finish before a new capture produces its first frame.


- Acceptance of a release-signed macOS build is outstanding. It requires a same-team signature: a team-signed `DSH Computer Use.app` starts its bundled capture helper only when the helper carries that team's signature. It also requires real window frames in a preview while Computer Use holds the only Screen Recording grant, with none for DSH Desktop. The **Application cast** row is on by default, so a release-signed build that misses either requirement shows the failure in each preview until **Show live previews** is switched off.

- The helper resolves a window's owning process only when its capture starts. If the window closes and the operating system reuses its identifier before then, the preview shows the window that now holds the identifier until capture stops; previews need no separate consent.

<a id="dev-note"></a>
### Dev Note

Resource and visual qualification are pending; no zero-copy or Office-equivalent resource claim is made.
