---
kind: upgrade-guide
description: "Cordis 将 CordisError 重命名为 FiberError，并以 NOT_LIVE 和 DISPOSED 取代 INACTIVE_EFFECT。"
---

# Cordis 生命周期错误改用 FiberError

[English](guide.md) | 中文

## 变更

导出的 `CordisError` 类现在名为 `FiberError`。它保留稳定的 `code` 与可选的消息覆盖，新增跨 Cordis 副本判断错误类型的 `FiberError.is(error)`，并用 `FiberError.messages` 提供默认消息。`INACTIVE_EFFECT` 错误码拆为两种：要求 fiber 存活的操作用 `NOT_LIVE`（注册 effect、监听器或任务，以及调用 `assertLive()`）；要求 fiber 尚未永久释放的操作用 `DISPOSED`（`restart()`、`update()` 和 `ctx.schedule.submit()`）。`PENDING` 是 `await fiber` 对等待依赖的 fiber 的拒绝，见 [Cordis 可等待的 fiber](../cordis-fiber-settle/guide.zh.md)。

## 迁移

1. 将 `CordisError` 的导入和判断替换为 `FiberError`。若错误可能跨独立的 Cordis 副本传递，请用 `FiberError.is(error)` 代替 `instanceof`。
2. 替换对 `INACTIVE_EFFECT` 的处理。回调与卸载或等待依赖的启动发生竞态时捕获 `NOT_LIVE`；`restart()`、`update()` 或 `ctx.schedule.submit()` 遇到已永久释放的 fiber 时捕获 `DISPOSED`。原本忽略任意生命周期错误的代码应同时匹配这两个错误码。
3. 对插件运行类型检查并验证其释放路径。fiber 不在存活状态时，注册新 effect 会抛出 `NOT_LIVE`；`fiber.isDisposed` 为真时，`restart()` 会抛出 `DISPOSED`。确认默认消息现在是 `fiber is not live` 和 `fiber has been disposed`。
