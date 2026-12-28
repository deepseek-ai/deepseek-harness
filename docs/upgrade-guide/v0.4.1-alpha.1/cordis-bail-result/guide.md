---
kind: upgrade-guide
description: "Cordis bail and serial dispatch now stop on a false listener result, and the isBailed export is removed."
---

# Cordis bail dispatch stops on false

English | [中文](guide.zh.md)

## Change

`ctx.bail()` and `ctx.serial()` stop at the first listener result that is neither `null` nor `undefined`. A listener that returns `false` now bails: later listeners do not run and the dispatch returns `false`. Previously `false` meant "continue" and only other non-nullish results bailed. The exported `isBailed()` helper is removed. Plugins that listen to bail or serial events, or that imported `isBailed`, are affected.

## Migration

1. In listeners for a bail or serial event, return `null` or `undefined` instead of `false` when the next listener must still run. A listener that intentionally stops the dispatch can keep returning `false`.
2. Replace imports of `isBailed` from `@deepseek-ai/cordis` with `isNullable` from `@deepseek-ai/cosmokit`, negating it where the old condition was used.
3. Type-check the plugin and dispatch each affected event. Confirm that a listener returning `null` or `undefined` reaches the next listener, while `false` stops the chain and becomes the returned value.
