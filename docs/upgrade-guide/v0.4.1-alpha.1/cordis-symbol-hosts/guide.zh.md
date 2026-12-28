---
kind: upgrade-guide
description: "Cordis 将反射服务与插件注册表移到 Context 的 symbol 键；ctx.reflect、ctx.registry、ctx.accessor 与 ctx.mixin 作为 deprecated 兼容别名保留。"
---

# Cordis 的服务与组件 host 改用 symbol 键

[English](guide.md) | 中文

## 变更

`@deepseek-ai/cordis` 将反射服务（`ReflectService`，现名 `ServiceRegistry`）移到 `ctx[Context.services]`，将插件注册表（`RegistryService`，现名 `ComponentRegistry`）移到 `ctx[Context.components]`。`Context` 只混入 `get`、`set`、`provide`。旧的 `ctx.reflect`、`ctx.registry`、`ctx.accessor(...)` 与 `ctx.mixin(...)` 作为 deprecated 别名保留，转发到对应的 symbol host，并将在后续破坏性版本中移除。`ctx.events` 保持不变。

## 迁移

1. 将 `ctx.reflect` 替换为 `ctx[Context.services]`，将 `ctx.registry` 替换为 `ctx[Context.components]`；`this.ctx.reflect`、`root.registry` 等别名写法同样替换。
2. 将 `ctx.accessor(...)` 替换为 `ctx[Context.services].accessor(...)`，将 `ctx.mixin(...)` 替换为 `ctx[Context.services].mixin(...)`。`ctx.get`、`ctx.set` 和 `ctx.provide` 的签名不变。
3. `ctx.events` 保持原样；事件总线不使用 symbol 键。
4. 运行插件的类型检查，并在运行时确认它通过 symbol host 注册服务与插件。
5. 不要新增对 deprecated 别名的使用；它们将在后续破坏性版本中移除。
