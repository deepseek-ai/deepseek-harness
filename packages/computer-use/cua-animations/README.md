---
description: "Border and virtual pointer that Computer Use draws on the windows it operates, for users and maintainers who configure, disable, or debug the animation and its animator process."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-animations

English | [中文](README.zh.md)

## Summary

`dsh-cua-animations` marks the window that Computer Use operates with a click-through cobalt border and shows the target of pointer actions. A separate native process, the animator, draws both overlays. You can keep the indicators visible with reduced motion or disable the component to hide both. Computer Use continues to work without the plugin or a built animator.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Turning on [Computer Use](../cua/README.md) also loads **Computer use animations** on macOS and Windows. When the component is active and the animator executable exists, the plugin registers with CUA's `cuaAnimationPreference` and **Show operation animations** appears under **Preferences**.

- Turn off **Show operation animations** (`ui-cua.blockAnimations: true`) to keep the border and pointer in static mode. The same mode applies whenever macOS **Reduce Motion** is on or Windows client-area animations are off. Turning the plugin preference back on respects the system setting.
- The border and pointer stay while Computer use is on; Plugins offers no switch that removes them.

Desktop builds the animator during packaging. In a source checkout, `pnpm run build` warns and skips the animator if the Swift toolchain on macOS or the .NET SDK on Windows is missing. With the toolchain installed, run `pnpm --dir packages/computer-use/cua-animations run build:native` from the repository root or `pnpm run build:native` inside the installed package.

### What appears

Reading or operating a selected window lights its border when the operation finishes. When `app.activate()` or `app.show()` names no window, the animator lights the window that the operation brings forward or restores. The border follows the window as it moves or resizes and disappears when the window closes, is minimized or leaves the screen.

For `mouseMove`, `click`, `drag`, `scroll`, `setValue`, `performAction` and `invoke`, the pointer marks the resolved coordinates or the center of the target element. An element whose center lies outside the window has no pointer. Clicks pass through both overlays.

| Feedback | Animations on | Static mode |
|---|---|---|
| Border | The outline draws from the side midpoints toward the top and bottom centers, then the glow spreads outward while a cobalt hint pill rises above the bottom rim (full text at ≥ 360 logical px, short “DSH operating” label at 220–359, circular icon-only badge below 220 down to 80). The entrance takes two seconds. | The finished border and hint pill appear immediately. |
| Pause status | When every active Session holding a window is paused on a blocking wait (`agent/paused`), the border blends smoothly over 250 ms to cool mist gray while the pill fades out, swaps to the pause icon and unified paused message (“DeepSeek Harness is paused”, localized to the app language), and fades back in; both transition back to cobalt once any holder resumes (`agent/resumed`). | Both update immediately in place without transition. |
| Pointer | The pointer travels to the target. Its idle glow pulses except while the pointer is shared with a preview. | The pointer jumps to the target and stays still. |
| Click | The pointer presses down and a ripple expands. | The pointer shrinks and brightens with a fixed ripple for 200 ms. |
| Drag | The pointer slides along the drag path. | The pointer shows the press at the start for 200 ms, then jumps to the end and shows a dashed line for 260 ms. |
| Last owner releases the overlay | Fade out over one second. | Hide immediately. |

Each Session keeps the border for 60 seconds after a window operation and the pointer for about 30 seconds after a pointer action. While running, the hint pill fades out after 10 seconds while the border remains (reappearing only on fresh border entry, border restore from fade, or resume from pause); while paused, the pill stays visible until resumed or the border leaves. While a Session is paused, its remaining 60-second border hold freezes and resumes with the leftover time when the pause ends. When multiple Sessions hold the same window, each Session's timeout and pause state are tracked independently; the window shows as paused only when no running holder remains. The Session releases both overlays when its turn ends or its Agent is disposed. During a fade, a new operation can restore the border without replaying its entrance or continue from the pointer's current position.

