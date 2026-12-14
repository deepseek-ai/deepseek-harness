---
kind: upgrade-guide
description: "Chat 移除 ChatSnapshot.legacy，并在 sessionStats 不可用时隐藏活动统计。"
---
# Chat 插件改用按键索引的节点和会话统计

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-client-ui-chat/client` 移除 `ChatSnapshot.legacy` 和导出的 `LegacyConversationSlice` 类型。Chat 也不再提供 `assistant-step` 数据中的可选字段 `finalNode.timing`。输入框不再用已加载消息估算活动数据。随附的 Web 已提供 `sessionStats`。缺少该投影的自定义组合将不再显示活动统计。Token 用量仍独立显示。

## 迁移

1. 删除对 `LegacyConversationSlice` 的导入。按 `snapshot.order` 遍历可见行，用 `snapshot.nodes.get(key)` 读取节点。订阅 `snapshot.nodes.source(key)` 获取更新。从 `assistant-step` 的数据读取流式回复，从 `tool-call` 数据的 `root` 读取运行中的调用。
2. 用 `snapshot.timeline.turns.get(turn)` 替换对 `turnTimings` 和 `turnEnds` 的读取。相关事件已加载时，读取 `start?.time`、`end?.time` 和 `end?.seq`。
3. 对于已完成的回复，用 `finalNode.time` 替换 `finalNode.timing.completedTime`。已加载的步骤提供 `start?.time`。Trajectory 仍提供各步骤的首 token 时间。
4. 如需全会话活动数据，请挂载[会话统计](../../../../packages/session/session-stats/README.zh.md#use-this-package)并读取 `useProjection('sessionStats')`。省略不可用的读数。用量继续读取 `useProjection('tokenUsage')`。
5. 对插件运行类型检查并打开一个长会话。加载更早的消息，确认智能体空闲时计数和速度保持不变。
