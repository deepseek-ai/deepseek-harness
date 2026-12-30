---
kind: upgrade-guide
description: "Cordis 的 fiber 变为 thenable：await ctx.use() 解析为插件实例，并对等待依赖或已释放的 fiber 拒绝；新增 fiber.settle() 和 fiber.snapshot，弃用 fiber.await()。"
---

# Cordis 可等待的 fiber、`fiber.settle()` 与 `fiber.snapshot`

[English](guide.md) | 中文

## 变更

- `ctx.use()`、`ctx.inject()` 和 `ctx.plugin()` 直接返回 `Fiber` 本身，不再返回包装对象。所有 `Fiber<T>` 都是 thenable，包括 `ctx.fiber`，因此返回 fiber 的 `async` 函数、`Promise.resolve(fiber)` 和 `Promise.all([fiber])` 都会等待它。
- `await fiber` 会等待 fiber 进入稳定状态。class 插件处于 `ACTIVE` 时解析为其实例，其他插件解析为 `undefined`，不再解析为 fiber 本身。`FAILED` 时以原始错误拒绝；缺少所需服务时以 `FiberError('PENDING')` 拒绝（`error.inject` 列出缺少的服务）；已释放时以 `FiberError('DISPOSED')` 拒绝。此前等待依赖或已释放的 fiber 会正常解析。
- `fiber.settle()` 以同样方式等待，并解析为稳定状态的快照，不会拒绝：`PENDING` 带 `inject`，`ACTIVE` 带 `value`，`FAILED` 带 `reason`。`fiber.snapshot` 同步读取当前状态。
- `fiber.await()` 已弃用，解析为 `undefined`，只在 `FAILED` 时拒绝。

## 迁移

`fiber.await()` 混淆了两个问题：它对等待依赖的 fiber 也正常解析，调用方便当作插件已经运行而继续执行。例如 adapter 还在等服务，bot 却显示为运行中；会话的 MCP 客户端还在等 `tools`，会话却已创建。请在每个调用点判断，你需要的是插件已经激活，还是只需要它的结果：

1. 后续代码需要插件正在运行时，使用 `await fiber`：例如要使用该插件提供的服务或实例、要报告成功，或要发布依赖它的内容。若子插件缺少的服务你的插件同样离不开，把它加入你自己的 `inject`，这样子插件不会停在 pending，`await fiber` 的含义就是「已激活或已失败」。
2. 只需要结果、不要求激活时，使用 `await fiber.settle()`：例如报告状态或诊断信息；读取可能失败的 fiber 的错误（先写 `const settled = await fiber.settle()`，在 `'reason' in settled` 时读取 `settled.reason`）；或在 `dispose()`、从注册表移除之后等待清理完成。
3. 只有当 pending 本身是合法结果、而失败仍需向上传递时，才调用 `settle()`，并在 `settled.state` 为 `FAILED` 时抛出 `settled.reason`。例如 UI 等待一个可选的 Remote，或提示词等待可选的 `systemPrompt`。这类调用点应尽量少，并显式写出。
4. 将 `const fiber = await ctx.use(plugin)` 改为 `const fiber = ctx.use(plugin)`，再单独写 `await fiber`；解析得到的值只能当作插件实例使用。从 `async` 辅助函数返回 fiber 时放入对象中，或改为同步函数返回。
5. 按依赖顺序逐个等待 fiber，不要用 `Promise.all()`：提供方仍在加载时，消费方会以 `PENDING` 稳定下来。
6. 对插件运行类型检查；仍期望得到 fiber 的 `const fiber = await ctx.use(...)` 会编译失败。然后在缺少依赖的情况下加载插件，确认每个等待点要么声明了该依赖，要么处理了 `PENDING` 拒绝，要么使用了 `settle()`。
