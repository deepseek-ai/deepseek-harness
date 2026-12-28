---
kind: upgrade-guide
description: "Cordis 将反射服务与插件注册表移到 Context 的 symbol 键，并从上下文接口移除 ctx.accessor/ctx.mixin。"
---

# Cordis 的服务与组件 host 改用 symbol 键

[English](guide.md) | 中文

## 变更

`@deepseek-ai/cordis` 不再暴露 `ctx.reflect` 与 `ctx.registry`。反射服务（`ReflectService`，现名 `ServiceRegistry`）改为 `ctx[Context.services]`，插件注册表（`RegistryService`，现名 `ComponentRegistry`）改为 `ctx[Context.components]`。`Context` 只把 `get`、`set`、`provide` 混入 `ctx`；`accessor` 与 `mixin` 需通过 `ctx[Context.services]` 调用。`ctx.events` 保持不变。读取旧属性或调用已移除上下文方法的插件需要迁移。

## 迁移

1. 将 `ctx.reflect` 替换为 `ctx[Context.services]`，将 `ctx.registry` 替换为 `ctx[Context.components]`；`this.ctx.reflect`、`root.registry` 等别名写法同样替换。
2. 将 `ctx.accessor(...)` 替换为 `ctx[Context.services].accessor(...)`，将 `ctx.mixin(...)` 替换为 `ctx[Context.services].mixin(...)`。`ctx.get`、`ctx.set` 和 `ctx.provide` 的签名不变。
3. `ctx.events` 保持原样；事件总线不使用 symbol 键。
4. 运行插件的类型检查，并在运行时确认它通过 symbol host 注册服务与插件。
