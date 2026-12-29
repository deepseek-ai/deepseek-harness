---
kind: upgrade-guide
description: "Cordis fibers become thenable: awaiting ctx.use() resolves to the plugin instance and rejects pending or disposed fibers, fiber.settle() and fiber.snapshot are added, and fiber.await() is deprecated."
---

# Cordis thenable fibers, `fiber.settle()` and `fiber.snapshot`

English | [中文](guide.zh.md)

## Change

Plugins using `@deepseek-ai/cordis` observe these changes:

- `ctx.use()`, `ctx.inject()` and `ctx.plugin()` return the `Fiber` itself instead of a wrapper object. Every `Fiber<T>` is thenable, including `ctx.fiber` and the members of `runtime.fibers`.
- `await fiber` waits until the fiber settles. It resolves to the class instance of an `ACTIVE` class plugin, or to `undefined` for function and object plugins; it no longer resolves to the fiber. It rejects with the original error when the fiber is `FAILED`, with `FiberError('PENDING')` when required services are missing (`error.inject` lists them), and with `FiberError('DISPOSED')` when the fiber is disposed. Before this change, a pending or disposed fiber resolved.
- `fiber.settle()` waits for in-flight lifecycle phases and resolves to the settled snapshot without rejecting. `fiber.snapshot` returns the current state with its data: `inject` for `PENDING`, `value` for `ACTIVE`, `reason` for `FAILED`, `inertia` for `LOADING` and `UNLOADING`.
- `fiber.await()` is deprecated. It resolves to `undefined` instead of the fiber and still rejects only when the fiber is `FAILED`.
- An `async` function that returns a fiber, `Promise.resolve(fiber)` and `Promise.all([fiber])` now await the fiber.

## Migration

1. Replace `const fiber = await ctx.use(plugin)` with `const fiber = ctx.use(plugin)` followed by `await fiber`. Use the resolved value only as the plugin instance.
2. Where a fiber may legitimately wait for services, replace `await fiber` or `await fiber.await()` with `await fiber.settle()` and inspect the returned snapshot. Keep `await fiber` where the fiber must become active.
3. Replace remaining `fiber.await()` calls with `await fiber` or `fiber.settle()`. To read the error of a failed fiber, store `const settled = await fiber.settle()` and read `settled.reason` when `'reason' in settled`, instead of catching `fiber.await()`.
4. Return fibers from `async` functions inside an object, or return them from a synchronous function, so promise resolution does not await them.
5. Type-check the plugin; a `const fiber = await ctx.use(...)` that still expects a fiber fails to compile. Then load it with a missing dependency and confirm the code that awaits its fiber handles the `PENDING` rejection or uses `settle()`.
