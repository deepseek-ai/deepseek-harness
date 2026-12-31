---
kind: upgrade-guide
description: "`ctx.get(name)` no longer accepts a second `strict` argument and now follows property-access visibility, returning a provider's service to its own fiber, descendants, and injectors while that provider is loading or unloading."
---

# `ctx.get(name)` drops its `strict` argument and follows property access

English | [中文](guide.zh.md)

## Change

Vendored `@deepseek-ai/cordis` imports [cordiverse/cordis#428](https://github.com/cordiverse/cordis/pull/428). `ctx.get(name, strict?)` becomes `ctx.get(name)`. The lookup now matches `ctx.<name>` property access: it returns the service when the providing fiber is ready (`fiber.isReady`), or when the calling fiber or one of its ancestors provides it, or when the calling code has the service injected; otherwise it returns `undefined`. The removed `strict` argument defaulted to `true`, so every earlier call returned `undefined` for a provider that was not ready, including reads from the provider's own fiber, its descendants, and fibers that injected it. `ctx.get()` already returned `undefined` when no service was provided, regardless of `strict`: the removed argument only controlled whether an implementation from a provider that was not ready was returned, so passing `false` was not an optional-lookup switch.

Affected: downstream plugins that pass a second argument to `ctx.get`, and plugins whose `ctx.get` reads run inside a provider fiber or an injected fiber while that provider is loading or unloading, such as during `effect` cleanup or an async `apply`.

## Migration

1. Remove the second argument from every `ctx.get` call:
   ```diff
   - const service = ctx.get('myService', false)
   + const service = ctx.get('myService')
   ```
2. If a read used `undefined` to detect that the provider is not ready or that the application is shutting down, decide from lifecycle state instead: read the provider fiber's `isReady` for availability, and check the `ctx.fiber.signal` captured for the current execution, or `ctx.fiber.isLive`, before starting new work. Do not compare `fiber.state`. `ctx.get` now returns the service to its provider, its descendants, and its injectors until the provider is disposed.
3. If the plugin requires the service, declare it in `inject` and read it as a property (`ctx.myService`) instead of calling `ctx.get`; keep `ctx.get` for services that a real composition can lack. Reads from fibers outside the provider, its descendants, and its injectors still observe `undefined` while the provider loads or unloads.
4. Confirm with `rg "ctx\.get\([^)]*,"` across your plugin sources, then load and exercise the plugin against the updated runtime.
