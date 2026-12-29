---
kind: upgrade-guide
description: "调用 agentPresets.recompose 的 Host 插件需要改用 agentPresets.select。"
---

# 使用 `agentPresets.select` 切换 Agent 预设

[English](guide.md) | 中文

## 变更

Host 服务移除了 `ctx.agentPresets.recompose(agent.ctx, id)`。该方法直接更换绑定，不检查会话是否允许切换，也不记录选择。`select` 按顺序处理同一个 Agent 的切换请求，检查会话锁定状态并记录每次变更。

## 迁移

1. 将 `await ctx.agentPresets.recompose(agent.ctx, id)` 替换为 `await ctx.agentPresets.select(agent, id)`。返回值是解析后的预设 ID 字符串。删除手动追加 `agent-preset/selected` 的代码。初始化 Agent 时仍使用 `mount(agentCtx, id)`。
2. 处理 `agent-preset/locked` 错误。有轮次正在运行，或已有轮次在记录的预设下启动时，注册表会拒绝切换。
3. 为空白会话切换到另一个预设。确认 `ctx.agentPresets.composedPreset(agent.ctx)` 与返回的 ID 一致，且会话日志只新增一条 `agent-preset/selected` 事件。
