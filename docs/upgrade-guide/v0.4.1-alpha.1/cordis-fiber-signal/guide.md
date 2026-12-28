---
kind: upgrade-guide
description: "Cordis fiber signals abort synchronously when the fiber starts unloading, and abort listeners must not change the fiber's state."
---

# Cordis fiber signal timing

English | [中文](guide.zh.md)

## Change

Plugins using `@deepseek-ai/cordis` observe a change in `fiber.signal`. The signal now aborts synchronously when the fiber enters `UNLOADING`, before the `internal/status` notification, instead of one microtask after the transition. Code that reads `fiber.signal.aborted` right after starting a restart or disposal sees `true`, matching `fiber.isLive`. Abort listeners now run inside the state transition and must not change the fiber's state, for example by calling `fiber.restart()` or `fiber.dispose()`.

## Migration

1. Keep abort listeners to cleanup that does not change the fiber's state; move any `fiber.restart()` or `fiber.dispose()` call out of the listener to the code path that owns the fiber's lifecycle.
2. Remove workarounds that awaited a microtask or an `abort` event after starting a restart or disposal before reading `fiber.signal.aborted`.
3. Restart and dispose the plugin, and confirm `fiber.signal.aborted` is `true` immediately after the call starts, while the next execution receives a fresh signal that is not aborted.
