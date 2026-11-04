---
description: "IM 接入的 QQ 官方机器人：qq 平台、扫码绑定机器人，以及机器人凭据检查。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-im-connector-qq

[English](README.md) | 中文

## 概述

通过 [`@deepseek-ai/dsh-experimental-im-connector`](../im-connector/README.zh.md) 运行 QQ 官方机器人。插件注册 `qq` 平台：每个机器人以自己的应用运行一个 [`@deepseek-ai/cordis-plugin-im-adapter-qq`](../../../vendor/plugin-im-adapter-qq/src/index.ts) 实例。用户用手机 QQ 扫码即可绑定机器人；就绪检查报告平台是否接受机器人的凭据。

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
- id: im-connector-qq
  name: '@deepseek-ai/dsh-experimental-im-connector-qq'
```

### 机器人选项

`qq` 平台的机器人接受以下选项；适配器的其余配置保持默认值。

| 选项 | 默认值 | 含义 |
|---|---|---|
| `sandbox` | `false` | 使用沙箱 REST 主机 |
| `markdown` | `false` | 发送 markdown 消息；应用需要 markdown 权限 |
| `keyboard` | `false` | 在 markdown 消息中携带自定义键盘；应用需要键盘权限 |
| `stream` | `false` | 流式发送单聊回复；桌面 QQNT 客户端无法显示流式消息 |

机器人的 Satori bot id 为 `qq:<appId>`。

### 扫码绑定机器人

`ctx.imConnector.provision({ platform: 'qq', label, options, access, interaction })` 创建一个绑定任务，并发送一条通知，其 `url` 是绑定页面。界面把 URL 显示为供手机 QQ 扫描的二维码和链接。用户完成之前任务过期时，本次运行会创建新任务并发送带新页面的通知，直到请求的信号中止。用户绑定机器人后，IM 接入以该机器人的凭据保存它，以扫码用户的 open id 作为 `owner`；传 `admitOwner: true` 时同时把 owner 加入 `access.users`。页面以 source `dsh-qqbot` 标识本接入。

用户已有凭据的机器人通过 `ctx.imConnector.create` 以 AppID 和 AppSecret 创建。

`ctx.imConnector.userAvatar(id, openId)` 返回 `https://thirdqq.qlogo.cn/qqapp/<AppID>/<openid>/100`：平台按机器人的 AppID 和用户对该应用的 openid 提供的 100 像素用户头像，例如机器人的 `owner`。

### 检查就绪状态

`ctx.imConnector.check(id)` 用机器人的凭据向令牌接口申请访问令牌。签发令牌时结果为 `ready`；平台拒绝 AppID 或 AppSecret 时为带 `credentials` 问题的 `incomplete`；请求失败或回答无法读取时为带错误的 `unknown`。

-----

<a id="understand-the-implementation"></a>
## 实现机制

<details>
<summary>实现细节——点击展开</summary>

绑定为每个任务生成一个随机的 32 字节密钥，随 `POST https://q.qq.com/lite/create_bind_task` 发送。之后每 2 秒轮询一次 `POST https://q.qq.com/lite/poll_bind_result`，失败、被拒或无法读取的轮询按同样间隔重试。状态 1 表示待扫码，2 表示已绑定，3 表示已过期。已绑定的回答携带 AppID、扫码用户的 open id，以及在任务密钥下以 AES-256-GCM 加密的 AppSecret：12 字节 IV、密文和 16 字节认证标签拼接后的 base64。所有请求都经过 `ctx.http`，无论 HTTP 状态如何都读取 JSON 正文。

### 源码结构

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件与 `qq` 平台注册 |
| [`src/options.ts`](src/options.ts) | 机器人选项 |
| [`src/binding.ts`](src/binding.ts) | 绑定流程、绑定页面与密钥解密 |
| [`src/readiness.ts`](src/readiness.ts) | 凭据检查 |

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [IM 接入](../im-connector/README.zh.md) — 通过 `ctx.imConnector` 管理机器人记录、创建应用和检查就绪状态。
- [QQ 适配器](../../../vendor/plugin-im-adapter-qq/src/index.ts) — 运行中的机器人在平台上做什么。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — IM 宿主及其接纳规则。

-----

<a id="model-experience"></a>
## 模型体验

无，因为插件只运行适配器并绑定平台机器人，消息内容经 [IM 宿主](../im/README.zh.md#model-experience)到达模型。

#### KV Cache 影响

无关：插件不发起模型请求，也不向请求添加文本。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

以下约束适用于 `@deepseek-ai/dsh-experimental-im-connector-qq`：

- **绑定接口没有公开文档** — 流程沿用平台自己的扫码绑定客户端，平台一侧的变化需要这里同步修改。
- **不检查网关 intents** — 平台不提供读取应用已获授权 intents 的接口；应用缺少群聊或单聊消息 intents 时，机器人仍报告 `ready`，并在网关连接时失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作记录——点击展开</summary>

无。

</details>
