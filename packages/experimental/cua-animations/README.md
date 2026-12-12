---
description: "Border and virtual pointer that Computer Use draws on the windows it operates, for users and maintainers who configure, disable, or debug the animation and its animator process."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-animations

English | [中文](README.zh.md)

## Summary

`dsh-cua-animations` shows where Computer Use works: a click-through cobalt border around each operated window and a virtual pointer that plays every mouse, scroll and element operation before its input is posted. The drawing runs in the animator, a separate process that this plugin starts from the executable its native build leaves in the package. A pointer animation holds back its operation's input for at most `timeoutMs`. Without the plugin, or without a built animator, Computer Use operates as before and draws nothing.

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

The **Computer use animations** row of the [Computer Use bundle](../cua-bundle/README.md) is on by default on macOS and Windows. While loaded with a built animator, the plugin declares itself to [CUA](../cua/README.md)'s `cuaAnimationPreference`, so the **Preferences** section offers **Show operation animations** (backed by `ui-cua.blockAnimations`). Turning off **Show operation animations** switches the animator to static reduced-motion mode so window borders and pointer indicators stay visible without entrance, fade, or travel animations and pointer actions incur no animation wait; switching the component row off disables overlays completely and hides the preference. Computer Use keeps working either way. Desktop builds the animator when it is packaged, and `pnpm run build` builds it in a source checkout. Both need the Swift toolchain on macOS and the .NET SDK on Windows; on a machine without that toolchain, `pnpm run build` prints a warning and skips the animator. An installed package, or a checkout whose build skipped the animator, has none until `pnpm --dir packages/experimental/cua-animations run build:native` builds it for the Host's platform; until then the plugin draws nothing.

### What appears

Reading or operating an explicitly selected window lights its border when the operation finishes. `app.activate()` and `app.show()` name no window; they light the border of the window that they brought to the foreground or restored, also when the operation finishes, so the window appears first and its border follows. The border appears with a two-second entrance: the outline draws from the side midpoints toward the top and bottom centers, then the glow spreads back out from those centers; afterwards it is static. Each finished operation keeps the border for 60 seconds, counted separately for each Session. When the last Session's time ends, the border fades out over one second; an operation that finishes during the fade restores the border without replaying the entrance. A border whose window closes, is minimized or leaves the screen disappears with it, without a fade. During resize, fixed corners and stretchable edges follow the new frame immediately; lighting refreshes at most every 100 ms during continuous resizing and catches up to the final geometry after about 45 ms of quiet.

`mouseMove`, `click`, `drag`, `scroll`, `setValue`, `performAction` and `invoke` on a window show a virtual pointer for motion, contact and drag. The operation's input is posted when the pointer reaches the point of contact, or the end of a drag, and no later than two seconds after the animation starts: the animation of a longer drag is still playing when its input is posted. The pointer stays for about 30 seconds after the operation and then fades out over one second. A pointer operation on the window during the fade keeps the pointer and continues from where it rests. A coordinate operation uses its resolved point; an element operation uses the center of its element, and shows no pointer when that center lies outside the window. An operation that the native helper refuses before it posts input shows no pointer. If the window moves or resizes while the pointer plays, the operation fails with `WINDOW_CHANGED` and posts nothing. The helper makes its other checks again after the pointer played, so an operation also posts nothing when, for example, the user became active or another window covered the target in the meantime. Turning off **Show operation animations**, enabling Reduced Motion on macOS, or disabling client-area animations on Windows skips the entrance and both fades, places the pointer directly at the target, and shows contact and drag as brief static frames without delaying input.

Borders and pointers pass every click through to the window below. When a turn ends or its Session's Agent is disposed, that Session's borders and pointers start fading immediately unless another Session still holds them. If GPU lighting is unavailable, the animator omits the border and continues the pointer.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `timeoutMs` | `10000` | Longest time in milliseconds that one pointer animation holds back the input of its operation, and the time an animator has to exit after the plugin stops it. |

The default exceeds the longest animation the protocol admits, a drag of 5000 ms after the pointer's travel. The native helper additionally stops waiting after two seconds, or earlier at the instant one second before the operation's own deadline, less the time that the click or drag itself takes. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-cua-animations) is the exhaustive source for every accepted field.

### Failures

