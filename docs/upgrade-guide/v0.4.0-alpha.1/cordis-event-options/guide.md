---
kind: upgrade-guide
description: "`ctx.on()` and `ctx.once()` no longer accept a boolean shorthand for listener `prepend`; pass `{ prepend: true }` instead."
---

# Cordis listener options take an `EventOptions` object

English | [中文](guide.zh.md)

## Change

Vendored `@deepseek-ai/cordis` now matches [cordiverse/cordis#460](https://github.com/cordiverse/cordis/pull/460): the third argument of `ctx.on()` and `ctx.once()` is an `EventOptions` object, and a boolean is no longer shorthand for `prepend`. The runtime no longer converts a boolean to `{ prepend: options }`, so such a listener registers in ordinary order; TypeScript reports the boolean because the parameter type is `EventOptions`.

Affected: downstream plugins, extensions, scripts, and tests that pass `true` or `false` as the third argument, and any code that relied on that form to prepend a listener. `false` had no effect before the change; `true` requested `prepend`, which the new runtime no longer honors.

## Migration

1. Replace a boolean third argument with an `EventOptions` object, and drop `false`:
   ```diff
   - ctx.on('session/event', listener, true)
   + ctx.on('session/event', listener, { prepend: true })
   - ctx.on('session/event', listener, false)
   + ctx.on('session/event', listener)
   ```
2. Search plugin source, scripts, and tests for `ctx.on()` and `ctx.once()` calls with three arguments and make the third argument an object such as `{ prepend: true }` or `{ global: true }`.
3. Run the plugin's typecheck and tests; TypeScript rejects a boolean third argument, and prepended listeners keep their order before ordinary listeners.
