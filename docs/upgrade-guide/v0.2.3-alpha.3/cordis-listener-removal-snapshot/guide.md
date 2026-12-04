---
kind: upgrade-guide
description: "A listener unregistered before its turn in an active dispatch no longer runs; every dispatch mode skips it and a `waterfall` chain continues at the next listener."
---

# A removed listener no longer runs in an active dispatch

English | [中文](guide.zh.md)

## Change

Previously each dispatch took a snapshot of the listeners and called every one of them even when it had been unregistered during the same dispatch; removal only affected later dispatches. The `ctx.on()` disposer now marks the listener removed, and `ctx.emit()`, `ctx.parallel()`, `ctx.serial()`, `ctx.bail()`, `ctx.waterfall()`, and `ctx.events.dispatch()` skip a listener removed before its turn. A `waterfall` chain continues at the next listener, and a `ctx.events.dispatch('waterfall', …)` callback whose listener was removed calls its `next` argument instead. An `internal/update` listener removed during an active update delegates to `next` instead of running.

Affected: plugins that unregister a listener, or dispose the fiber owning it, from another listener during the same dispatch, and code that resolves `ctx.events.dispatch()` before a subsequent removal. Listeners added during a dispatch still wait for the next one.

## Migration

1. If work must happen in the dispatch that removes a listener, do it before calling the disposer.
2. In a `waterfall` chain, do not rely on a removed listener running to produce intermediate values; the chain skips to the next registered listener, so move that step to a listener that stays registered.
3. Confirm by registering two listeners on one event and disposing the second from the first: one dispatch now calls only the first, where it previously called both.
