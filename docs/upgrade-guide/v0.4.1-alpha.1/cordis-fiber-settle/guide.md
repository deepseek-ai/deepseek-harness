---
kind: upgrade-guide
description: "Cordis fibers become thenable: awaiting ctx.use() resolves to the plugin instance and rejects pending or disposed fibers, fiber.settle() and fiber.snapshot are added, and fiber.await() is deprecated."
---

# Cordis thenable fibers, `fiber.settle()` and `fiber.snapshot`

English | [中文](guide.zh.md)

## Change

- `ctx.use()`, `ctx.inject()` and `ctx.plugin()` return the `Fiber` itself instead of a wrapper. Every `Fiber<T>` is thenable, including `ctx.fiber`, so an `async` function returning a fiber, `Promise.resolve(fiber)` and `Promise.all([fiber])` await it.
- `await fiber` waits until the fiber settles. It resolves to the instance of an `ACTIVE` class plugin, or `undefined` for other plugins, not to the fiber. It rejects with the original error when `FAILED`, with `FiberError('PENDING')` when required services are missing (`error.inject` lists them), and with `FiberError('DISPOSED')` when disposed. Pending and disposed fibers used to resolve.
- `fiber.settle()` waits the same way and resolves to the settled snapshot without rejecting: `inject` for `PENDING`, `value` for `ACTIVE`, `reason` for `FAILED`. `fiber.snapshot` reads the current state synchronously.
- `fiber.await()` is deprecated, resolves to `undefined`, and rejects only when `FAILED`.

## Migration

`fiber.await()` mixed two questions. Resolving for a pending fiber made the caller continue as if the plugin ran: a bot was shown running while its adapter waited for a service, and a Session was created while its MCP clients waited for `tools`. Decide at each call site whether you need the plugin active or only its outcome:

1. Use `await fiber` when the following code needs the plugin running: it uses the services or instance the plugin provides, reports success, or publishes something that depends on it. When a missing service of the child is also required by your plugin, add it to your own `inject`, so the child cannot stay pending and `await fiber` means "activated or failed".
2. Use `await fiber.settle()` when you need the outcome without requiring activation: reporting state or diagnostics, reading the failure of a fiber that may have failed (`const settled = await fiber.settle()`, then `settled.reason` when `'reason' in settled`), or waiting for teardown after `dispose()` or a registry removal.
3. Only when a pending fiber is a valid result and a failure must still propagate, as for UI waiting on an optional Remote or a prompt waiting on an optional `systemPrompt`, call `settle()` and throw `settled.reason` when `settled.state` is `FAILED`. Keep these sites few and explicit.
4. Replace `const fiber = await ctx.use(plugin)` with `const fiber = ctx.use(plugin)` followed by `await fiber`, and use the resolved value only as the plugin instance. Return fibers from `async` helpers inside an object, or from synchronous helpers.
5. Await fibers in dependency order instead of `Promise.all()`: a consumer whose provider is still loading settles as `PENDING`.
6. Type-check the plugin; a `const fiber = await ctx.use(...)` that still expects a fiber fails to compile. Then load it with a missing dependency and confirm each awaiting site either declares the dependency, handles the `PENDING` rejection, or uses `settle()`.
