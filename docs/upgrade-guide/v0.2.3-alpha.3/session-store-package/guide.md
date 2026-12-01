---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-session` is no longer a plugin: compositions mount `@deepseek-ai/dsh-session-store`, which also exports the `Session` and `SessionStore` classes and the other names that moved with them."
---

# Mount `@deepseek-ai/dsh-session-store` to provide `ctx.sessions`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-session` was both the plugin that provides `ctx.sessions` and the library that other packages import. It is now two packages:

- `@deepseek-ai/dsh-session` is a library with two entries, the root and `/types`. It keeps every export that the table below does not move, and it declares `Session` and `SessionStore` as interfaces. It has no default export and no `apply` function.
- `@deepseek-ai/dsh-session-store` is the plugin that provides `ctx.sessions`. It default-exports the `SessionStore` service class and exports the `Session` class and the other names that the table below moves to it.

A composition row that names `@deepseek-ai/dsh-session` does not start: the Loader logs `invalid plugin, expect function or object with an "apply" method, received object`, and plugins that inject `sessions` do not start. The shipped bundles name the new package in the row with id `session`, so a profile needs a change only when its own `cordis.yml`, patch, or overlay names the old package.

The type checker rejects imports of the moved names and value uses of `Session` and `SessionStore` from `@deepseek-ai/dsh-session`. At load, a value import of a moved name fails with `does not provide an export named`, and an import from the removed `/surface`, `/fork`, or `/locale/*.json` entries fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.

Persisted Session data does not change.

## Migration

1. In each `cordis.yml`, patch, or overlay that names `@deepseek-ai/dsh-session`, name the new package in that row and keep the row's id:

   ```yaml
   - id: session
     name: '@deepseek-ai/dsh-session-store'
   ```

2. Move the imports in this table. Every other import from `@deepseek-ai/dsh-session` and `@deepseek-ai/dsh-session/types` stays.

   | Old import | New import |
   |---|---|
   | From `@deepseek-ai/dsh-session`: the default import; `Session` or `SessionStore` used as a value; `SessionPreparation`, `SessionPreparationOptions`, `appendPluginRecord`, `pluginRecordOf`, `foldSurface`, `canonicalHeader`, `headerEquals`, `foldRequestHeader`, `validateSessionLog` | `@deepseek-ai/dsh-session-store` |
   | `foldSurface` from `@deepseek-ai/dsh-session/surface` | `@deepseek-ai/dsh-session-store` |
   | `SurfaceManager` from `@deepseek-ai/dsh-session/surface` | No export; read `session.surface`, typed `SessionSurface` |
   | Other names from `@deepseek-ai/dsh-session/surface` | `@deepseek-ai/dsh-session/types` or `@deepseek-ai/dsh-session` |
   | `buildForkSeed` from `@deepseek-ai/dsh-session/fork` | `@deepseek-ai/dsh-session` |
   | `@deepseek-ai/dsh-session/locale/*.json` | `@deepseek-ai/dsh-session-store/locale/*.json` |

3. Import the classes from `@deepseek-ai/dsh-session-store` where code uses them as values: `Session.create`, `Session.fromRestore`, `instanceof`, and `ctx.plugin(SessionStore)`. Keep type annotations on the interfaces from `@deepseek-ai/dsh-session`, which `ctx.sessions` and its methods return. `Session.create` and `Session.fromRestore` return the class, which has private members, so a value typed by the interface is not assignable to a parameter typed by the class. A file that needs both names imports one under another local name.
4. Declare `@deepseek-ai/dsh-session-store` in each `package.json` whose code imports it or whose composition names it, in the section that declares `@deepseek-ai/dsh-session`.
5. Run the type checker and start the composition: neither reports a missing export or an `invalid plugin` error, and plugins that inject `sessions` start.
