---
kind: upgrade-guide
description: "Cordis renames the Plugin type and namespace to Component, and IM core re-exports the Cordis Component type."
---

# Cordis Component type

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/cordis` exports `Component` where it previously exported `Plugin`. The namespace members keep their names: `Component.Function`, `Component.Constructor`, `Component.Object`, `Component.Base`, `Component.Transform`, and `Component.Runtime` replace the `Plugin.*` types. `Plugin` is no longer exported. Runtime APIs, `ctx.use()`, and the deprecated `ctx.plugin()` alias are unchanged, as are the `ctx.registry` key and `RegistryService`.

This affects TypeScript consumers that import the Cordis entrypoint type or annotate plugin values with `Plugin` or `Plugin.*`.

`@deepseek-ai/cordis-plugin-im-core` now re-exports Cordis's `Component` type where it previously re-exported the JSX `Component` type from `@deepseek-ai/satori-element`. Code that imports a JSX `Component<Props>` from IM core must use `@deepseek-ai/satori-element` instead.

## Migration

1. Replace type imports from `@deepseek-ai/cordis`: `import type { Plugin } from '@deepseek-ai/cordis'` becomes `import type { Component } from '@deepseek-ai/cordis'`.
2. Replace qualified types such as `Plugin.Object<Config>` and `Plugin.Runtime` with `Component.Object<Config>` and `Component.Runtime`.
3. If you import the JSX `Component` type from `@deepseek-ai/cordis-plugin-im-core`, import it from `@deepseek-ai/satori-element` instead.
4. Run your type check. No runtime or configuration change is required.