On macOS, the animator asks the system screenshot picker to skip the feedback panel. You can select the window beneath it while the border and pointer remain visible on screen. The window screenshot omits both overlays.

In static mode, the animator acknowledges a pointer action after scheduling the feedback. Input can still wait for that reply, including process startup and IPC. The helper does not wait for the static frames to finish. A new pointer action in the same window replaces them immediately.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `timeoutMs` | `10000` | Animator time limit for a pointer gesture in milliseconds. Also the grace period for stopping the animator. |

In animated mode, the animator normally replies on arrival for a move, at contact for a click, or as the slide begins after the 200 ms grip for a drag. A following action waits out any remaining click hold or drag slide plus a 200 ms cooldown before moving, and the default limit accommodates that wait after a 5000 ms hold or drag. The native helper waits at most two seconds for dispatch and reserves the gesture duration plus one second before its own deadline. It can post input while a long animation is still playing. See the [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-cua-animations) for accepted values.

### Failures

If the native helper rejects the action before sending a pointer target, no pointer appears. After waiting for dispatch, the helper checks the target again. A move or resize can cause `WINDOW_CHANGED`, and other checks such as user activity or an obscured target can also prevent input. The border can still light when the operation finishes.

For feedback or window screenshot problems, look for `CUA_ANIMATOR_DIAGNOSTIC` in the Host log. The Host reads stderr as the animator runs and logs the first warning of each recognized kind per process. Computer Use continues after a tracking failure and retries tracking on the next window operation.

| Warning in the Host log | What failed | Effect |
|---|---|---|
| `NATIVE_TRACKING_SYMBOLS` | Required macOS SkyLight functions are unavailable. | The animator closes all overlays. |
| `NATIVE_TRACKING_SUBSCRIBE` | SkyLight rejected an event subscription. The warning includes the event number and status. | The animator closes all overlays. |
| `NATIVE_TRACKING_SELECT` | SkyLight rejected the set of windows to track. The warning includes the status. | The animator closes all overlays. |
| `NATIVE_TRACKING_HOOK` | Windows could not install a WinEvent hook for the reported event range. | The animator releases partial registrations and skips drawing for that target. |
| `NATIVE_FEEDBACK_CAPTURE` (macOS) | SkyLight could not set `IgnoreForScreencaptureWindowSelection` on the panel. | Feedback and Computer Use continue. The system screenshot picker may select the panel and fail to capture the window. |

If GPU lighting is unavailable, the pointer can still appear without a border. The Host also warns on startup failure, instruction refusal or unexpected exit. A refused instruction leaves the animator running. An unexpected nonzero exit or signal produces `CUA_ANIMATOR_EXITED` with up to the last 64 KiB of stderr.

