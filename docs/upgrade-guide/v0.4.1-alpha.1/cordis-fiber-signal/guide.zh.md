---
kind: upgrade-guide
description: "在 Cordis fiber 存活时取得的 signal 会在 fiber 开始卸载时同步中止，且中止监听器不得改变 fiber 的状态。"
---

# Cordis fiber signal 的中止时机

[English](guide.md) | 中文

## 变更

使用 `@deepseek-ai/cordis` 的插件会观察到 `fiber.signal` 的变化。在 fiber 存活时取得的 signal，现在会在 fiber 进入 `UNLOADING` 时、`internal/status` 通知之前同步中止，而不是在状态转换后晚一个微任务才中止。状态转换后重新读取 `fiber.signal` 本来就会得到已中止的 signal，因此变化的只是事先保存的 signal 引用。仍处于 `LOADING` 的 fiber 在开始重启或释放时保持 `LOADING`，它的 signal 要等加载结束、fiber 进入 `UNLOADING` 时才中止。中止监听器现在在状态转换过程中运行，不得改变 fiber 的状态，例如不得调用 `fiber.restart()` 或 `fiber.dispose()`。

## 迁移

1. 让中止监听器只做不改变 fiber 状态的清理；把其中的 `fiber.restart()` 或 `fiber.dispose()` 调用移到负责该 fiber 生命周期的代码路径。
2. 删除在存活的 fiber 开始卸载后、读取已保存的 `signal.aborted` 之前等待一个微任务或 `abort` 事件的变通写法。
3. 对处于活跃状态的插件先保存 `const signal = fiber.signal`，再重启或释放它，确认调用开始后 `signal.aborted` 立即为 `true`，而下一次执行会获得一个未中止的新 signal。加载期间的重启或释放仍要等加载结束后才中止 signal。
