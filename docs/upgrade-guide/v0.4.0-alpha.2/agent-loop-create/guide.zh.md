---
kind: upgrade-guide
description: "插件和测试需将 `ctx.agentLoop.create()` 替换为 `ctx.agents.create()`。"
---

# 通过 `ctx.agents` 创建 Agent

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-agent-loop` 不再提供直接返回 `Agent` 的 `ctx.agentLoop.create()`。注册表返回的 `AgentHandle` 归调用方上下文所有。

## 迁移

1. 在插件的 `inject` 列表中加入 `agents`。保留 `dsh-agent-loop` 的挂载，由它注册默认工厂。
2. 在同一上下文中，将 `const agent = await ctx.agentLoop.create(id, options, meta)` 替换为 `const handle = await ctx.agents.create({ sessionId: id, agentOptions: options, meta })`。原来未传入的可选参数可以省略。通过 `handle.agent` 访问 Agent。
3. 对插件或测试运行类型检查。创建 Agent，确认 `ctx.agents.get(id)` 返回 `handle.agent`。执行 `await handle.dispose()` 后，再次查询应返回 `undefined`。
