---
kind: upgrade-guide
description: "A Cordis fiber signal obtained while the fiber is live aborts synchronously when the fiber starts unloading, and abort listeners must not change the fiber's state."
---

# Cordis fiber signal timing

English | [中文](guide.zh.md)

## Change

Plugins using `@deepseek-ai/cordis` observe a change in `fiber.signal`. A signal obtained while the fiber is live now aborts synchronously when the fiber enters `UNLOADING`, before the `internal/status` notification, instead of one microtask after the transition. Reading `fiber.signal` again after the transition already returned an aborted signal, so only a retained signal reference changes. A fiber that is still `LOADING` stays `LOADING` when a restart or disposal starts, and its signal does not abort until the load finishes and the fiber enters `UNLOADING`. Abort listeners now run inside the state transition and must not change the fiber's state, for example by calling `fiber.restart()` or `fiber.dispose()`.

## Migration

1. Keep abort listeners to cleanup that does not change the fiber's state; move any `fiber.restart()` or `fiber.dispose()` call out of the listener to the code path that owns the fiber's lifecycle.
2. Remove workarounds that awaited a microtask or an `abort` event after a live fiber started unloading before reading a retained `signal.aborted`.
3. With an active plugin, keep `const signal = fiber.signal`, then restart or dispose it and confirm `signal.aborted` is `true` immediately after the call starts, while the next execution receives a fresh signal that is not aborted. A restart or disposal during loading still aborts the signal only after the load finishes.
