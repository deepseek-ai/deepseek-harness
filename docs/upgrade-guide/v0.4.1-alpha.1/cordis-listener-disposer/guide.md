---
kind: upgrade-guide
description: "Cordis listener registration now returns Disposable<void> instead of a boolean-returning disposer."
---

# Cordis listener disposer type

English | [中文](guide.zh.md)

## Change

`ctx.on()` and `ctx.once()` from `@deepseek-ai/cordis` are typed as returning `Disposable<void>` instead of `() => boolean`, and `Events['internal/listener']` may return `void | Disposable<void>`. Calling the disposer still removes the listener; only the TypeScript return types changed. Plugins that stored a registration result as `() => boolean` or read the boolean returned by the disposer no longer type-check.

## Migration

1. Change stored results of `ctx.on()` or `ctx.once()` from `() => boolean` to `Disposable<void>` imported from `@deepseek-ai/cordis`.
2. Remove code that reads the boolean returned by the disposer; call it only to remove the listener.
3. Run the plugin's type check and confirm that calling the disposer removes the listener.
