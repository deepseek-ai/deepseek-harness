---
kind: upgrade-guide
description: "IM 宿主移除 `defaultDispatch` 配置；每条接纳规则改为指定自己的分派会话。"
---

# IM 宿主不再提供共享的默认分派会话

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-im` 不再接受 `defaultDispatch`。此前，未被任何监听器处理、提及了机器人且其接纳规则未配置 `dispatch` 的消息，会投递给所有聊天共享的同一个会话（`key: 'im:dispatcher'`）。现在只有规则自己的 `dispatch`（`key: 'im:dispatcher:<source id>'`）接收这类消息；未配置 `dispatch` 的规则，其消息入库后标记为 `ignored`。`im:dispatcher` 提示词段落固定使用该名称与 order 81，因此 `defaultDispatch.prompt.name` 与 `order` 没有替代项。TypeScript 导出 `ImDispatcherConfig`、`DISPATCHER_KEY` 与 `ImDispatchers.fallback` 已移除。`im` 条目设置了 `defaultDispatch` 的运维人员会受到影响：宿主忽略该字段，原先由它回复的消息不再到达任何 agent。

## 迁移

1. 在 profile 补丁中，把 `defaultDispatch` 的字段（`agentPreset`、`provider`、`model`、`cwd`、`output`、`delivery`、`restrict`）移到它所服务的每个 `sources` 条目的 `dispatch` 中，并以 `prompt.text` 作为 `dispatch.prompt`；然后删除 `defaultDispatch`。对于 IM 接入的机器人，改为把相同字段设为该机器人的 `access.dispatch`。
2. key 为 `im:dispatcher` 的会话记录仍保留在 `im_sessions` 存储域中，但不会再收到新消息；若不再需要其历史，可在其 home 聊天中发送 `/clear` 重置。
3. 在已接纳的聊天中发送一条提及机器人的消息，确认它到达会话 `im:dispatcher:<source id>`。
