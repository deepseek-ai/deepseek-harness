---
kind: upgrade-guide
description: "DSH 移除了 workflow 和 Ralph 工具、执行引擎及实验性 Ralph 组合包。"
---

# 移除 workflow 和 Ralph 工具

[English](guide.md) | 中文

## 变更

DSH 不再提供用于 JavaScript 编排的 `workflow` 工具，也不再提供每个 Round 启动全新 agent 的 `ralph` 工具。打开 profile 时，DSH 会从已选组合包中移除已退役的 `@deepseek-ai/dsh-experimental-ralph-bundle`。已有 Session 仍可打开并显示原始工具调用和结果，专用的工作流运行卡片已移除。

## 迁移

1. 移除对 Ralph 组合包的显式依赖。从自定义 `cordis.patch.yml`、组合包补丁和预设的插件列表中删除 `@deepseek-ai/dsh-workflow-ptc`、`@deepseek-ai/dsh-tool-workflow`、`@deepseek-ai/dsh-client-ui-workflow-run` 和 `@deepseek-ai/dsh-tool-ralph` 条目。移除对这些条目的覆盖，以及仅供这些条目使用的 `workflowEngine` 隔离或注入配置。
2. 从系统提示词插件的 `config.toolOrder` 中移除 `workflow` 和 `ralph`。如果自定义插件调用了 `getSectionOrder('TOOL_WORKFLOW')` 或 `getSectionOrder('TOOL_RALPH')`，请按新段落的用途选择排序位置。
3. 更新要求调用 `workflow` 或 `ralph` 的技能和提示词。使用 [subagent 工具](../../../../packages/subagent/tool-subagent/README.zh.md)委派单项任务。曾导入 `@deepseek-ai/dsh-workflow` 或调用 `ctx.workflowEngine.start()` 的插件可以自行编排，并通过 `delivery: 'caller'` [启动 subagent 激活](../../../subsystems/subagent.zh.md)，等待每项结果。
4. 使用受影响的 profile 和预设启动新 Session。确认工具列表中没有 `workflow` 和 `ralph`，委派任务时使用的是预期的 subagent 提供方。
