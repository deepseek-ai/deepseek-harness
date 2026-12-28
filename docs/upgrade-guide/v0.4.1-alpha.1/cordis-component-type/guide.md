---
kind: upgrade-guide
description: "Cordis renames the Plugin type and namespace to Component and no longer exports Plugin."
---

# Cordis Component type

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/cordis` exports `Component` where it previously exported `Plugin`. The namespace members keep their names: `Component.Function`, `Component.Constructor`, `Component.Object`, `Component.Base`, `Component.Transform`, and `Component.Runtime` replace the `Plugin.*` types. `Plugin` is no longer exported. Runtime APIs, `ctx.use()`, and the deprecated `ctx.plugin()` alias are unchanged, as are the `ctx.registry` key and `RegistryService`.

This affects TypeScript consumers that import the Cordis entrypoint type or annotate plugin values with `Plugin` or `Plugin.*`.

## Migration

1. Replace type imports from `@deepseek-ai/cordis`: `import type { Plugin } from '@deepseek-ai/cordis'` becomes `import type { Component } from '@deepseek-ai/cordis'`.
2. Replace qualified types such as `Plugin.Object<Config>` and `Plugin.Runtime` with `Component.Object<Config>` and `Component.Runtime`.
3. Run your type check. No runtime or configuration change is required.
