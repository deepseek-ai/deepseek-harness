---
kind: upgrade-guide
description: "IM 宿主移除 `sources` 与 `defaultDispatch` 配置；所有接纳规则改由插件提供，每条规则各有自己的分派会话。"
---

# IM 宿主不再在配置中定义接纳规则与共享的默认分派会话

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-im` 不再从配置中读取 `sources` 或 `defaultDispatch`，schema 会忽略这两个字段。

- **`sources`。** 接纳规则只能由插件通过 `ctx.im.sources.provide` 提供；IM 接入为每个机器人提供一条。不匹配任何已提供规则的聊天既不会入库也不会发出事件。
- **`defaultDispatch`。** 此前，未被任何监听器处理、提及了机器人且其规则未配置 `dispatch` 的消息，会投递给所有聊天共享的同一个会话（`key: 'im:dispatcher'`）。现在只有规则自己的 `dispatch`（`key: 'im:dispatcher:<source id>'`）接收这类消息；未配置 `dispatch` 的规则，其消息入库后标记为 `ignored`。`im:dispatcher` 提示词段落固定使用该名称与 order 81。
- **TypeScript。** `ImConfig.sources`、`ImConfig.defaultDispatch`、`ImDispatcherConfig`、`DISPATCHER_KEY` 与 `ImDispatchers.fallback` 已移除。

`im` 条目设置了这两个字段之一的运维人员会受到影响：这些规则原先接纳的聊天不再被接纳，原先由 `defaultDispatch` 回复的消息不再到达任何 agent。

## 迁移

1. 对每个指向飞书/Lark 或 QQ 机器人的 `sources` 条目，通过 IM 接入（机器人页面或 `ctx.imConnector.create`）创建该机器人：`access` 取自该条目（`chats`、`users`、`writable`），`access.dispatch` 取自该条目的 `dispatch`，或取自 `defaultDispatch` 并以 `prompt.text` 作为 `prompt`。
2. 对 IM 接入无法表达的规则，挂载一个调用 `ctx.effect(() => ctx.im.sources.provide(rule))` 的插件，字段（包括 `dispatch`）保持不变。
3. 从 profile 补丁的 `im` 条目中删除 `sources` 与 `defaultDispatch`。
4. key 为 `im:dispatcher` 的会话记录仍保留在 `im_sessions` 存储域中，但不会再收到新消息。
5. 确认 `ctx.im.status().sources` 列出已提供的规则，且已接纳聊天中提及机器人的消息能到达会话 `im:dispatcher:<source id>`。
