# Agent Note: Chat 从全会话统计读取活动数据

Status: proposed

[English](2026-12-14-chat-session-stats.md) | 中文

## 问题

会话可能已经结束了 200 个步骤，而 Chat 只加载了最后一页。如果按该页的助手消息数统计，即使智能体没有继续工作，用户加载更早的历史时总数也会增加。被取消的步骤也可能在没有生成消息的情况下结束。

[Web 组合包](../../../../packages/bundle/web-app/cordis.patch.yml)已挂载[会话统计](../../../../packages/session/session-stats/README.zh.md)，按完整持久日志中的 `step/end` 事件计数。输入框优先采用这些总数。然而，每次更新 [Chat 快照](../../../../packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts)时仍需维护四个用于回退的索引，其中包括计数时用不到的未完成回复索引和运行中工具索引。

## 提案

让[活动统计控件](../../../../packages/client/ui-chat/src/client/chat/StatsPills.tsx)只读取 `sessionStats`，两种模式都等到首个步骤结束后再显示。模型可能在步骤结束前报告用量，因此速度数据可能先于首次计数到达。用量控件保持独立，这样只提供 `tokenUsage` 的客户端仍能显示计费和缓存数据。

移除 `ChatSnapshot.legacy`、`LegacyConversationSlice`、重复的索引和计时计算。不再逐个检查实时分片是否含有首个 token。继续以首个可见分片为行锚点，已完成的回复使用消息时间戳。保留描述已加载历史的按键索引节点、可见顺序、时间线、位置和导航。此变更影响浏览器 API，会话记录和 Host 计算方式保持不变。

## 备选方案

**按需计算回退值。** 这能减轻已有投影的客户端的负担，但分页后，同一会话的两位读者仍可能看到不同的总数。

**将会话统计作为显示 Chat 的必要条件。** 缺少统计插件时，原本可用的对话记录也会无法打开。只隐藏缺少的读数可以让这些客户端继续使用其他功能。

## 验收标准

- 提供 `sessionStats` 时，在新的投影值到达前，分页、实时分片和清空已加载窗口均不改变计数、速度和对话框中的耗时。
- 缺少 `sessionStats` 时，即使已加载回复，活动统计也不显示。两种显示模式下的用量仍由 `tokenUsage` 决定。
- 实时显示和回放 Chat 时均保留按键更新、隐藏的助手数据、工具行、分组及轮次导航。

## 测量

为单独测量索引维护开销，使用带有 `--expose-gc --import tsx/esm` 的 Node 在两个版本上运行相同的[构建器](../../../../packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts)负载。每轮使用新构建器和空时间线。用 4,000 个会话级可见 `assistant-step` 节点调用 `replace`，每个节点有不同的键，`data.finalNode` 中包含已完成的单文本块回复。然后调用 `apply` 500 次，每次保留最后一个回复的键，仅替换该回复的文本。每次操作后调用 `publish`。

舍弃一轮预热数据，比较五轮测量的中位数。每轮开始前执行垃圾回收。分别计时初始替换和更新循环，在每次发布后采样 `process.memoryUsage().heapUsed` 计算峰值。保持构建器可达，再次执行垃圾回收并采样保留的堆内存。该测试模拟反复修订已完成内容的高负载情形，不包含渲染、网络流量和 Host 工作。

## 风险

没有该投影的自定义组合将失去局部计数和耗时。读取已移除字段的外部插件需要按[迁移步骤](../../../../docs/upgrade-guide/v0.3.0-rc.2/chat-session-stats/guide.zh.md)更新。如需提供单页计数，应另行明确统计范围并使用不同的标签。
