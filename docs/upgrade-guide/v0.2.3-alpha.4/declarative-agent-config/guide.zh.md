---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-agent-loop` 不再接受 `config.agents`，也不再发出 `agent-loop/config-start-failed`；请通过 `ctx.agents` 创建和恢复 Agent。"
---

# `dsh-agent-loop` 移除声明式 agent 配置

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-agent-loop` 不再接受 `agents` 配置数组（`agents[].id`、`provider`、`model`、`reasoningEffort`、`maxTokens`、`cwd`、`sessionId` 或 `resumeSessionId`），也不再于插件加载时创建或恢复 Agent。仍声明 `agents:`（包括空的 `agents: []`）的 profile 或 overlay 会在 `agent-loop` 加载时失败，错误会指出该字段已移除。循环也不再发出 `agent-loop/config-start-failed`；请移除该事件的监听器。`maxParallelToolCalls` 仍是唯一的配置字段。受影响范围：声明 Agent 的 profile 与 overlay，以及等待配置式创建 Agent 或监听已移除事件的插件与测试。

## 迁移

1. 从 `cordis.yml`、`cordis.patch.yml` 与 `--patch` overlay 中每个 `@deepseek-ai/dsh-agent-loop` 配置行移除 `agents:` 及其条目。如果该行设置了 `maxParallelToolCalls`，请保留它。
2. 创建一个注入 `agents` 与 `agentLoop` 的应用插件，对新 Session 调用 `ctx.agents.create({ sessionId, meta: { cwd }, agentOptions: { provider, model } })`，对持久化 Session 调用 `ctx.agents.resume({ resumeSessionId, agentOptions, setup })`。对于首次创建、之后恢复的固定标识，捕获来自 `@deepseek-ai/dsh-session-persistence` 的 `SessionPersistenceNotFoundError`，仅在该错误时创建。使用 `ctx.effect()` 将 `handle.dispose()` 绑定到插件生命周期。
3. 将任何 `agent-loop/config-start-failed` 监听器替换为在所属插件中处理 `ctx.agents.create()` 或 `resume()` 调用的拒绝。
4. 运行 `dsh <profile> --dump-config`，确认组合后的 `agent-loop` 行不含 `agents` 键。对 profile 的插件做类型检查并启动它，确认每个预期 Agent 都以其 Session id 出现在 `ctx.agents` 中。
