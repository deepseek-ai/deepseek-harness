---
kind: upgrade-guide
description: "Cordis classes are constructed while function plugins run as effects, and the isConstructor export is removed."
---

# Cordis class components and function effects

English | [中文](guide.zh.md)

## Change

`Fiber` now constructs only class components and records only their instance. Ordinary functions, including `{ apply: function ... }` callbacks, are called with `(ctx, config)` instead of with `new`; a returned cleanup function is collected as an effect, and a return value that is neither nullish nor a valid effect fails the fiber with `TypeError('Invalid effect')`. Previously, constructible function callbacks were constructed and their return values were ignored. The `isConstructor` export is removed from `@deepseek-ai/cordis`. Plugins that imported `isConstructor` or relied on `new` or on an ignored return value from a function plugin are affected. Awaiting a class plugin still resolves to its instance; awaiting a function plugin still resolves to `undefined`.

## Migration

1. Replace imports of `isConstructor` from `@deepseek-ai/cordis` with `Object.getOwnPropertyDescriptor(callback, 'prototype')?.writable === false` when deciding whether to call a component with `Reflect.construct(callback, [ctx, config])`.
2. Audit constructible function plugins and their `{ apply }` forms. Move any setup that relied on `this` or `new.target` into explicit parameters or local state, or convert the component to a class. Return only `undefined`, `null`, or a valid effect from a function plugin; a returned cleanup function now runs when the fiber unloads.
3. Type-check the plugin and load each affected component. Confirm that class components still resolve to their instance, function plugins do not observe construction, and their returned cleanup functions run on disposal.
