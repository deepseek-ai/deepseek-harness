---
kind: upgrade-guide
description: "`ctx.emit()` now runs every listener, throws their synchronous errors as one `AggregateError`, and logs a rejected listener promise instead of letting it escape."
---

# `ctx.emit()` isolates listener errors

English | [中文](guide.zh.md)

## Change

Previously, `ctx.emit()` applied each listener in order and let a synchronous throw escape immediately, so listeners after the failing one never ran; a promise returned by a listener was ignored, so its rejection surfaced as an `unhandledRejection`. `ctx.emit()` now runs every listener, then throws one `AggregateError` when any of them threw synchronously. The message is `one or more listeners of event "<name>" failed`, and `.errors` holds the thrown values in listener order. A listener that returns a promise has its rejection logged at error level through that listener's logger, and the dispatch does not throw for it.

Affected: plugin code that calls `ctx.emit()` and catches the listener's own error, code that awaits `ctx.plugin()` or a fiber and expects a publication failure as that listener's error, and process-level `unhandledRejection` handlers that expected a listener rejection to reach them. `ctx.parallel()` keeps its existing `AggregateError` behavior; it only shares that construction with `emit()`.

## Migration

1. Where you caught a listener's error type, catch `AggregateError` and read `error.errors` instead:
   ```ts
   import type { Context } from '@deepseek-ai/cordis'

   declare const ctx: Context

   try {
     ctx.emit(Symbol.for('my/event'), {})
   } catch (error) {
     for (const cause of error instanceof AggregateError ? error.errors : [error]) {
       console.error(cause)
     }
   }
   ```
2. Remove any reliance on a failing listener preventing the remaining listeners from running. There is no drop-in abort-on-first-failure: run the ordered steps yourself and stop at the first failure, or combine them into one listener. `ctx.serial()` stops at the first rejection, but it also awaits every prior listener and stops on the first bail value, so it is not a drop-in for `emit()`.
3. If process-level `unhandledRejection` handling was the only report for asynchronous listener failures, report them inside the listener instead: wrap its body in `try`/`catch`, or `.catch()` the promise it awaits. `ctx.emit()` now logs them through the listener's logger at error level.
4. Confirm with two listeners on one event, one of which throws: `ctx.emit()` runs both and throws an `AggregateError` whose `errors` has one entry.
