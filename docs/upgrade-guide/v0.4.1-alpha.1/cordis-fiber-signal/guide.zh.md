---
kind: upgrade-guide
description: "Cordis fiber 的 signal 在 fiber 开始卸载时同步中止，且中止监听器不得改变 fiber 的状态。"
---

# Cordis fiber signal 的中止时机

[English](guide.md) | 中文

## 变更

使用 `@deepseek-ai/cordis` 的插件会观察到 `fiber.signal` 的变化。现在 fiber 进入 `UNLOADING` 时，signal 会在 `internal/status` 通知之前同步中止，而不是在状态转换后晚一个微任务才中止。开始重启或释放后立即读取 `fiber.signal.aborted` 会得到 `true`，与 `fiber.isLive` 一致。中止监听器现在在状态转换过程中运行，不得改变 fiber 的状态，例如不得调用 `fiber.restart()` 或 `fiber.dispose()`。

## 迁移

1. 让中止监听器只做不改变 fiber 状态的清理；把其中的 `fiber.restart()` 或 `fiber.dispose()` 调用移到负责该 fiber 生命周期的代码路径。
2. 删除在开始重启或释放后、读取 `fiber.signal.aborted` 之前等待一个微任务或 `abort` 事件的变通写法。
3. 重启并释放插件，确认调用开始后 `fiber.signal.aborted` 立即为 `true`，而下一次执行会获得一个未中止的新 signal。
