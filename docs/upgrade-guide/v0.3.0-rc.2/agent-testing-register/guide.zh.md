---
kind: upgrade-guide
description: "调用 `AgentRegistry.register()` 的测试须迁移到 `@deepseek-ai/dsh-agent-loop-testkit` 的 `registerTestAgent`。"
---

# 使用 Agent 循环测试工具包注册测试 Agent

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-agent` 不再提供 `ctx.agents.register(agent)`。生产调用方通过 `ctx.agents.create()`、`ctx.agents.resume()` 或 `ctx.agents.createFromData()` 创建或恢复 Agent 并获得 `AgentHandle`。注册已构造 Agent 的测试与结构化夹具改用 `@deepseek-ai/dsh-agent-loop-testkit` 中的 `registerTestAgent(ctx, agent)`，该函数保留 `startup` 公告与调用方作用域内的释放行为。

受影响范围：调用 `ctx.agents.register()` 或依赖 `AgentRegistry.register` 的测试、基准、脚本与外部插件。

## 迁移

1. 在调用方包的 `devDependencies` 中添加 `@deepseek-ai/dsh-agent-loop-testkit`，并在每个受影响的测试、基准或脚本中添加 `import { registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'`。
2. 将 `await ctx.agents.register(agent)` 或 `ctx.agents.register(agent)` 替换为 `registerTestAgent(ctx, agent)`，并传入原先接收该调用的同一上下文。如果测试需要等待串行 `agent/created` 监听器执行完毕，请保留 `await`。需要注销时，调用返回的 disposer。
3. 生产代码使用 `ctx.agents.create()`、`resume()` 或 `createFromData()` 并释放返回的 `AgentHandle`；不要用测试辅助函数替代生产 Agent 发布。
4. 运行 `pnpm run typecheck` 与受影响的测试，确认不再出现 `agents.register(` 调用。
