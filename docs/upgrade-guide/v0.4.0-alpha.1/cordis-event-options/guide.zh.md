---
kind: upgrade-guide
description: "`ctx.on()` 与 `ctx.once()` 不再接受布尔值作为监听器 `prepend` 简写；请改为传入 `{ prepend: true }`。"
---

# Cordis 监听器选项改为 `EventOptions` 对象

[English](guide.md) | 中文

## 变更

vendored 的 `@deepseek-ai/cordis` 现已与 [cordiverse/cordis#460](https://github.com/cordiverse/cordis/pull/460) 对齐：`ctx.on()` 与 `ctx.once()` 的第三个参数是 `EventOptions` 对象，布尔值不再作为 `prepend` 的简写。运行时不再把布尔值转换为 `{ prepend: options }`，因此这类监听器按普通顺序注册；参数类型改为 `EventOptions` 后，TypeScript 会直接拒绝布尔值。

影响范围：在第三个参数传入 `true` 或 `false` 的下游插件、扩展、脚本与测试，以及依赖该写法前置监听器的代码。变更前 `false` 没有效果；`true` 表示请求 `prepend`，新运行时不再兑现该请求。

## 迁移

1. 把布尔值第三个参数改为 `EventOptions` 对象，删除 `false`：
   ```diff
   - ctx.on('session/event', listener, true)
   + ctx.on('session/event', listener, { prepend: true })
   - ctx.on('session/event', listener, false)
   + ctx.on('session/event', listener)
   ```
2. 在插件源码、脚本和测试中搜索带三个参数的 `ctx.on()` 与 `ctx.once()` 调用，把第三个参数改为 `{ prepend: true }` 或 `{ global: true }` 这样的对象。
3. 运行插件的类型检查与测试；TypeScript 会拒绝布尔值第三个参数，前置监听器仍排在普通监听器之前。
