---
description: "在运行时创建 IM 机器人：平台插件注册机器人的运行方式，接入服务保存每个机器人及其密钥、运行其适配器，并向 IM 宿主提供其接纳规则。"
kind: "package-reference"
---

# @deepseek-ai/dsh-im-connector

[English](README.md) | 中文

## 概述

运行任意数量、属于一个或多个平台的 IM 机器人，无需为每个机器人编写 profile 条目或环境变量。平台插件注册其平台机器人的运行方式。接入服务（`ctx.imConnector`）把每个机器人及其密钥保存到凭据存储中，在平台插件下把每个已启用的机器人作为一个适配器实例运行，并向 [`@deepseek-ai/dsh-im`](../im/README.zh.md) 提供该机器人的接纳规则。没有机器人使用的平台不运行任何内容。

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

在 `@deepseek-ai/dsh-im` 之后挂载 `@deepseek-ai/dsh-im-connector`，同时挂载凭据存储以及要提供的平台插件。接入服务没有配置项。

```yaml
- id: im-connector
  name: '@deepseek-ai/dsh-im-connector'
```

### 注册平台

平台插件注入 `imConnector`，并以 effect 的形式注册一个 `ImConnectorPlatform`，因此撤下该插件即撤下该平台并停止其机器人。注册项指定一个机器人运行的 Satori 适配器、机器人平台选项的 schema、某个应用的 Satori 机器人 id，以及单个机器人的适配器配置。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { ImConnectorPlatform } from '@deepseek-ai/dsh-im-connector'

declare const platform: ImConnectorPlatform<{ domain: 'feishu' | 'lark' }>

