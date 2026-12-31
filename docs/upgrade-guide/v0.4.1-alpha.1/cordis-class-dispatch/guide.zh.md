---
kind: upgrade-guide
description: "Cordis 只构造 class 组件，函数插件改为按 effect 调用，并移除了 isConstructor 导出。"
---

# Cordis 的 class 组件与函数 effect

[English](guide.md) | 中文

## 变更

`Fiber` 现在只构造 class 组件，并且只记录它们的实例。普通函数（包括 `{ apply: function ... }` 回调）以 `(ctx, config)` 直接调用，不再经过 `new`；返回的清理函数会作为 effect 收集，而既不是空值也不是有效 effect 的返回值会让 fiber 以 `TypeError('Invalid effect')` 失败。此前，可构造的函数回调会经过 `new`，其返回值会被忽略。`isConstructor` 导出已从 `@deepseek-ai/cordis` 移除。曾导入 `isConstructor`，或依赖函数插件通过 `new` 执行、返回值被忽略的插件会受影响。等待 class 插件仍解析为其实例；等待函数插件仍解析为 `undefined`。

## 迁移

1. 在判断组件是否应通过 `Reflect.construct(callback, [ctx, config])` 调用时，将来自 `@deepseek-ai/cordis` 的 `isConstructor` 导入替换为 `Object.getOwnPropertyDescriptor(callback, 'prototype')?.writable === false`。
2. 检查可构造的函数插件及其 `{ apply }` 形式。将依赖 `this` 或 `new.target` 的初始化逻辑改为显式参数或局部状态，或者将该组件改为 class。函数插件只应返回 `undefined`、`null` 或有效 effect；返回的清理函数现在会在 fiber 卸载时运行。
3. 对插件运行类型检查并加载每个受影响的组件。确认 class 组件仍解析为其实例，函数插件不会看到构造调用，且其返回的清理函数会在释放时运行。
