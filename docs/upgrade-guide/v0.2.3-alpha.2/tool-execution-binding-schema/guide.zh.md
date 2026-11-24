---
kind: upgrade-guide
description: "ToolExecutionInput 和 ToolExecution 不再携带 PTC 绑定时 schema 字段。"
---

# 移除 `ToolExecution.schema`

[English](guide.md) | 中文

## 变更

在 v0.2.3-alpha.2 中，`run_code` 分派的 PTC 内部调用会在 `@deepseek-ai/dsh-tools` 的 `ToolExecutionInput` 可选字段 `schema` 中传入所绑定工具 `ToolSchema` 的冻结副本，共享流水线再把它复制到 `ToolExecution`。两个类型都移除了该字段：PTC 执行器不再捕获绑定时 schema，`tools/pre-execute`、`tools/post-execute` 和 `tools/result` 监听器收到的执行不含 `schema`。Session 日志从未存储该字段，持久数据不受影响。读取或设置 `exec.schema` 的插件和自定义执行器会受到影响。

## 迁移

1. 从传给 `ToolExecutionPipeline.prepare()` 和 `executionMode()` 的对象中删除 `schema`；TypeScript 会拒绝这一多余属性。
2. 替换工具策略监听器中对 `exec.schema` 的读取。若要检查可见工具的当前定义，调用 `ctx.tools.definitions(exec.agent, exec.toolSet)`，选取 `name` 等于 `exec.name` 的条目；它读取的是监听器执行时的定义，而非绑定时的定义。若要整体审查程序，处理外层 `run_code` 调用（其执行没有 `parent`），并通过 `parent` token 识别内部调用。
3. 运行 `pnpm run typecheck`（或所在包的 `tsc`），确认 `ToolExecution` 或 `ToolExecutionInput` 上不再有 `schema` 属性错误。
