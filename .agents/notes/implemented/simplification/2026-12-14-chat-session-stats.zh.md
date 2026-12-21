# Agent Note: Chat 从全会话统计读取活动数据

Status: implemented

[English](2026-12-14-chat-session-stats.md) | 中文

## 问题

会话可以包含数百个步骤，而 Chat 只显示最后一页。若只统计这一页，读者加载更早的历史时总数就会增加，还会漏掉未生成助手消息就结束的步骤。即使已有全会话总数，额外维护一组消息、未完成回复、工具和轮次索引也会增加每次更新 [Chat 快照](../../../../packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts)的开销。

## 决策

[Web 组合包](../../../../packages/bundle/web-app/cordis.patch.yml)挂载[会话统计](../../../../packages/session/session-stats/README.zh.md)。[输入框](../../../../packages/client/ui-chat/src/client/chat/StatsPills.tsx)只从 `sessionStats` 读取计数、速度和耗时。首个步骤结束前，消息就可能提供速度数据。两种显示模式都等到首个 `step/end` 后才显示活动统计，确保打开详细视图时已有对应的计数。用量控件独立读取 `tokenUsage`。

Chat 保留已加载历史的按键索引节点、可见顺序、位置、导航和时间线。它用首个可见分片定位生成中的回复，对已完成的回复使用消息时间。Trajectory 负责自己的步骤计时。Chat 无需跟踪每个流的首个 token。

## 考虑过的替代方案

**按需计算当前页的总数。** 投影可用时可以节省计算开销。缺少投影时，同一会话的两位读者仍可能看到不同的总数。

**要求挂载会话统计才能打开 Chat。** 缺少统计功能的自定义组合将无法显示原本可用的对话记录。

## 后果

缺少投影时，Chat 隐藏活动统计，仍显示对话记录和可用的 token 用量。读取 `ChatSnapshot.legacy` 或 `finalNode.timing` 的插件需要按[迁移步骤](../../../../docs/upgrade-guide/v0.3.0-rc.2/chat-session-stats/guide.zh.md)更新。单页计数需要单独的标签和明确的统计范围。会话记录、第 1 版统计检查点和 Host 计算方式保持不变。

## 验证

[分页测试](../../../../apps/web/tests/stats-paged-history.e2e.ts)将唯一有计时数据的回复放在初始页之外。加载该回复所在页后，计数、速度、耗时和 token 用量均保持不变。[录制会话回放测试](../../../../apps/web/tests/turn-tail-actions.e2e.ts)禁用会话统计，检查工具调用和回复后的用量。

构建器测量使用 4,000 个键各不相同的会话级可见 `assistant-step` 节点，每条已完成的回复包含一个文本块，时间线为空。每轮使用新构建器，先调用一次 `replace`，再调用 500 次 `apply` 更新最后一个键的文本。每次调用后均执行 `publish`。

在 macOS arm64 上使用 Node 24.22.3 和 `--expose-gc --import tsx/esm`，预热一轮后取五轮的中位数。全量替换从 4.00 毫秒降至 3.01 毫秒，更新循环从 58.05 毫秒降至 1.17 毫秒。每次发布后采样的堆内存峰值从 29.17 MiB 降至 18.98 MiB。在构建器仍可达时强制回收垃圾，堆内存从 12.22 MiB 降至 11.53 MiB。每轮开始前均强制回收垃圾。这些测量只覆盖反复修改已完成回复的情形，不包含渲染、网络传输和 Host 工作。
