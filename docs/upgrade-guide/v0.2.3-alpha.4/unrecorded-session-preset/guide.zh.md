---
kind: upgrade-guide
description: "没有 Agent 预设记录的会话在 Web 或桌面端 profile 中开始一轮时会记录预设，headless 的一次性运行此后拒绝接管它。"
---

# 没有预设记录的会话在 Web 中的第一轮记录预设

[English](guide.md) | 中文

## 变更

在 0.2.3-alpha.4 中，日志里没有 Agent 预设记录的会话在 Web 或桌面端 profile 中续聊后仍然没有记录。这类会话来自 SDK、ACP 和 headless profile，以及导入器。Agent 按恢复那一刻的新任务默认预设运行，之后再次恢复时可能换成另一个预设，`dsh --profile headless --session-id <id>` 也一直可以接管该会话。

下一个版本在这类会话于装配预设的 profile 中开始第一轮之前追加 `agent-preset/selected`，此后会话保持该预设。在这一轮之前，输入框显示预设选择器，`agentPresets/select` 接受该会话，不再返回 `agent-preset/locked`。只打开会话不会记录任何内容。

headless 的一次性运行拒绝记录了预设的会话：`session "<id>" runs under agent preset "<preset>", which the one-shot runner does not compose`。0.2.3-alpha.4 写入的会话日志照常读取，事件类型也不是新增的。

## 迁移

1. 要继续用 `dsh --profile headless --session-id` 续跑某个会话，就不要在 Web 或桌面端界面向它发送消息。在界面里打开它不会改变任何内容。
2. 要在界面里以指定预设续聊这类会话，发送之前在输入框里选择预设。要让所有这类会话不经选择就使用同一个预设，在打开它们之前到“设置 → Agent 预设”把它设为新任务默认。
3. 依赖 `agent-preset/locked` 来判断“已开始且没有预设记录的会话”的客户端，改为读取 `agentPresetSelectable` 投影值。只对空白会话调用 `agentPresets/select` 的客户端不需要改动。
4. 确认：在界面里完成第一轮之后，会话标题栏显示该预设，会话日志在这一轮的 `turn/start` 之前有一条 `agent-preset/selected` 事件。
