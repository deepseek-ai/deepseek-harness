---
kind: upgrade-guide
description: "Chat 移除 ChatSnapshot.legacy，并在 sessionStats 不可用时隐藏活动统计。"
---
# Chat 插件改用按键索引的节点和会话统计

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-client-ui-chat/client` 移除 `ChatSnapshot.legacy` 和导出的 `LegacyConversationSlice` 类型。Chat 还从 `AssistantChatData.finalNode` 和 `FinalAssistantChatData.finalNode` 移除 `timing`。共享的 `AssistantMessageNode` 类型仍支持 Trajectory 计时。

输入框不再用已加载消息估算活动数据。两种模式都等到首个步骤结束后才显示活动统计。随附的 Web 已提供 `sessionStats`。缺少该投影的自定义组合仍会显示可用的 token 用量。已有会话和检查点无需转换。

## 迁移

1. 删除对 `LegacyConversationSlice` 的导入。按 `snapshot.order` 遍历可见行，用 `snapshot.nodes.get(key)` 读取节点。用 `snapshot.nodes.source(key)` 获取单个键的更新。从满足 `status === 'running'` 的 `assistant-step` 数据中读取流式回复。对于 `tool-call` 行，`!('kind' in data.root)` 表示工具调用正在准备或等待结果。此检查无需从 Chat 导入运行时值。
2. 用 `snapshot.timeline.turns.get(turn)` 替换 `turnTimings` 和 `turnEnds`。相关事件已加载时，读取 `start?.time`、`end?.time` 和 `end?.seq`。如需隐藏的回复，在 `turn.steps` 的对应条目上读取 `step.data.get('assistant-step')`。
3. 用 `finalNode.time` 替换 `finalNode.timing.completedTime`。已加载的步骤提供 `start?.time`。如需单个步骤的首 token 时间，在已挂载 Trajectory 时，从 `useTrajectory(snapshot => snapshot.eventNodes)` 中找到对应的助手消息。其 `timing?.firstTokenTime` 可能缺失或为 null。
4. 如需全会话活动数据，请挂载[会话统计](../../../../packages/session/session-stats/README.zh.md#use-this-package)并读取 `useProjection('sessionStats')`。值缺失或 `steps` 为零时，隐藏活动统计。用量继续读取 `useProjection('tokenUsage')`。
5. 对插件运行类型检查并打开一个长会话。加载更早的消息，确认会话空闲时计数和速度保持不变。
