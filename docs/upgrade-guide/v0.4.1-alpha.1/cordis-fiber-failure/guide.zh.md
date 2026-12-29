---
kind: upgrade-guide
description: "Cordis fiber 现在以被抛出的原值拒绝等待调用，并且已释放的 fiber 不再重抛旧错误。"
---

# Cordis fiber 保留被抛出的错误值

[English](guide.md) | 中文

## 变更

插件抛出非 `Error` 值而导致 fiber 失败时，`fiber.await()` 现在拒绝为被抛出的原值，而不是包裹它的 `Error`。`undefined`、`null`、`0`、`''` 和 symbol 都是合法的失败值，并使 fiber 进入 `FAILED`。新增导出的 `formatError(reason, getStack)` 只在记录日志时把这类值转换为 `Error`。释放 fiber 会清除保存的失败，因此在失败加载仍在卸载时被释放的 fiber，等待其结果不再重抛旧错误。捕获 `fiber.await()` 拒绝或在日志中记录被拒绝插件值的插件会受影响。

## 迁移

1. 不要假定 `fiber.await()` 的拒绝值一定是 `Error`。读取 `message` 或 `stack` 前先检查 `error instanceof Error`，否则按被抛出值本身处理。
2. 需要带栈的日志错误时，从 `@deepseek-ai/cordis` 导入 `formatError` 与 `buildOuterStack`，调用 `formatError(error, buildOuterStack())`，或直接记录该值。
3. 对插件运行类型检查。让测试插件抛出一个字符串并等待其 fiber，确认拒绝值就是该字符串而日志仍记录一个 `Error`。释放一个失败的 fiber，确认等待清理会正常完成。
