---
kind: upgrade-guide
description: "Cordis moves the reflection and plugin registries to Context symbol keys and removes ctx.accessor/ctx.mixin from the context surface."
---

# Cordis service and component hosts move to symbol keys

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/cordis` no longer exposes `ctx.reflect` or `ctx.registry`. The reflection service (`ReflectService`, now `ServiceRegistry`) is `ctx[Context.services]`, and the plugin registry (`RegistryService`, now `ComponentRegistry`) is `ctx[Context.components]`. `Context` mixes only `get`, `set`, and `provide` onto `ctx`; `accessor` and `mixin` are reached on `ctx[Context.services]`. `ctx.events` is unchanged. Plugins that read the old properties or call the removed context methods must migrate.

## Migration

1. Replace `ctx.reflect` with `ctx[Context.services]` and `ctx.registry` with `ctx[Context.components]`; carry the same replacement through aliases such as `this.ctx.reflect` and `root.registry`.
2. Replace `ctx.accessor(...)` with `ctx[Context.services].accessor(...)` and `ctx.mixin(...)` with `ctx[Context.services].mixin(...)`. `ctx.get`, `ctx.set`, and `ctx.provide` keep their signatures.
3. Keep `ctx.events` as-is; the event bus is not symbol-keyed.
4. Run your plugin's type check and confirm that it registers its services and plugins through the symbol hosts at runtime.
