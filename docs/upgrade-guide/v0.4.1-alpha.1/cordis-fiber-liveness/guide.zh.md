---
kind: upgrade-guide
description: "Cordis 弃用了可空的 fiber.uid 和 assertActive()，仅允许处于存活状态的 fiber 新增注册，并将 runtime.fibers 改为 Set。"
---

# Cordis fiber 的标识与存活状态

[English](guide.md) | 中文

## 变更

使用 `@deepseek-ai/cordis` 的插件应停止用 `fiber.uid` 同时标识实例和判断资源是否释放。只读的 `fiber.id` 在释放后仍为数字。已弃用的 `fiber.uid` getter 作为兼容保留：开始释放后返回 `null`，否则返回 `fiber.id`。`fiber.assertLive()` 取代 `fiber.assertActive()`，检查生命周期状态，而非资源是否释放；已弃用的 `fiber.assertActive()` 作为 `fiber.assertLive()` 的别名保留。在 `LOADING` 和 `ACTIVE` 以外的状态注册 effect、监听器或子插件，即使 fiber 尚未释放，也会抛出 `FiberError('NOT_LIVE')`；对已永久释放的 fiber 调用 `restart()` 或 `update()` 则抛出 `FiberError('DISPOSED')`。`runtime.fibers` 从 `DisposableList<Fiber>` 改为 `Set<Fiber>`。

## 迁移

1. 用 `fiber.id` 标识实例，用 `fiber.isDisposed` 替换 `fiber.uid === null` 判断。若需等待清理完成，请使用 `await fiber.dispose()`。
2. 注册工作前检查 `fiber.isLive`，或调用 `fiber.assertLive()` 让检查失败时抛出异常。不要用 `!fiber.isDisposed` 代替：等待依赖的 fiber 尚未存活，而正在加载的 fiber 即使已开始释放，也可能仍然存活。判断服务是否可用时检查 `fiber.isReady`（仅在 `ACTIVE` 时为真）。
3. 将 `runtime.fibers.length` 改为 `runtime.fibers.size`，用迭代替代按下标访问。已有的 `for...of` 循环无需更改。
4. 若在调用 `ctx.schedule.submit()` 前检查 `fiber.uid !== null`，请改用 `!fiber.isDisposed`，而非 `fiber.isLive`。提交不会注册 effect，调用方因重启而卸载期间仍可提交。
5. 若为 `@deepseek-ai/dsh-action-cards` 构造 `PluginFiber`，请为该 fiber 及其所有祖先提供 `isLive`，而非 `uid` 和 `state`。
6. 对插件运行类型检查，再重启并释放插件。确认同一 fiber 的 ID 保持不变，且在 `UNLOADING` 期间到达的回调不会注册新工作。
