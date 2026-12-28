---
kind: upgrade-guide
description: "Cordis 将 Plugin 类型与命名空间更名为 Component，IM core 重新导出 Cordis 的 Component 类型。"
---

# Cordis Component 类型

[English](guide.md) | 中文

## 变更

`@deepseek-ai/cordis` 将原先导出的 `Plugin` 更名为 `Component`。命名空间成员名称不变：`Component.Function`、`Component.Constructor`、`Component.Object`、`Component.Base`、`Component.Transform` 和 `Component.Runtime` 分别取代对应的 `Plugin.*` 类型。`Plugin` 不再导出。运行时 API、`ctx.use()` 和已弃用的 `ctx.plugin()` 别名不变，`ctx.registry` 键与 `RegistryService` 也不变。

受影响的是导入 Cordis 入口类型，或用 `Plugin` / `Plugin.*` 标注插件值的 TypeScript 使用方。

`@deepseek-ai/cordis-plugin-im-core` 现在重新导出 Cordis 的 `Component` 类型，不再重新导出 `@deepseek-ai/satori-element` 的 JSX `Component` 类型。原先从 IM core 包导入 JSX `Component<Props>` 的代码需改为从 `@deepseek-ai/satori-element` 导入。

## 迁移

1. 将从 `@deepseek-ai/cordis` 导入的类型替换为：`import type { Plugin } from '@deepseek-ai/cordis'` 改为 `import type { Component } from '@deepseek-ai/cordis'`。
2. 将 `Plugin.Object<Config>` 和 `Plugin.Runtime` 等限定类型改为 `Component.Object<Config>` 和 `Component.Runtime`。
3. 若从 `@deepseek-ai/cordis-plugin-im-core` 导入 JSX `Component` 类型，请改为从 `@deepseek-ai/satori-element` 导入。
4. 运行类型检查。无需修改运行时或配置。
