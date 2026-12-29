---
kind: upgrade-guide
description: "Cordis 的 fiber 变为 thenable：await ctx.use() 解析为插件实例，并对等待依赖或已释放的 fiber 拒绝；新增 fiber.settle() 和 fiber.snapshot，弃用 fiber.await()。"
---

# Cordis 可等待的 fiber、`fiber.settle()` 与 `fiber.snapshot`

[English](guide.md) | 中文

## 变更

使用 `@deepseek-ai/cordis` 的插件会观察到以下变化：

- `ctx.use()`、`ctx.inject()` 和 `ctx.plugin()` 直接返回 `Fiber` 本身，不再返回包装对象。所有 `Fiber<T>` 都是 thenable，包括 `ctx.fiber` 和 `runtime.fibers` 的成员。
- `await fiber` 会等待 fiber 进入稳定状态。class 插件处于 `ACTIVE` 时解析为其实例，函数插件和对象插件解析为 `undefined`，不再解析为 fiber 本身。fiber 处于 `FAILED` 时以原始错误拒绝；缺少所需服务时以 `FiberError('PENDING')` 拒绝（`error.inject` 列出缺少的服务）；fiber 已释放时以 `FiberError('DISPOSED')` 拒绝。此前，等待依赖或已释放的 fiber 会正常解析。
- `fiber.settle()` 等待进行中的生命周期阶段结束，并解析为稳定状态的快照，不会拒绝。`fiber.snapshot` 返回当前状态及其数据：`PENDING` 带 `inject`，`ACTIVE` 带 `value`，`FAILED` 带 `reason`，`LOADING` 和 `UNLOADING` 带 `inertia`。
- `fiber.await()` 已弃用。它解析为 `undefined` 而不是 fiber，仍然只在 fiber 处于 `FAILED` 时拒绝。
- 返回 fiber 的 `async` 函数、`Promise.resolve(fiber)` 和 `Promise.all([fiber])` 现在都会等待该 fiber。

## 迁移

1. 将 `const fiber = await ctx.use(plugin)` 改为 `const fiber = ctx.use(plugin)`，再单独写 `await fiber`。解析得到的值只能当作插件实例使用。
2. 若 fiber 可能合理地等待服务，将 `await fiber` 或 `await fiber.await()` 改为 `await fiber.settle()`，并检查返回的快照。fiber 必须激活的地方保留 `await fiber`。
3. 将剩余的 `fiber.await()` 调用改为 `await fiber` 或 `fiber.settle()`。读取失败 fiber 的错误时，先写 `const settled = await fiber.settle()`，在 `'reason' in settled` 时读取 `settled.reason`，不要再捕获 `fiber.await()` 的异常。
4. 从 `async` 函数返回 fiber 时，将其放入对象中返回，或改为从同步函数返回，避免被 Promise 解析等待。
5. 对插件运行类型检查；仍期望得到 fiber 的 `const fiber = await ctx.use(...)` 会编译失败。然后在缺少依赖的情况下加载插件，确认等待其 fiber 的代码处理了 `PENDING` 拒绝或使用了 `settle()`。
