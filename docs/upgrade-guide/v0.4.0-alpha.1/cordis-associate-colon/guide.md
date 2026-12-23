---
kind: upgrade-guide
description: "Cordis associated service keys now use `:` instead of `.` (`remote:<namespace>`, `connection:authentication`, `uiSession:sessionStatus`); property access stays dotted, and silent `.` compatibility will be removed in a later breaking release."
---

# Cordis associated service keys use `:` instead of `.`

English | [中文](guide.zh.md)

## Change

Cordis now resolves associated child services with `:` instead of `.`, matching the associated-service separator change in [cordiverse/cordis#383](https://github.com/cordiverse/cordis/pull/383). Built-in associated service keys change across three groups, while JavaScript property access on `ctx` keeps `.`:

| Old service key | New service key | Unchanged property access |
|---|---|---|
| `remote.<namespace>` | `remote:<namespace>` | `ctx.remote.<namespace>` |
| `connection.authentication` | `connection:authentication` | `ctx.connection.authentication` |
| `uiSession.sessionStatus` (and `uiSession.<name>`) | `uiSession:sessionStatus` (and `uiSession:<name>`) | `ctx.uiSession.sessionStatus` |

Affected: downstream plugins, extensions, tests, and `cordis.yml` / patch entries that name an associated service key in `inject`, `ctx.inject()`, `ctx.get()`, `ctx.set()`, `ctx.provide()`, `ctx.isolate()`, `ctx.intercept()`, or Loader `isolate` / `intercept` config keys, as well as plugins that define their own associated services with `Service.tracker.associate`.

In this release, vendored `@deepseek-ai/cordis` and `@deepseek-ai/cordis-plugin-loader` silently normalize `.` to `:` on those service-key surfaces (patch P19), so existing downstream plugins using `.` continue to run without runtime warnings. That compatibility layer is temporary and will be removed in a later breaking release; migrate to `:` now.

`pnpm run verify-cordis-service-keys` requires every Cordis service key in DSH first-party source and in the Cordis YAML it ships to be one or more JavaScript identifiers joined by `:`; no other character is permitted. The runtime does not enforce that syntax: it only normalizes `.` to `:`, so a service key such as `foo-bar` or `foo/bar` keeps working and need not be renamed.

## Migration

1. Replace `.` with `:` in associated service keys across plugin `inject` declarations, `ctx.inject()`, `ctx.get()`, `ctx.set()`, `ctx.provide()`, `ctx.isolate()`, and `ctx.intercept()`, while leaving `ctx.<parent>.<child>` property reads untouched:
   ```diff
   - export const inject = ['remote', 'remote.goals']
   + export const inject = ['remote', 'remote:goals']
   ```
2. Update `connection.authentication` to `connection:authentication` in Host authentication plugins and custom providers, and update `uiSession.sessionStatus` (or any custom `uiSession.<name>`) to `uiSession:sessionStatus` in Client plugins and tests.
3. In `cordis.yml` and bundle patch files, rename any associated service keys under `isolate` or `intercept` from `.` to `:`.
4. If your plugin registers its own associated child service on a tracked parent using `Service.tracker.associate`, register and inject the child under `<associate>:<prop>` instead of `<associate>.<prop>`.
5. Confirm by searching your plugin source and config files for `'remote.`, `"remote.`, `connection.authentication`, and `uiSession.sessionStatus` outside `ctx.` property reads, then load and exercise the plugin against the updated runtime.
