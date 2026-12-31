---
kind: upgrade-guide
description: "Cordis moves the reflection and plugin registries to Context symbol keys; legacy ctx.reflect, ctx.registry, ctx.accessor and ctx.mixin stay as deprecated aliases."
---

# Cordis service and component hosts move to symbol keys

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/cordis` moves the reflection service (`ReflectService`, now `ServiceRegistry`) to `ctx[Context.services]` and the plugin registry (`RegistryService`, now `ComponentRegistry`) to `ctx[Context.components]`. `Context` mixes only `get`, `set`, and `provide`. The old `ctx.reflect`, `ctx.registry`, `ctx.accessor(...)`, and `ctx.mixin(...)` remain as deprecated aliases that delegate to those symbol hosts and will be removed in a later breaking release. `ctx.events` is unchanged.

## Migration

1. Replace `ctx.reflect` with `ctx[Context.services]` and `ctx.registry` with `ctx[Context.components]`; carry the same replacement through aliases such as `this.ctx.reflect` and `root.registry`.
2. Replace `ctx.accessor(...)` with `ctx[Context.services].accessor(...)` and `ctx.mixin(...)` with `ctx[Context.services].mixin(...)`. `ctx.get`, `ctx.set`, and `ctx.provide` keep their signatures.
3. Keep `ctx.events` as-is; the event bus is not symbol-keyed.
4. Run your plugin's type check and confirm that it registers its services and plugins through the symbol hosts at runtime.
5. Avoid adding new uses of the deprecated aliases; they will be removed in a later breaking release.
