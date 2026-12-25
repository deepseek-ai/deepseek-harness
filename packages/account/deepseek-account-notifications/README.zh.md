---
description: "面向浏览器的 DeepSeek 已登录账号通知：一个 Host 服务从 Harness API 读取通知列表和单条通知的内容，并上报用户对每条通知的操作。"
kind: "package-reference"
---

# @deepseek-ai/dsh-deepseek-account-notifications

[English](README.md) | 中文

## 概述

`dsh-deepseek-account-notifications` 在 Remote 命名空间 `accountNotifications` 下向浏览器提供已登录 DeepSeek 账号的通知。它读取未消费的通知列表和单条通知的本地化内容，并上报展示、操作点击和关闭。每个请求都带着 [`ctx.deepseekAccount`](../deepseek-account/README.zh.md) 释放的授权发往 Harness API。浏览器包 [`dsh-client-ui-account-notifications`](../../client/ui-account-notifications/README.zh.md) 轮询它并渲染卡片。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

在浏览器要显示账号通知的组合里挂载它。`web-app` Bundle 在浏览器包旁边带有它的行。它要求 `ctx.deepseekAccount`，在该服务挂载之前一直等待。没有登录账号时，每个操作都返回未登录的结果，不发送任何请求。

### 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `requestTimeoutMs` | `30000` | 每个通知请求的截止时间，单位毫秒；取值 1 到 120,000 |

Harness API 的 origin 和请求头属于账号服务，它的 `authorize()` 服务 `harness` 域；见[账号包](../deepseek-account/README.zh.md)。

### Remote 操作

每个操作都接收发起请求的界面的身份 `AccountClientMetadata`，账号服务把它转成客户端请求头；其中的语言决定服务端文案的语言。

| 操作 | 请求 | 返回 |
|---|---|---|
| `getNotifications(client)` | `GET /api/v0/users/notifications/list` | 按服务端顺序排列的未消费通知，以及下次查询前的等待时间，或 `null` |
| `getNotificationContent(id, client)` | `GET /api/v0/users/notifications/content?id=…` | 单条通知的本地化内容，不论是否已消费，或 `null` |
| `reportNotificationEvent(id, event, client)` | `POST /api/v0/users/notifications/events` | 服务端接受事件后为 `true`，否则为 `false` |

`null` 和 `false` 是未登录的结果：没有账号登录、服务端拒绝了这次登录，或者在读到应答之前登录已被移除或替换。另一个账号登录之后才到达的应答会被丢弃，所以卡片不会显示上一个账号的通知。通知类型在 [`types`](src/types.ts) 入口里，浏览器从那里导入。

### 可能出错的地方

- 请求没有得到响应、超过截止时间或返回非成功状态时，抛出 `AccountNotificationError`，代码为 `ACCOUNT_NOTIFICATION_REQUEST_FAILED`；底层失败在它的 `cause` 里。
- 业务码不为零、列表不是列表、内容含有不支持的字段，以及返回了另一条通知的内容，都抛出 `ACCOUNT_NOTIFICATION_INVALID_ANSWER`。消息里写明被拒绝的字段，不含字段的值。
- 列表里某一条含有不支持的字段时，跳过这一条并在 Host 上记一条警告；其余条目照常返回。
- HTTP 401 和代码 40003 会通过授权的 `reject()` 作废这次登录，并返回未登录的结果。
- 凭据存储的失败从 `ctx.deepseekAccount.authorize()` 原样抛出。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 设计理念

- **账号服务授权，本服务发送。**服务向 `ctx.deepseekAccount.authorize()` 索取 `harness` 域的授权。它不读取凭据，也不拼请求头：地址和请求头都来自授权。
- **它自己发请求。**账号包只提供响应外壳的解析函数 [`parseAccountApiResponse`](../deepseek-account/README.zh.md)，别的都不提供。路径、业务码和通知的字段在本包里定义。
- **登录变化会结束请求。**每个请求都在授权的 `revoked` 信号下运行；存储的授权被移除或替换时，账号服务会中止这个信号。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务：三个 Remote 操作、请求本身，以及未登录的结果 |
| [`src/notifications.ts`](src/notifications.ts) | 校验列表、内容和事件确认 |
| [`src/error.ts`](src/error.ts) | `AccountNotificationError` 及其代码 |
| [`src/types.ts`](src/types.ts) | 可以交给浏览器的通知类型 |

### 生命周期

服务在两次请求之间不保留状态。卸载插件会中止进行中的请求，每个请求都返回未登录的结果。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [账号包地图](../README.zh.md)——账号服务和本服务。
- [DeepSeek 账号子系统](../../../docs/subsystems/account.zh.md)——通知类型和生成的 Remote 参考。
- [DeepSeek 账号凭据来源](../../../.agents/notes/implemented/architecture/2026-12-25-deepseek-credential-sources.zh.md)——通知请求为什么放在账号服务之外。

-----

<a id="model-experience"></a>
## 模型体验

无，因为通知请求不向模型请求添加任何内容，也不写入 Session 事件。

#### KV Cache 影响

不失效；没有通知进入请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明本包在何时不适用或需要特别注意。它们是当前的包约束，不是任务积压。

- **不重试**——读取失败由浏览器的下一次轮询重试，事件上报失败后不再发送。
- **不解释业务码**——所有非零业务码都算同一种失败；浏览器不按业务码显示不同的消息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
