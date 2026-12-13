# Agent Note: Computer Use animations run in an animator process that a Host plugin drives

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-09-cua-animations-animator-process.zh.md)

## Problem

Computer Use shows a border around each operated window and a virtual pointer that plays an operation before its input is posted. Drawing both inside the two native helpers put Metal, Direct3D 12, overlay windows and animation curves into the processes that hold the Accessibility grant, release held input and serve consent. Every change to an animation was a change to a helper, which on macOS is a signed and notarized application, and a different animation could only ship as another helper.

The pointer cannot be drawn from the submission of an operation alone. The helper validates the request and resolves where it acts, including the point of an element operation, and the input must wait until the pointer has arrived.

## Decision

[`dsh-cua-animations`](../../../../packages/computer-use/cua-animations/README.md) is a Host plugin that owns the animations. It translates Computer Use events into instructions for the animator, a native process on each platform that only draws.

- **The helper sends a `prepare` frame, the Host decides when pointer input proceeds.** A helper that is about to act on a request sends a `prepare` frame, with the pointer position when the operation has one, and waits only for pointer input. `cua/operation-prepare` is a `parallel` event, so its listeners finish before CUA tells the helper to act. The helper stops waiting after two seconds, or earlier at the instant one second before the request's deadline, less the time that the click or drag itself takes, so a listener cannot hold input past the operation.
- **Two events, because they mark two moments.** `cua/operation-submit` is emitted for every operation before the helper has seen it, carries the completion of the request, and never delays it: a listener that only follows which windows an Agent uses needs nothing else. `cua/operation-prepare` exists only after the helper accepted the request, so a listener draws nothing for an operation that is refused.
- **Every method sends `prepare`, and only pointer input waits.** A listener that shows keyboard input needs key presses, releases and typed text as well as pointer positions; an event for seven methods would need a second event for the rest. A wait exists so that a pointer animation can arrive before its click. Nothing has to arrive before a key, a release must never be held back, and a read gains nothing from a wait, so those send their frame and act at once.
- **The request asks for its frame.** The Host sets `prepare: true` on a request only while `cua/operation-prepare` has a listener. Listeners come and go with plugins, which a field of the connection's handshake cannot follow, and without a listener the helper exchanges the same frames as before.
- **A helper sends `prepare` frames in one place.** Each helper runs every operation in the same steps. The first makes every check that can refuse the operation before it acts and returns the step that acts. The second, the only code that sends a `prepare` frame, sends it for a request that asked, with the pointer position when the request names its window, and waits when that position is present. After a wait, the third verifies cancellation and the window's geometry, runs the first step again, and acts on its result. A request that did not ask reads no bounds for a frame. A key or mouse-button release is not refused in the first step, so it always reaches its key.
- **A request waits outside the desktop queue.** Each helper runs the desktop operations of all its connections one at a time and confirms the user's input gap in that queue. A request that kept its place through the wait would hold the requests of every other Session for as long as a listener in the Host takes, and its checks would be up to two seconds old when it acts. The request therefore leaves the queue for the wait and afterwards passes the same admission as a new request: its place in the queue, the input gap, and every check of the first step. A request that is refused then has already played its pointer and posts nothing.
- **The Host observes one request.** The native client takes the observer of `prepare` frames with the request, so the code that submits an operation emits `cua/operation-submit` and `cua/operation-prepare` in one place with that operation's Session.
- **Border and pointer stay together.** Both draw in one overlay window and follow one window tracker for each operated window. Two plugins or two processes would each track every operated window.
- **The plugin starts and stops the animator.** It starts the executable that its own native build leaves in the package through `ctx.subprocess` on the first instruction, writes instructions to its standard input, and terminates it when the plugin is unloaded. The animator needs no permission grant: it reads window positions from the system window list and draws. The plugin registers nothing when the executable does not exist. Desktop builds the animator from the installed plugin sources during packaging and verifies its architecture and hash before signing.
- **One private protocol.** Both animators read the same JSON lines on standard input. The protocol carries no version because an animator ships in the same build as the plugin.
- **The border draws on the GPU only.** Metal and Direct3D 12 evaluate one shared color formula. An animator without a usable device, or whose submission failed, omits every border until it restarts and keeps drawing pointers. A CPU rasterizer would be a second implementation of the formula on each platform that has to match the first pixel for pixel.
- **A border expires by time, for each Session.** Each finished operation on a window keeps that Session's border for 60 seconds. A finished pointer action keeps its pointer for 30 seconds. When the turn ends or the Session's Agent is disposed, its borders and pointers start fading immediately unless another Session still holds them.
- **The reply of `activate` and `show` names the window whose border lights.** Their arguments can name only an application, and the provider chooses the window. `finished` of `cua/operation-submit` carries the window from the reply, and the plugin lights it as it lights the window of any other finished operation. The border therefore follows the window onto the screen. Lighting it earlier needs the window before the operation acts, when a hidden or minimized window is not yet on screen and the `prepare` frame carries no window.
- **A border or pointer leaves by fading what is on screen.** After its last Session, it fades to transparent over one second and is released when the fade ends. The fade changes only the opacity of the frame already drawn: an entrance played backwards would draw two seconds of GPU frames for a window that nothing operates, and the entrance is the signal that an Agent has started on a window. An operation during the fade restores full opacity and keeps the same border and pointer, so a window that is operated again does not replay the entrance. A border or pointer whose window has left the screen is released at once, as is every one under reduced motion.
- **The Windows animator hooks window events for each operated process.** It installs one out-of-context event hook for the process of each operated window and none for the desktop, so the windows of other applications do not wake it.

