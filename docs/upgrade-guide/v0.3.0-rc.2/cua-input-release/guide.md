---
kind: upgrade-guide
description: "Windows CUA programs must pair window input with owned releases, and repeated mouse downs no longer add a press on Windows or macOS."
---

# Pair CUA releases with the original press

English | [中文](guide.zh.md)

## Change

Windows tracked only system input during program cleanup. It now reports window keys and mouse buttons too and releases all held inputs in reverse dispatch order on failure, cancellation and reset. A window up without a matching press can now return `INPUT_NOT_HELD`. Repeating an ordinary key sends a repeat without adding another hold. Repeating a modifier or changing a held key’s input mode returns `INVALID_ARGUMENT`.

On macOS, a second mouse down could return `INPUT_BUSY`. Windows could post another window message. Both providers now return `dispatched: false` for a repeated mouse down on the same connection, application, window and button. The original release route stays in effect.

## Migration

1. Keep the original window object. Match the `useSystemInput` option of `sendKeyEvent` when releasing a key. Pair each mouse hold with one `toggleMouse` up. To click again, release the button first.
2. Upgrade the Windows helper with the provider, including a custom `helperPath`. After failed cleanup, `cua_reset` can restore access only when the original helper confirms release on disconnect. If release remains uncertain, inspect the desktop before starting another task.
3. Verify that a successful program holding a window key lists it in the reminder and that resetting releases it. Select the application again after reset.
