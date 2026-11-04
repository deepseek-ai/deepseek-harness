---
description: "在 IM Bundle 的插件页管理 IM 机器人：扫码或填写凭据创建飞书 / Lark 或 QQ 机器人，编辑允许的对象和回复的 Agent，并检查配置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-client-ui-im-connector

[English](README.md) | 中文

## 概述

在插件页的 IM Bundle 页面中添加、编辑、检查和移除 [IM connector](../im-connector/README.zh.md) 的运行时机器人。机器人可通过在平台上扫码创建，也可用用户已有的应用 ID 和密钥创建。页面可编辑谁能与每个机器人对话、Agent 能否向其会话发送消息，以及由哪个 Agent 预设、模型和工作目录回复其消息。密钥写入 Host 的凭据存储，永远不会回到浏览器。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 [`@deepseek-ai/dsh-experimental-im-connector`](../im-connector/README.zh.md) 和 IM host 之后挂载本插件。其浏览器端在 `plugins.bundle.config` 槽位的 `@deepseek-ai/dsh-experimental-im-bundle` 键下注册页面，因此页面出现在该 Bundle 的详情页上。

```yaml
- id: im-connector-ui
  name: '@deepseek-ai/dsh-experimental-client-ui-im-connector'
```

唯一的配置字段是 `refreshIntervalMs`（默认 5000，最小 1000）：打开的页面每隔多久重新读取机器人及其运行状态。生成的[配置目录](../../../docs/config-catalog.zh.md)拥有其完整 schema。

### 页面

每个机器人显示名称、平台、运行状态、应用 ID、允许的用户和会话数量，以及消息去向。开关用于启用或停用。检查配置会询问平台应用是否就绪，并列出缺少的步骤及各自的处理链接；飞书 / Lark 和 QQ 的问题代码有本地化标题。编辑可修改名称、允许的用户和会话 ID（每行一个，留空表示不限）、发送权限和调度会话。更换密钥写入新密钥并重启机器人。移除需确认，随后删除机器人及其密钥，保留平台上的应用。

添加机器人提供已注册的平台、名称，以及飞书 / Lark 的产品（飞书或 Lark）。扫码创建会启动平台的创建流程：页面将平台页面显示为二维码、链接和验证码，平台发送新页面时随之替换。默认只有扫码者能与机器人对话。飞书 / Lark 的验证码过期后，页面提供获取新二维码；取消会中止流程。填写凭据则改为输入应用 ID 和密钥。

表单设置了 Agent 预设、服务商、模型和绝对工作目录时，机器人通过自己的调度会话回复。预设和模型列表来自 Host 的预设名册和模型目录；Host 无法提供的列表会改为文本框。没有调度会话时，页面会说明机器人的消息交给 IM host 的默认调度会话，还是被忽略。

### Remote `imConnector`

| 方法 | 行为 |
|---|---|
| `snapshot()` | 已注册的平台、每个机器人及其运行状态和标量选项、是否存在默认调度会话，以及 `refreshIntervalMs` |
| `create(request)` | 用应用 ID 和密钥保存机器人 |
| `update(id, patch)` | 替换名称、选项、`enabled` 或 access；新的调度会话保留当前调度会话的引导文本、输出渲染器、投递方式和工具限制，不带 `dispatch` 的 access 会移除调度会话 |
| `setSecret(id, secret)` / `removeBot(id)` | 更换密钥 / 删除机器人 |
| `check(id)` | 平台的就绪报告 |
| `provision(request)` | 流：平台的提示（`message`、`url`、`code`），最后是带已保存机器人的 `created`；取消流会中止流程 |

失败为对应 connector 错误代码的 `imConnector/configuration`、`imConnector/conflict`、`imConnector/not-found` 和 `imConnector/unavailable`，以及流程未得到应用时带平台 `reason`（如 `expired`、`denied`）的 `imConnector/provision-failed`。Host 还会在保存任何内容之前拒绝空的允许 ID，以及不完整或使用相对目录的调度会话。所有方法都不指名资源，因此只有 owner 或拥有 `global` 授权的非 owner Peer 可以调用。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者细节 — 点击展开</summary>

Host 控制器 `ImConnectorController`（服务键 `imConnectorController`）注入 `imConnector` 和 `im`，并把 connector 的机器人投影为浏览器安全的值：省略密钥，选项只保留字符串、数字和布尔值，调度会话只保留页面编辑的四个字段。`provision` 把 connector 的 `notify` 回调转为流的条目，并以 reason `prompt` 拒绝 `prompt`；其 `finally` 中止流程并等待其结束，因此被放弃的流不会留下等待中的流程。

浏览器挂载生成的 contribution，然后由一个 `ImBotsModel` 持有页面状态：页面开始关注时、每次成功修改后、`connection/reset` 时，以及页面打开期间每隔 `refreshIntervalMs` 读取快照；读取期间请求的刷新合并为再读一次。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 控制器及其 Remote 方法 |
| [`src/types.ts`](src/types.ts) | 浏览器安全的值和 `imConnector/*` 失败代码 |
| [`src/client/model.ts`](src/client/model.ts) | 共享的页面状态、刷新和 Remote 操作 |
| [`src/client/BotsPage.tsx`](src/client/BotsPage.tsx) | 机器人列表和添加入口 |
| [`src/client/BotCard.tsx`](src/client/BotCard.tsx) | 单个机器人的状态、检查、编辑、密钥和移除 |
| [`src/client/AddBot.tsx`](src/client/AddBot.tsx) | 扫码与凭据流程 |
| [`src/client/AccessFields.tsx`](src/client/AccessFields.tsx) | 允许的 ID、发送权限和调度会话字段 |
| [`src/client/QrCode.tsx`](src/client/QrCode.tsx) | 使用 [`uqr`](https://github.com/unjs/uqr) 渲染二维码 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [IM connector](../im-connector/README.zh.md) — 机器人记录、密钥、准入规则和创建流程。
- [飞书 / Lark 平台](../im-connector-lark/README.zh.md)和 [QQ 平台](../im-connector-qq/README.zh.md) — 选项、扫码流程和就绪问题代码。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — 调度会话与准入。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 [IM host](../im/README.zh.md#model-experience)：页面保存的调度组合决定回复机器人消息的会话所用的 Agent 预设、模型和工作目录。

#### KV Cache 效果

页面不添加模型输入。修改机器人的调度会话会改变其调度会话的组合；IM host 拥有该会话的前缀复用。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 创建流程中平台提出的问题会被拒绝并结束流程；飞书 / Lark 和 QQ 平台都不会提问。
- 工作目录为手动输入的文本；页面不提供目录选择器。
- 运行状态通过每 `refreshIntervalMs` 一次的轮询到达页面；connector 不发出变更事件。
- 页面只在创建时选择飞书 / Lark 的产品；其他平台选项保持默认值。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

无。

</details>
