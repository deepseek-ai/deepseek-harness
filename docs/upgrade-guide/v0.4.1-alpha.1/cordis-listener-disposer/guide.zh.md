---
kind: upgrade-guide
description: "Cordis 监听器注册的返回类型改为 Disposable<void>，不再是返回布尔值的释放函数。"
---

# Cordis 监听器 disposer 类型

[English](guide.md) | 中文

## 变更

`@deepseek-ai/cordis` 的 `ctx.on()` 和 `ctx.once()` 返回类型从 `() => boolean` 改为 `Disposable<void>`，`Events['internal/listener']` 可返回 `void | Disposable<void>`。调用 disposer 仍会移除监听器；只有 TypeScript 返回类型发生变化。把注册结果存为 `() => boolean`，或读取 disposer 返回布尔值的插件将无法通过类型检查。

## 迁移

1. 把保存的 `ctx.on()` 或 `ctx.once()` 结果类型从 `() => boolean` 改为从 `@deepseek-ai/cordis` 导入的 `Disposable<void>`。
2. 删除读取 disposer 返回布尔值的代码；只调用 disposer 来移除监听器。
3. 运行插件的类型检查，并确认调用 disposer 会移除监听器。