An animator that cannot start, exits unsuccessfully, or refuses an instruction is logged as a Host warning; the operation continues without that animation, and the next operation starts another animator. The plugin stops an animator that has not answered a `point` instruction after twice `timeoutMs`, and one whose answer it cannot read. Unloading the plugin closes the animator's standard input, terminates the process and waits for its exit.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The Host plugin translates [`cua/*` events](../../../docs/subsystems/computer-use.md#cua-events) into instructions for the animator and owns no drawing. `cua/operation-prepare` with pointer input in a named window becomes `point`, and its listener settles when the animator answers, which is when the native helper is told to act. The plugin sends nothing for the event of any other operation, such as key or text input. A settled `cua/operation-submit` becomes `settle` for the window that its arguments name, or otherwise for the window that the settled `activate` or `show` reports; one with neither sends nothing. `turn/end` and `agent/disposed` become `clear` while an animator is running, which ends the Session's time on every border and pointer. `cuaAnimationPreference` updates become `configure` on a running animator and are sent before the first operation on a freshly started animator when reduced motion is active. The Session id is the `owner` of every operation instruction.

The plugin starts the animator on the first instruction through `ctx.subprocess`, and again after it exits. The executable is `native/bin/<platform>-<arch>/dsh-cua-animator`, with `.exe` on Windows, where [`native/build.mjs`](native/build.mjs) leaves it; inside a packaged Desktop it is the copy unpacked beside `app.asar`. The plugin registers no listener when that file does not exist. The animator needs no permission of its own: it reads window positions from the system window list, and uses neither the accessibility API nor screen capture.

### Animator protocol

The animator reads UTF-8 JSON lines on standard input and writes one answer line for each: `{"id":1}`, or `{"id":1,"error":"…"}` for an instruction it refuses. Instructions may overlap, and answers carry the `id` of their instruction. A window that does not exist is a successful instruction that draws nothing. The animator exits, removing every border and pointer, when standard input closes.

| Instruction | Effect | Answered |
|---|---|---|
| `{"id","method":"configure","reducedMotion"}` | Switches whether the animator forces its static reduced-motion presentation (combined with the operating system setting) and refreshes active overlays immediately. | At once. |
| `{"id","method":"point","owner","window","pointer":{"x","y","gesture"},"timeoutMs"}` | Moves the pointer of `window` to the position in window coordinates and plays `gesture`: `{"kind":"move"}`, `{"kind":"click","count","holdMs"}` or `{"kind":"drag","toX","toY","durationMs"}`. | When the input that the gesture stands for should be posted, at most `timeoutMs` after arrival. |
| `{"id","method":"settle","owner","window"}` | Starts the 30-second stay of the owner's pointers and lights the border of `window` for 60 seconds. Each fades out over one second when its time ends. | At once. |
| `{"id","method":"clear","owner"}` | Ends the owner's time on every border and pointer. Each one that no other owner keeps fades out over one second. | At once. |

`window` is the provider-issued window identifier. The protocol is private to this package and its two animators; it carries no version, because the animator ships in the same build as the Host plugin.

### Source map

| Path | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Event listeners and configuration. |
| [`src/animator.ts`](src/animator.ts) | The animator process: its start and stop, and instruction answers on its standard streams. |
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

- A pointer animation delays the input of its operation by its own length, up to `timeoutMs`.
- A finished operation can light its window even when the native helper refused the operation. The border and pointer appear only when both window dimensions reach 80 points on macOS or 80 device-independent pixels on Windows.
- Each overlay is a window of the animator process directly above the operated window. Helper code that enumerates on-screen windows must skip it; the macOS helper recognizes the animator by its executable name, `dsh-cua-animator`, when it reads the front window.
- The animator keeps running, with the memory its drawing allocated, after its last border and pointer leave. It exits when the plugin is disposed or the Host exits.
- The animator runs on the Host's own platform. A Host in WSL that drives the Windows helper has no animator and draws nothing.
- The package publishes the animator's sources and no prebuilt executable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

The macOS animator is a Swift package: `python3 packages/experimental/cua-macos/native/tests/test_swift.py --package-path packages/experimental/cua-animations/native --no-parallel` runs its tests, which compare border pixels with [`tests/fixtures/window-border-pixels.csv`](native/tests/fixtures/window-border-pixels.csv) and pointer curves with shared vectors. The Windows animator's checks are their own project: build [`native/windows/CuaAnimator.slnx`](native/windows/CuaAnimator.slnx), then run `dotnet run --project packages/experimental/cua-animations/native/windows/tests/CuaAnimator.Tests.csproj --configuration Release --no-build`, with `--gpu-border <directory>` in an interactive session for the border pixels, or `--overlays <animator executable>` for the time a built animator keeps its border and pointer windows and the opacity steps of a border fade. `native/tests/benchmark/border_resize.py` measures border redraw during a scripted resize.

</details>
