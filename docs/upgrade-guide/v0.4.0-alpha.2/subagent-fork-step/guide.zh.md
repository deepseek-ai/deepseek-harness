---
kind: upgrade-guide
description: "进程内 fork 现在可以继承首轮结束前的事件，包括锁定子 agent 预设的轮次开始事件。"
---

# 进程内 fork 的历史继承与预设选择

[English](guide.md) | 中文

## 变更

此前，进程内 fork 只继承到上一轮结束。现在，插件调用 `ctx.subagents.startActivation()` 时，子 agent 继承父级已记录的全部事件，正在执行的步骤除外。即使父级尚未开始首轮或处于空闲状态，继承的日志也可能包含排队输入。子 agent 不会处理这些输入。

此前，插件在父 agent 的首轮发起 fork 时，可以在子 agent 的 `agent/created` 监听器中另选预设。现在，首轮开始前仍可另选预设。只要子 agent 继承了已记录预设下的 `turn/start`，即使首步尚未开始，`ctx.agentPresets.select()` 也会以 `agent-preset/locked` 拒绝请求。

## 迁移

1. 如果子 agent 需要继承父级历史，保留 `provider: 'fork'`，并移除子 agent 的 `agent/created` 监听器中选择预设的操作。继承的日志可能以任意事件结尾，请用 `session.inheritedEventCount` 定位子 agent 自己的事件。
2. 如果子 agent 需要独立的预设，调用 `ctx.subagents.startActivation()` 时传入 `provider: 'spawn'`、`agentPreset` 和完整的任务说明 `prompt`。spawn 不继承父级历史。
3. 在父 agent 的首轮第一步委派任务。确认子 agent 创建成功，且首次模型请求包含预期预设提供的工具。
