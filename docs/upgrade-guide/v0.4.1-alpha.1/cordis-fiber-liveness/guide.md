---
kind: upgrade-guide
description: "Cordis deprecates nullable fiber.uid and assertActive(), restricts new registrations to live fibers, and exposes runtime.fibers as a Set."
---

# Cordis fiber identity and liveness

English | [中文](guide.zh.md)

## Change

Plugins using `@deepseek-ai/cordis` should stop using `fiber.uid` for both identity and disposal. The read-only `fiber.id` stays numeric after disposal. The deprecated `fiber.uid` getter remains for compatibility: it returns `null` once disposal starts and `fiber.id` otherwise. `fiber.assertLive()` replaces `fiber.assertActive()` and checks the lifecycle state rather than disposal; the deprecated `fiber.assertActive()` remains as an alias of `fiber.assertLive()`. Registering effects, listeners or child plugins outside `LOADING` and `ACTIVE` throws `FiberError('NOT_LIVE')`, even if the fiber has not been disposed; `restart()` and `update()` on a permanently disposed fiber throw `FiberError('DISPOSED')`. `runtime.fibers` is a `Set<Fiber>` instead of a `DisposableList<Fiber>`.

## Migration

1. Use `fiber.id` for identity and `fiber.isDisposed` for the old `fiber.uid === null` check. Await `fiber.dispose()` if you need cleanup to finish.
2. Before registering work, check `fiber.isLive` or call `fiber.assertLive()` to throw on failure. Do not substitute `!fiber.isDisposed`: a pending fiber is not live, and a loading fiber can still be live after disposal starts. Check `fiber.isReady` for service availability (`ACTIVE` only).
3. Replace `runtime.fibers.length` with `runtime.fibers.size` and indexed access with iteration. Existing `for...of` loops still work.
4. If you guard `ctx.schedule.submit()` with `fiber.uid !== null`, use `!fiber.isDisposed`, not `fiber.isLive`. Submission registers no effect and remains allowed while the caller unloads for a restart.
5. If you construct a `PluginFiber` for `@deepseek-ai/dsh-action-cards`, provide `isLive` instead of `uid` and `state` on each fiber in the parent chain.
6. Type-check your plugin, then restart and dispose it. Confirm the same fiber keeps its ID and that callbacks arriving during `UNLOADING` do not register new work.