## Alternatives considered

**Keep the drawing in the helpers and let the plugin only switch it on.** The helpers keep the GPU code and its faults, and another animation still needs another helper.

**Drive the pointer from `cua/operation-submit` alone.** That event is emitted when the request is submitted. The Host does not know the resolved point of an element operation, and the helper would post input without waiting for the pointer.

**One plugin for the pointer and one for the border.** Each would track the same windows and stack its own overlay above them.

**Send the `prepare` frame inside the branch of each operation.** Each branch then chooses where the frame falls among its own checks. A branch that sends it before a check plays the pointer for an operation that the helper then refuses, and a branch that reads the window before the wait posts input at a position the window has left.

**Hold the desktop queue through the wait.** No other request can then act between the checks and the input. Every other connection's request waits behind a listener in the Host instead, and input that the user starts during the wait goes unnoticed.

**Start the animator through the platform provider's companion launcher.** The macOS Computer Use application starts the [capture companion](2026-12-03-app-cast-computer-use-companion.md) because screen capture must be attributed to the application that holds the Screen Recording grant. The animator needs no grant, so the launcher would gain a list of kinds, both providers and the macOS helper would carry launch code for a process that uses nothing they hold, and the animator would ship inside the signed application, where a change to an animation is again a helper publication.

**Give the native client its observer at construction.** A connection outlives its requests, so that observer cannot see which operation a `prepare` frame belongs to, and the two events would be emitted from two places.

## Consequences

The helpers' code for the event is one place that sends a `prepare` frame and one bounded wait for all operations. Each keyboard, selection and mouse-button operation is split into the checks it makes and the step that acts, so that its frame follows its checks. The ledger of held keys and buttons refuses a conflicting press under the lock that records it; the same check also runs before the frame, without recording anything, so that a press the ledger refuses sends none. A read makes its remaining checks while it reads, so it can fail after its frame. `show` on macOS selects its window before the frame, except for a hidden application, whose windows can be selected only after it is unhidden. An operation whose window moved or resized during the wait fails with `WINDOW_CHANGED` and posts nothing; one that a check refuses after the wait fails with the error of that check. Without the plugin, or without an animator, operations proceed without either.

Pointer input now waits for a round trip through the Host and the animator, and the first operation also starts the animator. Every listener of `cua/operation-prepare` receives the text of `typeText` and `paste`, which can contain secrets; the event is the only way the text leaves CUA for another plugin. A failed animator is logged and the operation continues; the next operation starts another.

The overlays are windows of another process directly above the operated window. Helper code that enumerates on-screen windows must skip them; the macOS helper recognizes the animator by its executable name, `dsh-cua-animator`, when it reads the front window. That name is the only fact about the animator in either helper.

The plugin adds no public interface besides its configuration and no use of the companion launcher. The animator protocol and the executable's location stay private to the package. The package publishes the animator's sources, so a source checkout or an installed package draws nothing until its native build has run, and a Host in WSL that drives the Windows helper has no animator.

Real-machine evidence belongs to the pull request's test record: on each platform the plugin starts, instructs, restarts and stops the animator that the native build produced.
