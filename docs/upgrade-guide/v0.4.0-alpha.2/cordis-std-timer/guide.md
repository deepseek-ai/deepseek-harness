---
kind: upgrade-guide
description: "The timer service key is now `std:timer`; plugins that inject `timer` no longer activate, and `ctx.timer` is replaced by `ctx.std.timer`."
---

# Timer service moves to `std:timer`

English | [中文](guide.zh.md)

## Change

Cordis moves its official services into the `std` namespace. This release migrates the vendored Timer service: the service key is now `std:timer`, `ctx.std.timer` (or `ctx.get('std:timer')`) reads it, and `ctx.timer` is gone. The timer helpers `ctx.timeout()`, `ctx.interval()`, `ctx.throttle()`, and `ctx.debounce()`, plus the deprecated `ctx.setTimeout()` / `ctx.setInterval()` aliases, remain on `ctx` but require the calling plugin to inject `std:timer`. `@deepseek-ai/cordis-plugin-timer` still provides the service, and importing `TimerService` is unchanged. HMR, dynamic-plugin sandboxes, and generated catalogs were updated; downstream plugins that inject `timer` or read `ctx.timer` must migrate.

## Migration

1. Replace `timer` with `std:timer` in every `inject` array, `ctx.inject()` list, `@Inject()` decorator, and `ctx.get()` / `ctx.provide()` / `ctx.isolate()` / `ctx.intercept()` call.
   ```diff
   - export const inject = ['timer']
   + export const inject = ['std:timer']
   ```
2. Replace direct service reads `ctx.timer` with `ctx.std.timer` (or `ctx.get('std:timer')`). The mixed-in helper methods keep their names; declare `inject: ['std:timer']` in the consuming plugin before calling them.
3. If a configuration or test fixture names the timer service directly, update the service key the same way; the Loader row `id` can stay `timer`.
4. Confirm that plugin source contains no `'timer'` service key, `ctx.timer` read, or `inject: ['timer']`, then load the plugin and verify its timeout and interval helpers work.
