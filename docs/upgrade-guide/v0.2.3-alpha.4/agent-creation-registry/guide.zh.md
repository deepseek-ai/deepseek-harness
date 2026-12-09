---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-agent-loop` 不再公开工厂创建方法或 launcher 配置的 agent 标识上下文值；请改用 `ctx.agents` 以及配置中的 `sessionId` / `resumeSessionId`。"
---

# Agent 创建与配置标识移至 `ctx.agents` 和配置

[English](guide.md) | 中文

## 变更

`AgentLoop.createAgent()`、`AgentLoop.resume()` 与 `AgentLoop.createFromData()` 现在为私有方法。循环仍会注册其工厂，因此 `ctx.agents.create()`、`ctx.agents.resume()` 与 `ctx.agents.createFromData()` 提供相同的 `AgentHandle` 行为，且所有权绑定到调用方上下文。`ctx.agentLoop.create(id, options?, meta?)` 保留，并返回由 `ctx.agents.create()` 创建的 `Agent`。此前调用循环工厂方法的代码（包括在 `AgentLoop` 上实现或引用这些方法的自定义工厂）必须改用注册表。

`@deepseek-ai/dsh-agent-loop` 移除了 launcher 标识机制：`CONFIGURED_AGENT_IDENTITIES_KEY`、`LauncherAgentIdentity`、`ConfiguredAgentIdentities` 以及可选的 `ctx.configuredAgentIdentities` 上下文值均已不存在。请在 `cordis.yml` 的 agent 配置行上直接设置稳定标识：`agents[].sessionId`（首次创建，之后恢复）或 `agents[].resumeSessionId`（恢复已持久化会话）。

受影响范围：调用 `ctx.agentLoop.createAgent` / `resume` / `createFromData`、导入 `CONFIGURED_AGENT_IDENTITIES_KEY` 或其标识类型，或提供 `ctx.configuredAgentIdentities` 的插件、测试、launcher 与 profile。

## 迁移

1. 将 `ctx.agentLoop.createAgent(ownerCtx, options)` 替换为 `ownerCtx.agents.create(options)`，将 `ctx.agentLoop.resume(ownerCtx, options)` 替换为 `ownerCtx.agents.resume(options)`，将 `ctx.agentLoop.createFromData(ownerCtx, data, options)` 替换为 `ownerCtx.agents.createFromData(data, options)`。传入同一个所有者上下文，使所有权与拆除仍归属调用方。
2. 用 agent 配置字段替代 launcher 提供的标识：对首次创建后恢复的标识设置 `agents[].sessionId: <id>`，对已持久化会话设置 `agents[].resumeSessionId: <id>`，并移除 `ctx.provide(CONFIGURED_AGENT_IDENTITIES_KEY, ...)` 与 `CONFIGURED_AGENT_IDENTITIES_KEY` 导入。
3. 运行 TypeScript 构建或 `pnpm run typecheck`，确认不再引用已移除的方法、常量或上下文字段。启动 profile，确认配置式 agent 以预期的 Session id 出现，且程序化创建从 `ctx.agents` 返回句柄。