The plugin stops the animator on an unreadable reply or a `point` unanswered for twice `timeoutMs`. The next instruction starts a new process if needed. Unloading the plugin closes stdin, terminates the process and waits for it to exit.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The Host plugin translates [`cua/*` events](../../../docs/subsystems/computer-use.md#cua-events) into animator instructions. The Session ID identifies the `owner`.

- On `cua/operation-prepare`, the plugin sends `point` only for pointer input targeting a window. The listener waits for the reply. If the helper requested a wait and the request is still active, the Host sends `dispatch` once the prepare listeners finish.
- When the operation reported by `cua/operation-submit` finishes, the plugin sends `settle` for the specified window or the window returned by `activate` or `show`. Without either window ID it sends nothing.
- On `agent/paused` and `agent/resumed`, the plugin tracks active blocking waits per Session and sends `hint` (with `paused: true` and the localized unified paused message, or `text: null` and `paused: false`) when a Session enters or leaves the paused state. When the last wait ends with `cancelled: true`, the paused state stays until `clear` (avoiding a cobalt flash during turn cancellation) or a later operation. Active hints are replayed if a fresh animator starts while paused.
- Changes to the `locale` settings namespace (falling back to the system locale and English across the eight baseline locales) send `configure` with `defaultHint` and `defaultShortHint` and refresh paused hints on the running animator.
- On `turn/end` or `agent/disposed`, the plugin drops tracked pauses and sends `clear` to the running animator.
- Changes to `cuaAnimationPreference` send `configure` to the running animator. A new animator receives `configure` with the current reduced-motion state and localized default hints before its first instruction; the animator carries no built-in hint copy.

The plugin starts the animator through `ctx.subprocess` on the first instruction after plugin load or process exit. The executable is `native/bin/<platform>-<arch>/dsh-cua-animator`, with `.exe` on Windows, where [`native/build.mjs`](native/build.mjs) leaves it; inside a packaged Desktop it is the copy unpacked beside `app.asar`. The plugin registers no listener when that file does not exist. The animator needs no permission of its own: it reads window positions from the system window list, and uses neither the accessibility API nor screen capture.

### Window tracking and expiry

SkyLight notifications on macOS and WinEvent hooks on Windows drive window updates. Both animators react to system motion preferences while overlays are visible. When the overlays are idle, neither animator polls window geometry. During a move or resize, macOS samples geometry on display frames until about 100 ms after the last change. Corners keep their size as edges stretch. After the entrance, lighting redraws at most once per 100 ms during continuous resizing and catches up after about 45 ms of quiet.

For each border and pointer, the last running owner's deadline determines the next expiry wake-up (switching a mixed window to paused or starting a fade), and a running hint pill adds a wake-up at 10 seconds; while only paused owners remain, no expiry wake-up is scheduled. A single wake-up covers the earliest pending change across windows. Core Animation handles fades on macOS. Windows updates opacity about every 16 ms during a fade and schedules the last step at the fade deadline.

### Animator protocol

With [Application cast](../app-cast/README.md) loaded, the Host registers the `cua-pointer` source through `ctx.appCastOverlays`. Subscriptions never launch the animator. The Host sends active subscriptions on startup. Swift and C# each plan and play desktop motion locally. The Host forwards snapshots to the TypeScript and CSS renderer in `app-cast.overlay`. TypeScript passes the coordinates and gesture durations to CSS and computes the start and press offsets at mount. CSS sequences the press, slide and release, interpolating motion independently of the video frame rate. Dispatch never waits for the preview.

The animator's `cursor` event carries the subscription ID, action sequence, start time and motion parameters, with a null pointer when hidden. A transient includes a `rect` relative to the document's top left, in macOS points or Windows physical pixels. Moving or resizing either window updates placement only if the relative rectangle changes. The sequence stays the same so the preview does not replay the action.

The animator reads UTF-8 JSON lines from stdin. For each instruction with a numeric `id`, stdout carries one reply, either `{"id":1}` for success or `{"id":1,"error":"…"}` for refusal. Instructions can overlap. Match replies by `id`. An instruction targeting a missing window succeeds without drawing. Closing stdin removes all overlays and ends the process.

| Instruction | Effect | Answered |
|---|---|---|
| `{"id","method":"configure","reducedMotion","defaultHint","defaultShortHint"}` | Switches whether the animator forces its static reduced-motion presentation (combined with the operating system setting), sets the localized full and compact default automation hints, and refreshes active overlays immediately. | At once. |
| `{"id","method":"point","owner","window","pointer":{"x","y","gesture"},"timeoutMs"}` | Moves the pointer of `window` to the position in window coordinates and plays `gesture`: `{"kind":"move"}`, `{"kind":"click","count","holdMs"}` or `{"kind":"drag","toX","toY","durationMs"}`. | In static mode, after scheduling the feedback. In animated mode, at the gesture's dispatch point or its time limit. |
| `{"id","method":"settle","owner","window"}` | Starts the 30-second stay of the owner's pointers and lights the border of `window` for 60 seconds. | At once. |
| `{"id","method":"hint","owner","text","shortText","paused"}` | Marks `owner` paused (freezing its remaining border hold) or running (resuming it) and sets the localized full and compact paused hint text; a window blends both border and pill to cool mist gray only when all active owners are paused, blending back to cobalt when any owner is running. | At once. |
| `{"id","method":"clear","owner"}` | Ends the owner's time on every border and pointer and clears its hint override. Other owners keep their holds. | At once. |
| `{"id","method":"watch","watch","owner","window"}` | Watch a Session’s pointer motion. For a transient, also pass its enclosing `document` window ID. | At once. |
| `{"id","method":"unwatch","watch"}` | Stop the subscription. | At once. |

`window` is the provider-issued window identifier. The protocol is private to this package and its two animators; it carries no version, because the animator ships in the same build as the Host plugin.

### Source map

| Path | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Event listeners and configuration. |
| [`src/animator.ts`](src/animator.ts) | Process lifetime, instruction replies and forwarding native warnings to the Host. |
| [`native/macos`](native/macos) | macOS animator: instruction loop, overlay panels, Metal border, pointer layers. |
| [`native/windows`](native/windows) | Windows animator: instruction loop, overlay windows, D3D12 border, pointer. |
| [`native/window-border`](native/window-border) | Border color formula that the Metal and HLSL kernels share. |
| [`native/build.mjs`](native/build.mjs) | Builds the animator for the Host's platform into `native/bin`, with the build record that Desktop packaging checks. On macOS it places the Metal source beside the executable. |

Each animator builds its border pipeline on first use. Windows caches the compiled shaders under `%LOCALAPPDATA%\DeepSeekHarness\cua\shaders` for reuse after restart. The cache key covers the HLSL with its shared header, entry point, target profile and compiler options.

On macOS, Metal rasterizes the perimeter tiles directly into sRGB `CAMetalLayer` drawables, which Core Animation presents without CPU readback, at up to 60 frames per second during the entrance. On Windows, D3D12 rasterizes them into premultiplied BGRA8 DirectComposition swap chains; its pixel shader evaluates the same color function as Metal, and the animator releases the D3D12 device once no border remains visible.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer Use subsystem](../../../docs/subsystems/computer-use.md) — the events this plugin listens to.
- [macOS provider](../cua-macos/README.md) and [Windows provider](../cua-windows/README.md) — the helpers that send the `prepare` frame behind `cua/operation-prepare`.

