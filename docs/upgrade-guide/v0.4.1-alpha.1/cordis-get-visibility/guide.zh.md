---
kind: upgrade-guide
description: "`ctx.get(name)` 不再接受 `strict` 第二个参数，改为与属性访问一致的可见性：提供方加载或卸载期间，其自身 fiber、后代 fiber 和注入了该服务的调用方仍能读到服务。"
---

# `ctx.get(name)` 移除 `strict` 参数，改为与属性访问一致

[English](guide.md) | 中文

## 变更

内嵌的 `@deepseek-ai/cordis` 引入上游 [cordiverse/cordis#428](https://github.com/cordiverse/cordis/pull/428)。`ctx.get(name, strict?)` 变为 `ctx.get(name)`。查找行为现在与 `ctx.<name>` 属性访问一致：提供方 fiber 已就绪（`fiber.isReady`），或调用方 fiber 及其祖先提供了该服务，或调用代码已注入该服务时返回服务，否则返回 `undefined`。被移除的 `strict` 参数默认为 `true`，因此旧行为在任何提供方尚未就绪时都返回 `undefined`，包括从该提供方自身 fiber、其后代 fiber 以及已注入该服务的 fiber 发起的读取。此前 `ctx.get()` 在服务未提供时就返回 `undefined`，与 `strict` 无关：被移除的参数只控制是否返回尚未就绪的提供方的实现，因此传 `false` 并不是让查找变成可选读取的开关。

影响范围：向 `ctx.get` 传第二个参数的下游插件，以及在提供方加载或卸载期间（例如 `effect` 清理回调或异步 `apply` 中）由提供方 fiber 或注入方 fiber 发起 `ctx.get` 读取的插件。

## 迁移

1. 删除所有 `ctx.get` 调用的第二个参数：
   ```diff
   - const service = ctx.get('myService', false)
   + const service = ctx.get('myService')
   ```
2. 如果此前用读取结果 `undefined` 判断提供方是否就绪或应用是否正在关停，改为根据生命周期状态判断：用提供方 fiber 的 `isReady` 判断服务是否可用；开始新工作之前，检查本次执行取得的 `ctx.fiber.signal` 或 `ctx.fiber.isLive`。不要比较 `fiber.state`。在提供方被销毁前，`ctx.get` 现在会向提供方自身、其后代 fiber 与注入方返回该服务。
3. 如果插件必须依赖该服务，在 `inject` 中声明它并以属性（`ctx.myService`）读取，而不是调用 `ctx.get`；只对实际装配中可能缺失的服务保留 `ctx.get`。提供方加载或卸载期间，从提供方自身、其后代 fiber 与注入方以外的 fiber 读取仍然得到 `undefined`。
4. 用 `rg "ctx\.get\([^)]*,"` 检索插件源码确认已无剩余二参调用，再在更新后的运行时中加载并验证插件。
