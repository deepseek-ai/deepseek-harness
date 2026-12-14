---
kind: upgrade-guide
description: "Windows CUA programs must release held mouse buttons before repeating a press or switching input modes."
---

# Release held input on Windows through the original window

English | [中文](guide.zh.md)

## Change

Windows tracked only system input during program cleanup. It now reports window keys and mouse buttons too and releases all held inputs in reverse dispatch order on failure, cancellation and reset. A window up without a matching press can now return `INPUT_NOT_HELD`. Repeating an ordinary key sends a repeat without adding another hold. Repeating a modifier or changing a held key’s input mode returns `INVALID_ARGUMENT`.

Windows could previously accept a second mouse down or let system and window presses overlap. Repeating a held button on the same target or mixing system and window mouse presses now returns `INPUT_BUSY`. This also applies to conflicting clicks and drags.

## Migration

1. Keep the original window object. Match the `useSystemInput` option of `sendKeyEvent` when releasing a key. Pair each mouse hold with one `toggleMouse` up. Release held mouse buttons before switching input modes.
2. Upgrade the Windows helper with the provider, including a custom `helperPath`.
3. Verify that a successful program holding a window key lists it in the reminder and that resetting releases it. Select the application again after reset.