-----

<a id="model-experience"></a>
## Model Experience

None, as the animations are drawn for the person watching the desktop and add no model context, tools or Session events.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A missed window notification can leave an overlay out of position until the next event, operation or expiry.
- The border and pointer appear only when both window dimensions reach 80 points on macOS or 80 device-independent pixels on Windows.
- Each overlay is a window of the animator process directly above the operated window. Helper code that enumerates on-screen windows must skip it; the macOS helper recognizes the animator by its executable name, `dsh-cua-animator`, when it reads the front window.
- After all overlays disappear, the animator stops tracking windows but keeps running and can retain cached drawing resources. It exits when the plugin is disposed or the Host exits.
- The animator runs on the Host's own platform. A Host in WSL that drives the Windows helper has no animator and draws nothing.
- The package publishes the animator's sources and no prebuilt executable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

The macOS animator is a Swift package: `python3 packages/computer-use/cua-macos/native/tests/test_swift.py --package-path packages/computer-use/cua-animations/native --no-parallel` runs its tests, which compare border pixels with [`tests/fixtures/window-border-pixels.csv`](native/tests/fixtures/window-border-pixels.csv) and pointer curves with shared vectors. The Windows animator's checks are their own project: build [`native/windows/CuaAnimator.slnx`](native/windows/CuaAnimator.slnx), then run `dotnet run --project packages/computer-use/cua-animations/native/windows/tests/CuaAnimator.Tests.csproj --configuration Release --no-build`, with `--gpu-border <directory>` in an interactive session for the border pixels, or `--overlays <animator executable>` for the time a built animator keeps its border and pointer windows and the opacity steps of a border fade. `native/tests/benchmark/border_resize.py` measures border redraw during a scripted resize.

</details>
