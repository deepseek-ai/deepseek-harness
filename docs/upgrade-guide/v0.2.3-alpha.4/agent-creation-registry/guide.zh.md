---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-agent-loop` 不再公开工厂创建方法或启动器配置的 agent 标识上下文值；请改用 `ctx.agents`。"
---

# Agent 创建与启动器标识移至 `ctx.agents`

[English](guide.md) | 中文

## 变更

`AgentLoop.createAgent()`、`AgentLoop.resume()` 与 `AgentLoop.createFromData()` 现在为私有方法。循环仍会注册其工厂，因此 `ctx.agents.create()`、`ctx.agents.resume()` 与 `ctx.agents.createFromData()` 提供相同的 `AgentHandle` 行为，且所有权绑定到调用方上下文。`ctx.agentLoop.create(id, options?, meta?)` 保留，并返回由 `ctx.agents.create()` 创建的 `Agent`。调用 `ctx.agentLoop` 上这些方法的代码必须改为调用注册表。

`@deepseek-ai/dsh-agent-loop` 移除了启动器标识机制：`CONFIGURED_AGENT_IDENTITIES_KEY`、`LauncherAgentIdentity`、`ConfiguredAgentIdentities` 以及可选的 `ctx.configuredAgentIdentities` 上下文值均已不存在。循环的声明式 `agents` 配置也已移除；请按[声明式 agent 配置移除](../declarative-agent-config/guide.zh.md)进行替换。

受影响范围：调用 `ctx.agentLoop.createAgent` / `resume` / `createFromData`、导入 `CONFIGURED_AGENT_IDENTITIES_KEY` 或其标识类型，或提供 `ctx.configuredAgentIdentities` 的插件、测试、启动器与 profile。

## 迁移

1. 将 `ctx.agentLoop.createAgent(ownerCtx, options)` 替换为 `ownerCtx.agents.create(options)`，将 `ctx.agentLoop.resume(ownerCtx, options)` 替换为 `ownerCtx.agents.resume(options)`，将 `ctx.agentLoop.createFromData(ownerCtx, data, options)` 替换为 `ownerCtx.agents.createFromData(data, options)`。传入同一个所有者上下文，使所有权与拆除仍归属调用方。
2. 移除 `ctx.provide(CONFIGURED_AGENT_IDENTITIES_KEY, ...)` 与 `CONFIGURED_AGENT_IDENTITIES_KEY` 导入。按[声明式 agent 配置移除](../declarative-agent-config/guide.zh.md)替换任何声明式 `agents` 行。
3. 对受影响的插件、测试或启动器源码做类型检查，确认不再引用已移除的方法、常量或上下文字段。启动 profile，确认由应用插件或客户端创建的 agent 以预期的 Session id 出现，且程序化创建从 `ctx.agents` 返回句柄。