export const name = 'im-connector-example'
export const inject = ['imConnector']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.imConnector.registerPlatform(platform))
}
```

该平台的每个已启用机器人都在注册插件的上下文中以 `ctx.plugin(platform.adapter, platform.adapterConfig(bot, options, secret))` 运行。平台 id 在当前生效的注册之间唯一。

另有两个可选钩子。`provision(session)` 通过与用户的对话在平台上创建应用，并返回其凭据、创建者的用户 id 以及它得知的选项；`session` 携带解析后的选项、机器人名称、中止信号，以及与[授权流程](../../credentials/authorization/README.zh.md)相同的 `notify` / `prompt` 回调。`check(bot, options, secret, signal)` 报告应用是否已配置好以运行其机器人。[`@deepseek-ai/dsh-im-connector-lark`](../im-connector-lark/README.zh.md) 与 [`@deepseek-ai/dsh-im-connector-qq`](../im-connector-qq/README.zh.md) 实现了这两个钩子。第三个可选钩子 `userAvatar(bot, userId)` 无需请求即可得出应用所见的平台用户头像 URL；QQ 平台实现了它。

### 管理机器人

| 方法 | 行为 |
|---|---|
| `create(input)` | 为已注册的平台保存一个机器人，包括名称、应用 id、密钥、选项、可选的创建者、`enabled`（默认 `true`）与 `access`；已启用时随即启动 |
| `update(id, patch)` | 替换名称、选项、`enabled` 或 `access`；新的选项会重启适配器 |
| `provision(request)` | 以请求的 `interaction` 与 `signal` 运行平台的 `provision` 钩子，再像 `create` 一样保存机器人；设置 `admitOwner` 时把平台报告的创建者加入 `access.users`，平台未报告创建者时不保存任何内容；用户作答期间不阻塞其他操作 |
| `userAvatar(id, userId)` | 平台为该机器人应用给出的某个用户的头像 URL；平台未注册或没有 `userAvatar` 钩子时为 undefined |
| `check(id, signal?)` | 平台的就绪报告：`ready`、带问题列表（`code`、`message`，可选 `items` 与 `url`）的 `incomplete`，或带原因的 `unknown`（平台没有 `check` 钩子时也是如此） |
| `setSecret(id, secret)` | 替换密钥并重启适配器 |
| `remove(id)` | 停止机器人并删除其记录、接纳规则与密钥；平台上的应用保持不变 |
| `list()` / `get(id)` | 读取已保存的机器人 |
| `state(id)` | `stopped`、`unavailable`、`conflict`、`starting`、带 Satori 连接状态（以及平台报告的机器人头像 URL）的 `running`，或带原因的 `failed` |
| `platforms()` | 当前生效的平台注册的 id |
| `observe(listener)` | 在每个操作完成后、机器人开始加载时，以及已保存机器人的 Satori 登录被添加、更新或移除时运行 `listener`；返回停止监听的函数。监听器自行读取新的状态 |

机器人的 `access` 即其接纳规则：被接纳的 `chats` 与 `users`（为空表示不限）、托管会话能否向这些聊天发送消息（`writable`），以及可选的 `dispatch` 会话，用于接收该机器人收到、提及机器人且没有其他监听器处理的消息。`users` 与 `chats` 同时为空时会接纳所有能联系到该机器人的发送者，因此为某个人创建机器人的调用方应传入此人的用户 id。机器人启用期间，无论其平台是否已注册，接入服务都以 `im-connector:<bot id>` 向 `ctx.im.sources` 提供该规则。

创建时会拒绝未注册的平台（`unavailable`）、空的名称、应用 id 或密钥、平台 schema 拒绝的选项（`configuration`），以及 Satori id 重复的第二个机器人（`conflict`）。所有失败都是带有对应 `code` 的 `ImConnectorError`。`provision` 还会拒绝没有 `provision` 钩子的平台（`unavailable`）；运行未完成时，以平台自身的错误、被拒绝的提问或中止原因结束；撤下平台注册会中止其运行。界面无法呈现的通知会被记录日志后丢弃。

<a id="relationship-to-connector-plugins"></a>
### 与 connector 插件的关系

IM 接入服务与 [connector 插件](../../connector/README.zh.md)是互不依赖的两层。connector 插件保存一位用户在第三方服务上的账号，例如 CLI 登录或 MCP OAuth 授权，使 agent 以该用户的身份使用该服务，并通过 [`ctx.connectorAccounts`](../../client/ui-connector-account/README.zh.md) 在插件页显示该账号。IM 接入服务创建机器人：每个机器人都是独立的平台应用，拥有自己的密钥、接纳规则与分派会话，由[机器人页面](../client-ui-im-connector/README.zh.md)管理。无论平台是否有对应的 connector 插件，它都可以向 `ctx.imConnector` 注册。QQ 平台没有 connector 插件，飞书 / Lark 平台也不论是否安装了[飞书插件](../../connector/feishu/README.zh.md)都能运行。两层都不读取对方的凭据，因此飞书插件的 `lark-cli` 登录与飞书机器人的应用相互独立。两层都只通过 HTTPS 或回环地址上的 HTTP 显示平台页面，并且只在发起该操作的浏览器中显示。

-----

<a id="understand-the-implementation"></a>
## 实现机制

<details>
<summary>实现细节——点击展开</summary>

机器人记录保存在 `im_connector` 存储域中，以与平台应用无关的本地 id `bot-<hex>` 为键。机器人的密钥是凭据记录 `im-connector/<bot id>`，以 `{ kind: 'grant', payload: { secret } }` 的形式保存。创建时先写入密钥再写入记录，记录写入失败时会再次删除密钥。

所有修改操作以及适配器的启动和停止都在同一个队列中按调用顺序执行。机器人在已启用且其平台已注册时运行；每次运行记录其启动时所用的注册以及机器人选项与密钥的版本，任一变化都会重启它。若某个机器人的 Satori id 已被其他插件挂载，它会报告 `conflict` 且不启动。接入服务启动时会重新加载所有机器人，并在任何平台注册之前提供已启用机器人的规则，因此机器人在重启前接纳的消息能在 IM 宿主的 `sourceWaitMs` 内找到其规则。

### 源码结构

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ImConnector` 服务：平台注册、机器人操作、适配器运行、接纳规则与密钥 |
| [`src/types.ts`](src/types.ts) | 机器人记录、访问规则、状态与平台注册 |
| [`src/state.ts`](src/state.ts) | `im_connector` 存储域 |
| [`src/error.ts`](src/error.ts) | `ImConnectorError` 及其错误码 |

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [IM 宿主服务](../im/README.zh.md) — 接纳规则、`ctx.im.sources.provide` 与分派会话。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — 公开类型与 Cordis API 目录。
- [凭据](../../credentials/credentials/README.zh.md) — 机器人密钥所在的记录存储。
- [机器人页面](../client-ui-im-connector/README.zh.md) — 在 IM Bundle 的插件页管理机器人。
- [connector 插件](../../connector/README.zh.md) — agent 使用的第三方账号，是与 IM 机器人分开的一层。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 [IM 宿主](../im/README.zh.md#model-experience)：机器人的 `access.dispatch` 决定其消息到达的分派会话如何组合，其指引文本渲染在该会话的提示词中。

#### KV Cache 影响

接入服务自身不添加任何文本；请求内容与前缀复用由 IM 宿主及其配置的分派会话负责。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

以下约束适用于 `@deepseek-ai/dsh-im-connector`：

- **单进程独占** — 共用同一 `$DSH_HOME` 的两个进程都会运行每个已启用的机器人，平台会把事件分散到它们的连接上。
- **冲突只在启动时检查** — 若某个静态适配器条目在接入服务的机器人启动之后才挂载相同的 Satori id，不会被检测到。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作记录——点击展开</summary>

无。

</details>
