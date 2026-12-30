---
kind: upgrade-guide
description: "Cordis renames CordisError to FiberError and replaces INACTIVE_EFFECT with the NOT_LIVE and DISPOSED codes."
---

# Cordis lifecycle errors use FiberError

English | [中文](guide.zh.md)

## Change

The exported `CordisError` class is now `FiberError`. It keeps a stable `code` and optional message override, adds a cross-copy `FiberError.is(error)` brand check, and uses `FiberError.messages` for default messages. The `INACTIVE_EFFECT` code is split into `NOT_LIVE` for operations that require a live fiber (registering effects, listeners or tasks, and `assertLive()`) and `DISPOSED` for operations that require a fiber that has not been permanently disposed (`restart()`, `update()` and `ctx.schedule.submit()`). `PENDING` is the rejection of `await fiber` for a fiber waiting for services; see [Cordis thenable fibers](../cordis-fiber-settle/guide.md).

## Migration

1. Replace imports and checks of `CordisError` with `FiberError`. For errors that may cross separate Cordis copies, use `FiberError.is(error)` instead of `instanceof`.
2. Replace handling of `INACTIVE_EFFECT`. Catch `NOT_LIVE` when a callback raced with unloading or pending startup, and `DISPOSED` when `restart()`, `update()` or `ctx.schedule.submit()` targets a permanently disposed fiber. Code that ignored any lifecycle error should match both codes.
3. Type-check the plugin and exercise its disposal paths. A fiber that is not live throws `NOT_LIVE` for new effects; `restart()` throws `DISPOSED` when `fiber.isDisposed` is true. Confirm the default messages are now `fiber is not live` and `fiber has been disposed`.
