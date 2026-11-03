---
kind: upgrade-guide
description: "IM 组合包不再提供基于环境变量的飞书与 QQ 适配器条目；机器人改由 IM 接入在运行时创建。"
---

# IM 组合包在运行时创建机器人，不再读取 `DSH_FEISHU_*` 与 `DSH_QQ_*`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-im-bundle` 不再插入 `im-feishu` 条目（由 `DSH_FEISHU_APP_ID` 与 `DSH_FEISHU_APP_SECRET` 配置的飞书/Lark 适配器），也不再插入默认关闭的 `im-qq` 条目（`DSH_QQ_APP_ID`、`DSH_QQ_APP_SECRET`），改为插入 `im-connector`、`im-connector-lark` 与 `im-connector-qq`：每个机器人在运行时以自己的凭据、接纳规则与分派会话创建，其密钥保存在凭据存储中。profile 补丁配置了 `im-feishu` 或 `im-qq`，或 `im` 的 `sources` 指向这些条目的机器人的运维人员会受到影响：这些环境变量不再被读取，针对这些条目 id 的补丁也不再匹配任何条目。

## 迁移

1. 通过 IM 接入创建机器人：以 `DSH_FEISHU_APP_ID` 与 `DSH_FEISHU_APP_SECRET` 的值调用 `ctx.imConnector.create({ platform: 'lark', label, appId, secret, options: { platform: 'feishu' }, access })`，或以 QQ 的 AppID 与 AppSecret 使用 `platform: 'qq'`。按原 `sources` 条目设置 `access`（`chats`、`users`、`writable`），按原 `defaultDispatch` 设置 `access.dispatch`（`agentPreset`、`provider`、`model`、`cwd`、`restrict`）。
2. 从 profile 补丁中删除 `im-feishu` 与 `im-qq` 条目及对应的 `sources` 条目，并取消这四个环境变量。
3. 也可以在 profile 补丁中自行添加适配器条目以保留旧组合：`- id: im-feishu`，`name: '@deepseek-ai/cordis-plugin-im-adapter-lark'`，并沿用原来的 `config`。
4. 确认 `ctx.imConnector.state(id)` 报告 `running`，且已接纳聊天中的消息能到达该机器人的分派会话。
