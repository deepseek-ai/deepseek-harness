---
kind: upgrade-guide
description: "Agent 包不再导出用于按作用域分发 Cordis 事件的 agentCarrier。"
---

# 用 `scopeTarget(agent, agent)` 替换 `agentCarrier(agent)`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-agent` 不再导出 `agentCarrier`。使用 `agentEvents(ctx, agent)` 的插件已经默认使用相同的事件目标。

## 迁移

1. 如果把 `agentCarrier(agent)` 作为第三个参数传给 `agentEvents`，省略该参数。
2. 直接分发 Cordis 事件时，从 `@deepseek-ai/dsh-scope` 导入 `scopeTarget`，将 `agentCarrier(agent)` 替换为 `scopeTarget(agent, agent)`。按需为插件声明该包依赖。
3. 移除 `agentCarrier` 导入。对插件运行类型检查，确认限定在某个 Agent 作用域内的监听器只收到该 Agent 的事件。
