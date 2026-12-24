---
kind: upgrade-guide
description: "@deepseek-ai/dsh-ptc-runtime-node 移除 executionMode、scriptPersistence、replScoped 与 ./configuration；CuaAccess 移除 ptcConfiguration().writable 与动态持久化写入。"
---

# Node PTC 运行时执行模式收敛

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-ptc-runtime-node` 现在始终使用严格模式的 `scoped-repl` 求值器执行程序（`retainsState: true`）。`executionMode`、`scriptPersistence` 与 `replScoped` 配置键（`NodeConfig` 与 `CuaConfig` 拒绝非默认值，原默认值 `executionMode: 'persistent-in-memory'`、`scriptPersistence: false`、`replScoped: true` 作为无效果值静默接受）以及 `@deepseek-ai/dsh-ptc-runtime-node/configuration`（`resolvePersistentExecution`）均已移除。跨调用状态保留取决于 `PtcRunRequest` 是否传入 `stateOwner`：`run_code` 在常规策略调用中传入 Agent（每个存活所有者常驻一个进程，默认 512 MiB V8 堆上限且无空闲过期回收），一次性沙箱提权以及共享活动 PTC 运行时下的常规策略嵌套调用则省略 `stateOwner` 并使用临时进程，不继承外层保留变量。

原非默认配置的语法与语义发生变化：原 `per-call` 按异步函数体执行且支持顶层 `return`（`scoped-repl` 下顶层 `return` 会被拒绝）；原 `vm-script` 按非严格脚本语句求值；原 `replScoped: false` 使用非严格 Node REPL 并支持 `_` 与 `_error`。在 `@deepseek-ai/dsh-cua` 中，`CuaAccess.ptcConfiguration()` 现在仅返回 `{ persistent }`（不再含 `writable`），`enablePersistentPtc()` 在缺少或非持久 `ptcRuntime` 时直接拒绝，不再改写 profile 配置。

## 迁移

1. 从 `cordis.yml`、patch 和 overlay 的 `@deepseek-ai/dsh-ptc-runtime-node` 与 `@deepseek-ai/dsh-cua`（`standaloneRunCode.runtime`）配置中移除 `executionMode`、`scriptPersistence` 与 `replScoped`。
2. 移除对 `@deepseek-ai/dsh-ptc-runtime-node/configuration` 的导入；改用 `runtime.retainsState` 并结合调用方是否传入 `stateOwner` 判断是否保留状态。
3. 更新 `@deepseek-ai/dsh-cua` 中 `CuaAccess` 的 Remote 消费方，不再读取 `ptcConfiguration().writable` 或依赖 `enablePersistentPtc()` 修改 profile 配置。
4. 将原 `per-call` 配置中包含顶层 `return` 的 `run_code` 程序或夹具改写为 `scoped-repl` 语句，并调整原先依赖非严格全局绑定或 `_`/`_error` 的 `vm-script` / `replScoped: false` 代码。
5. 加载配置并运行一次 `run_code` 调用，确认配置校验通过且按 `scoped-repl` 语义正常执行。
