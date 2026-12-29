---
kind: upgrade-guide
description: "Cordis fibers now reject with the exact thrown value, and disposed fibers no longer rethrow a previous failure."
---

# Cordis fiber failures keep the thrown value

English | [中文](guide.zh.md)

## Change

A fiber that fails because a plugin threw a non-`Error` value now reports that exact value from `fiber.await()` instead of an `Error` wrapping it. Values such as `undefined`, `null`, `0`, `''` and symbols are valid failures and place the fiber in `FAILED`. The fiber's own error log still wraps such a value in an `Error` with a stack. Disposing a fiber clears its stored failure, so the deprecated `fiber.await()` of a fiber disposed while its failed load was unloading resolves instead of rethrowing, and `await fiber` rejects with `FiberError('DISPOSED')` rather than the old failure. Plugins that catch rejections from `fiber.await()` or log rejected plugin values are affected.

## Migration

1. Do not assume the rejection from `fiber.await()` is an `Error`. Check `error instanceof Error` before reading `message` or `stack`; otherwise handle the thrown value itself.
2. Log a rejected value directly, or wrap a non-`Error` value in your own `Error` when the log needs a stack. Cordis exports no public helper for this conversion.
3. Type-check the plugin. Throw a string from a test plugin and await its fiber; confirm the rejection is that string while the error log still records an `Error`. Dispose a failed fiber and confirm the awaited cleanup resolves.
