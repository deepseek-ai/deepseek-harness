---
description: "跨重启保留 Telegram IM 适配器的会话：授权密钥存为凭据记录，更新游标与缓存存入 `im_telegram` 存储域。"
kind: "package-reference"
---

# @deepseek-ai/dsh-im-telegram-store

[English](README.md) | 中文

## 概述

在 dsh 自身的持久化存储之上提供 Telegram IM 适配器（`@deepseek-ai/cordis-plugin-im-adapter-telegram`）所需的 `telegram-store` 服务。账号的授权密钥属于机密，丢失即需重新登录，因此以每个账号一条授权记录的形式存入凭据存储。更新游标、peer 缓存与长回调表丢失后可由 Telegram 重建，因此存入 `$DSH_HOME/storages` 下的 `im_telegram` 存储域。这样重启后会复用原会话，而不是重新登录——频繁登录会被 Telegram 以 flood wait 拒绝。

## 目录

- [使用方式](#use-this-package)
- [实现机制](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用方式

在提供 `credentials` 与 `storageDomain` 的 profile 中，把本插件挂在 Telegram 适配器之前。[IM 组合包](../im-bundle/README.zh.md) 不挂载这两个条目，[IM 连接器](../im-connector/README.zh.md) 也没有 Telegram 平台，因此只有当其他插件通过 `ctx.im.sources.provide` 为该机器人提供接纳规则时，IM 宿主才会接纳 Telegram 机器人的消息。

```yaml
- id: im-telegram-store
  name: '@deepseek-ai/dsh-im-telegram-store'
- id: im-telegram
  name: '@deepseek-ai/cordis-plugin-im-adapter-telegram'
  config:
    account:
      type: bot
      token: !!js process.env.DSH_TELEGRAM_BOT_TOKEN
```

| 内容 | 位置 | 丢失后果 |
|---|---|---|
| 各数据中心的授权密钥、账号所在数据中心与身份 | 凭据记录 `im-telegram-store/bot-<id>`（或 `user-<id>`） | 需要重新登录 |
| 更新游标（`pts`、`qts`、`seq`、`date`、各频道 `pts`） | `im_telegram` 的 `cursors` 表 | 进程停止期间的更新被跳过 |
| peer 缓存（access hash） | `im_telegram` 的 `peers` 表 | peer 在再次出现时重新解析 |
| 长按钮回调（`~<hash>` → id 与负载） | `im_telegram` 的 `callbacks` 表 | 旧的长 id 按钮被点击时无法路由 |

删除凭据记录后，下次启动时账号会重新登录，旧授权下的游标随之丢弃。

-----

<a id="understand-the-implementation"></a>
## 实现机制

<details>
<summary>实现细节——点击展开</summary>

适配器的 `TelegramStorage` 在内存中保存 mtcute 的会话，并调用本存储：在 mtcute 使用新授权密钥之前调用 `writeGrant`；在 mtcute 保存会话时、以及发布带长回调键的消息之前，对各表调用 `writeState`。本插件用 `ctx.credentials.readRecord` 与 `modifyRecord`（授权被删除时用 `deleteRecord`）实现 `readGrant` / `writeGrant`，并校验读回的授权；类型或结构不符的记录会被忽略，账号随之重新登录。`readState` / `writeState` 在存储域各表中按账号读写一条记录；由于各表均可重建，存储域会把无法读取的记录移到一旁（`invalidRecords: 'backup-and-skip'`）。

### 源码结构

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、`im_telegram` 存储域、授权校验与账号的凭据键 |

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [IM 宿主](../im/README.zh.md) — 决定哪些 Telegram 消息进入会话的接纳规则。
- [Vendor 包](../../../vendor/README.md) — Telegram 适配器（V69）及其存储约定。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — IM 宿主、存储域与适配器。

-----

<a id="model-experience"></a>
## 模型体验

无，本插件只保存聊天平台账号的会话状态，不向任何模型请求添加内容。

#### KV Cache 影响

独立：它保存的内容不会进入任何请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

`@deepseek-ai/dsh-im-telegram-store` 当前存在以下限制：

- **每个账号只能由一个进程使用** — 两个进程共用同一 `$DSH_HOME` 与同一 Telegram 账号时，会并发推进同一组游标与授权。
- **不保存临时密钥** — 前向保密的临时密钥与服务器 salt 在重启后重新协商。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作记录——点击展开</summary>

授权格式（`v: 1`）由适配器的 `TelegramGrant` 定义；新版本需要在这里提供兼容旧版本的读取，或明确地重新登录。

</details>
