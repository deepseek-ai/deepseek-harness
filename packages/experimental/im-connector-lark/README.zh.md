---
description: "IM 接入的飞书 / Lark 机器人：lark 平台、扫码创建应用，以及应用的就绪检查。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-im-connector-lark

[English](README.md) | 中文

## 概述

通过 [`@deepseek-ai/dsh-experimental-im-connector`](../im-connector/README.zh.md) 运行飞书和 Lark 机器人。插件注册 `lark` 平台：每个机器人以自己的应用运行一个 [`@deepseek-ai/cordis-plugin-im-adapter-lark`](../../../vendor/plugin-im-adapter-lark/README.md) 实例。用户用飞书或 Lark App 扫码即可创建应用；就绪检查报告应用在机器人能收到消息之前还缺少什么。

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

在 IM 接入之后挂载本插件，并同时挂载 `@deepseek-ai/cordis-plugin-http` 和 `@deepseek-ai/cordis-plugin-im-core`。插件没有配置项。

```yaml
- id: im-connector-lark
  name: '@deepseek-ai/dsh-experimental-im-connector-lark'
```

### 机器人选项

`lark` 平台的机器人接受以下选项；适配器的其余配置保持默认值。

| 选项 | 默认值 | 含义 |
|---|---|---|
| `platform` | `feishu` | `feishu`（open.feishu.cn）或 `lark`（open.larksuite.com） |
| `cardStreaming` | `true` | 卡片模式下使用 CardKit 实体流式更新 |
| `callbacks` | `true` | 接收 `card.action.trigger`，使交互卡片按钮可用 |
| `allowAtAll` | 未设置 | 租户是否允许 `@所有人`；未设置时适配器视为未知 |

机器人的 Satori bot id 为 `lark:<appId>`。

### 扫码创建机器人

`ctx.imConnector.provision({ platform: 'lark', label, options, access, interaction })` 开始平台的应用注册，并发送一条通知：其 `url` 是创建页面，`code` 是页面的用户码。界面把 URL 显示为链接和二维码。页面把机器人的名称作为应用名称预填，只允许创建新应用，并在平台默认模板之上追加 `requestedItems(options)` 的权限、事件和回调。用户确认后，IM 接入以该应用的凭据保存机器人，以创建者的 open id 作为 `owner`（传 `admitOwner: true` 时同时加入 `access.users`），以签发应用的产品作为其 `platform` 选项。用户在页面上拒绝时，本次运行以 `denied` 代码的 `LarkRegistrationError` 结束；用户码过期时以 `expired` 结束。

已有应用的机器人通过 `ctx.imConnector.create` 以应用 ID 和密钥创建。

### 检查就绪状态

`ctx.imConnector.check(id)` 以应用身份登录，读取其已发布版本和回调订阅。结果为 `ready`；读取失败或被平台拒绝时为带错误的 `unknown`；否则为带以下问题的 `incomplete`：

| 代码 | 含义 | `url` |
|---|---|---|
| `credentials` | 平台拒绝应用 ID 或密钥 | — |
| `unpublished` | 应用没有已发布版本 | 应用的开发者后台页面 |
| `review` | 没有已发布版本，且最新版本正在等待管理员审核 | 应用的开发者后台页面 |
| `unreadable` | 平台以缺少权限（`99991672`）拒绝检查本身的读取；所申请的权限仍在等待审批时就是这样 | 应用的权限管理页面 |
| `scopes` | 缺少必需的租户权限；`items` 列出它们 | 追加它们的启动页面 |
| `events` | 未订阅 `im.message.receive_v1` | 启动页面 |
| `callbacks` | 开启 `callbacks` 时未订阅 `card.action.trigger` | 启动页面 |

必需权限为 `im:message:send_as_bot`、`im:message.p2p_msg:readonly`、`im:message.group_at_msg:readonly` 和 `im:resource`；开启 `cardStreaming` 时还需要 `cardkit:card:write`。

-----

<a id="understand-the-implementation"></a>
## 实现机制

<details>
<summary>实现细节——点击展开</summary>

注册沿用飞书官方 SDK 和 CLI 的设备流。它以 `POST https://accounts.feishu.cn/oauth/v1/app/registration`（`action=begin`、`archetype=PersonalAgent`、`auth_method=client_secret`）开始，并以 `action=poll` 轮询，直到用户码过期：间隔取平台给出的值，`slow_down` 后加 5 秒，每次轮询失败后加 1 秒，最多一分钟。创建页面是开始回答中的 `verification_uri_complete` 页面，换到所选产品的开放平台主机上打开，并带上官方 SDK 的预设参数（`from=sdk`、`tp=sdk`、`source=deepseek-harness`、`name`、`createOnly`、`addons`）。轮询报告另一产品的租户时，轮询改到该产品的 accounts 主机，只切换一次。创建页面和启动页面的 `addons` 参数是各项的 JSON，经 gzip 压缩后编码为无填充的 base64url。

就绪检查用适配器的令牌读取器获取租户访问令牌，再读取 `application/v6/applications/{id}/app_versions` 和 `application/v6/applications/{id}`。所有请求都经过 `ctx.http`，无论 HTTP 状态如何都读取 JSON 正文。

### 源码结构

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件与 `lark` 平台注册 |
| [`src/manifest.ts`](src/manifest.ts) | 机器人选项、必需与申请的各项、`addons` 编码和页面 URL |
| [`src/registration.ts`](src/registration.ts) | 应用注册设备流与 `LarkRegistrationError` |
| [`src/readiness.ts`](src/readiness.ts) | 就绪检查 |
| [`src/transport.ts`](src/transport.ts) | 经 `ctx.http` 的平台请求 |

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [IM 接入](../im-connector/README.zh.md) — 通过 `ctx.imConnector` 管理机器人记录、创建应用和检查就绪状态。
- [飞书适配器](../../../vendor/plugin-im-adapter-lark/README.md) — 运行中的机器人在平台上做什么。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — IM 宿主及其接纳规则。

-----

<a id="model-experience"></a>
## 模型体验

无，因为插件只运行适配器并配置平台应用，消息内容经 [IM 宿主](../im/README.zh.md#model-experience)到达模型。

#### KV Cache 影响

无关：插件不发起模型请求，也不向请求添加文本。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

以下约束适用于 `@deepseek-ai/dsh-experimental-im-connector-lark`：

- **申请的各项取决于平台**——只有平台为创建页面开启了额外配置时，页面才会追加申请的权限、事件和回调，并会丢弃它不认识的名称；就绪检查报告仍缺少的部分。
- **不检查长连接**——应用是否通过长连接推送事件在其开发者后台设置，不在就绪报告之内。
- **不做用户授权**——机器人只以应用身份行动，不获取用户访问令牌。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作记录——点击展开</summary>

无。

</details>
