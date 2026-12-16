# Agent Note: System-input approval activates the Desktop application through the CUA native helper

Status: implemented

English | [中文](2026-12-16-cua-desktop-activation-via-helper.zh.md)

## Problem

A session's first explicit system-input operation asks the user for approval, but the Agent usually has just brought the target application to the foreground, so the Desktop window presenting the question sits behind it. The user cannot see the question without switching back, and an approval answered from a background window invites accidental input into the target.

The Desktop shell is also the wrong actor for the foreground change. Its Electron main process cannot reliably take the foreground on macOS, where activation from a non-active application is restricted, or on Windows, where `SetForegroundWindow` honors the foreground lock; it also has no access to the input-gap policy that the native helper applies before every foreground change.

## Decision

### The helper activates the application that presents the Host

Before `userQuestions.ask`, `SystemInputControl` sends the native-only request `activateOwner { pid }` on the Agent's CUA connection when the Host runs inside the Desktop shell. The pid is the Host's parent process (`process.ppid`), which the Desktop shell starts as its Electron main process. The request carries no model-visible parameters and is issued only when `process.versions.electron` is defined, so CLI, Web, and WSL Hosts never ask.

The helper owns the whole transition. Admission applies the configured `inputGap.activate` policy, so an active user defers or skips the activation exactly as for a target `activate`; `USER_ACTIVE`, `INPUT_GAP_TIMEOUT`, and `DESKTOP_QUEUE_TIMEOUT` are ordinary skips, and the approval is still asked. An application that already holds the foreground is left untouched. Otherwise the helper performs an ordinary application activation:

| Platform | Activation | Foreground refused |
|---|---|---|
| macOS | `NSRunningApplication.activate`; the application's `activate` handler shows or recreates a missing window | returns `{ activated: false }` |
| Windows | restore the topmost eligible window, then `SetForegroundWindow` | returns `{ activated: false }` |

Other helper errors propagate and stop the approval, as a broken native connection would stop the operation itself.

### No Host ↔ Main control channel

The Desktop Host exposes no `ctx.desktopWindow` service, and Electron Main serves no focus request channel. The Desktop application performs no self-activation for system-input approval; `focusPrimaryWindow` remains owned by the window, tray, protocol, and recovery actions that already used it.

The hidden preparation requests `activateOwner` and the post-approval `activate` do not emit `cua/operation-submit`; observers continue to see only Agent-submitted operations.

## Alternatives considered

**Host ↔ Electron Main `desktop-window` IPC channel with `ctx.desktopWindow`.** This was the branch's first design: an `isFocused`/`focus`/`cancel` request-reply channel with expiry in the Host, an app-boot interface, and Electron-side focusing. It lost because it added a Desktop-only service and a cross-process protocol for one consumer, re-implemented the input-gap timing and stale-request handling outside the helper, and still asked the Electron main process to take the foreground under the same platform restrictions the helper already works around.

**The Host activates the application itself through a new native addon.** It would need a second privileged component with Accessibility access and the same activation logic, duplicating the helper's permissions and settlement behavior.

**Activate the Desktop as a regular CUA target application.** The helper's `activate` requires an application handle resolved through application selection and consent; the harness is not a target application, has no handle, and must not appear in the application consent surface.

**A separate input-gap request followed by an owner activation.** Two requests let user input arrive between the gap check and the activation and keep a second native-only operation with one consumer; folding the activation into one admitted request removes the race.

## Consequences

Every foreground change now comes from one privileged actor with one activation policy, and the Desktop application stays an ordinary application to the computer-use layer. The helper reuses its existing gap configuration and session-lock check, and both platforms perform one ordinary activation call.

The trade-off is that the Desktop window's own show/recreate logic is no longer invoked, and activation does not restore a minimized window on macOS; Windows restores the window as its ordinary activation does. A window hidden by close-to-background cannot be shown from the helper on Windows, where Electron has no equivalent event; approval for a hidden window therefore waits for the user to reopen the application from the tray. On macOS, activating a windowless application triggers the shell's `activate` handler, which shows or recreates the window.

Verification lives in the CUA provider lifecycle tests (order of `activateOwner`, the approval question, and the implicit target `activate`; skip and failure codes), the native schema admission test, the Swift input-gap and protocol tests, the Windows activity and protocol checks, and the CUA recorded-session snapshots.
