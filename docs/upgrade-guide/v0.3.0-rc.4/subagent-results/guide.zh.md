---
kind: upgrade-guide
description: "子代理的调用方和提供方需移除 outputSchema，改为读取助手的最终输出或校验任务产物。"
---

# 子代理返回助手的最终输出

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-subagent` 移除了 `SubagentStartRequest.outputSchema`、`SubagentCapabilities.outputSchema`、`SubagentResult.structured` 和导出项 `STRUCTURED_OUTPUT_TOOL`。子代理不再获得 `structured_output` 工具。父级通知包含完成状态，并在适用时附带结束文本和诊断信息。

## 迁移

1. 从 `ctx.subagents.startActivation()` 调用和提供方的能力声明中移除 `outputSchema`。删除要求子代理调用 `structured_output` 提交答案的提示词。
2. 读取 `result.output` 前先检查 `result.stopReason`。如果调用方需要文件或插件，使用前先校验产物。删除对 `INPUT_CLOSED` 和 `STRUCTURED_OUTPUT_PENDING_INPUT` 的处理。
3. 移除对系统提示词分节顺序 `STRUCTURED_OUTPUT` 的引用。运行一次委派，确认子代理直接回复文本即可完成，无需调用工具。
