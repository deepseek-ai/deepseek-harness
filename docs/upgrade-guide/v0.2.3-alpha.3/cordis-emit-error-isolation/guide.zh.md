---
kind: upgrade-guide
description: "`ctx.emit()` 现在会运行全部监听器，把它们的同步错误合并为一个 `AggregateError` 抛出，并把被拒绝的监听器 promise 记录到日志而不是任其逃逸。"
---

# `ctx.emit()` 隔离监听器错误

[English](guide.md) | 中文

## 变更

此前，`ctx.emit()` 按顺序调用监听器，某个监听器同步抛出后错误立即逃逸，排在后面的监听器不再执行；监听器返回的 promise 被忽略，其拒绝会以 `unhandledRejection` 的形式出现。现在 `ctx.emit()` 会运行全部监听器，若有监听器同步抛出，则在最后抛出一个 `AggregateError`，消息为 `one or more listeners of event "<name>" failed`，`.errors` 按监听器顺序保存抛出的值。监听器返回的 promise 被拒绝时，会以 error 级别记录到该监听器自己的 logger，分发本身不会因此抛出。

影响范围：调用 `ctx.emit()` 并捕获监听器自身错误类型的插件代码，await `ctx.plugin()` 或 fiber 并期望拿到该监听器错误的代码，以及依赖 `unhandledRejection` 收到监听器拒绝的进程级处理器。`ctx.parallel()` 保持既有的 `AggregateError` 行为，只是与 `ctx.emit()` 共用该构造。

## 迁移

1. 原先按监听器错误类型捕获的地方，改为捕获 `AggregateError` 并读取 `error.errors`：
   ```ts
   import type { Context } from '@deepseek-ai/cordis'

   declare const ctx: Context

   try {
     ctx.emit(Symbol.for('my/event'), {})
   } catch (error) {
     for (const cause of error instanceof AggregateError ? error.errors : [error]) {
       console.error(cause)
     }
   }
   ```
2. 如果依赖「某个监听器失败后其余监听器不再执行」，需要自行保证：自行按顺序执行并在第一个失败处停止，或把它们合并进一个监听器。`ctx.serial()` 会在第一个拒绝处停止，但它还会 await 之前的每个监听器并在第一个 bail 值处停止，因此不能直接替代 `emit()`。
3. 如果进程级 `unhandledRejection` 处理是异步监听器失败的唯一上报途径，改为在监听器内部上报：把监听器主体包进 `try`/`catch`，或对其中 await 的 promise 调用 `.catch()`。`ctx.emit()` 现在会以 error 级别把这类失败记录到该监听器的 logger。
4. 用一个事件上的两个监听器（其中一个抛出）确认：`ctx.emit()` 会运行两者，并抛出 `errors` 只有一项的 `AggregateError`。
