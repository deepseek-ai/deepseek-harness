---
description: "在侧边栏的机器人页面管理 IM 机器人：在对话框中扫码或填写凭据添加飞书 / Lark 或 QQ 机器人，编辑允许的对象和回复的 Agent，并检查配置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-im-connector

[English](README.md) | 中文

## 概述

在从侧边栏入口打开的机器人页面中添加、编辑、检查和移除 [IM connector](../im-connector/README.zh.md) 的运行时机器人。机器人在添加机器人对话框中通过在平台上扫码创建，也可用用户已有的应用 ID 和密钥创建。页面可编辑谁能与每个机器人对话，以及由哪个 Agent 预设、模型和工作目录回复其消息。密钥写入 Host 的凭据存储，永远不会回到浏览器。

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

在 [`@deepseek-ai/dsh-im-connector`](../im-connector/README.zh.md) 和 IM host 之后挂载本插件。其浏览器端在 `sidebar.panellist` 中注册机器人入口，在 `main` 槽位的同一键（`im-bots`）下注册页面，在 `shell.overlay` 中注册一个结果提示，并在 `plugins.bundle.config` 的 `@deepseek-ai/dsh-im-bundle` 键下，于该 Bundle 的详情页注册一个摘要：显示机器人数量，以及通过 `ctx.layout.selectPanel` 打开机器人页面的按钮。

```yaml
- id: im-connector-ui
  name: '@deepseek-ai/dsh-client-ui-im-connector'
```

该插件没有配置。

### 页面

页面列出每个机器人的名称、平台、运行状态、谁可以与它对话以及由哪个 Agent 回复；失败的机器人还会显示原因。开关用于开启或关闭机器人，点击名称或编辑会打开编辑对话框。更多菜单包含编辑、检查配置、更换密钥和移除。检查配置会询问平台应用是否就绪，并列出缺少的步骤及各自的处理链接；飞书 / Lark 和 QQ 的问题代码有本地化标题。编辑可修改名称、谁可以与它对话以及回复的 Agent；只有行内开关负责开启或关闭机器人。谁可以与它对话的选项为：机器人有创建者时的「仅我」（显示平台为创建者给出的头像）、「所有人」，以及已存名单不属于这两种时的「保持当前名单」（显示用户数和会话数）；页面不显示任何平台 ID。每次保存都允许 Agent 向已接纳的会话发送消息，因为机器人的 Agent 正是凭这一权限回复。更换密钥写入新密钥并重启机器人。移除需确认，随后删除机器人及其密钥，保留平台上的应用。保存、更换、移除以及失败的开关切换以应用级提示报告；保存失败时对话框保持打开。

添加机器人会打开包含以下步骤的对话框：

1. 从已注册的平台中选择一个。
2. 为机器人命名，飞书 / Lark 还需选择飞书或 Lark 产品，然后选择回复的 Agent 和连接方式：扫码创建（推荐），默认仅扫码者可以与机器人对话；或使用已有凭据。
3. 扫码步骤将平台页面显示为二维码，并附带验证码、打开链接和复制链接；平台发送新页面时替换二维码。说明文字由页面按平台自行提供，不显示平台的英文提示文本。二维码过期时提供获取新二维码，其他失败提供重试；上一步或关闭对话框会中止流程且不显示提示。凭据方式填写应用 ID 和密钥；这样创建的机器人没有创建者，所有能联系到它的人都可以与它对话。
4. 完成步骤显示已创建的机器人并运行检查配置。

机器人通过自己的调度会话回复，该会话由 Agent 预设、模型和绝对工作目录组成。Agent 可以不选：三项都留空时，机器人保存后没有 Agent，在用户于编辑对话框中设置之前不会回复任何消息；只填了一部分的 Agent 会被拒绝。预设和模型列表来自 Host 的预设名册和模型目录；Host 无法提供的列表会改为文本框。工作目录可手动输入，也可从已知的工作区中选择。

### Remote `imConnector`

| 方法 | 行为 |
|---|---|
| `watch()` | 流：已注册的平台、每个机器人及其运行状态（运行时带机器人头像）、平台为创建者给出的头像和标量选项；立即发送一次，之后在 connector 报告每次变更后再次发送，下一次读取前到达的变更合并为一次，撤下 Remote 会结束该流 |
| `create(request)` | 用应用 ID 和密钥保存机器人 |
| `update(id, patch)` | 替换名称、选项、`enabled` 或 access；新的调度会话保留当前调度会话的引导文本、输出渲染器、投递方式和工具限制，不带 `dispatch` 的 access 会移除调度会话 |
| `setSecret(id, secret)` / `removeBot(id)` | 更换密钥 / 删除机器人 |
| `check(id)` | 平台的就绪报告；问题的修复链接仅在使用 HTTPS 或回环地址上的 HTTP 时保留 |
| `provision(request)` | 流：平台的提示（`message`、`url`、`code`），最后是带已保存机器人的 `created`；取消流会中止流程，提示中的页面不使用 HTTPS 或回环地址上的 HTTP 时，流程以原因 `page` 结束 |

失败为对应 connector 错误代码的 `imConnector/configuration`、`imConnector/conflict`、`imConnector/not-found` 和 `imConnector/unavailable`，以及流程未得到应用时带平台 `reason`（如 `expired`、`denied`，或页面被拒绝时的 `page`）的 `imConnector/provision-failed`。Host 还会在保存任何内容之前拒绝空的允许 ID，以及不完整或使用相对目录的调度会话。所有方法都不指名资源，因此只有 owner 或拥有 `global` 授权的非 owner Peer 可以调用。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>维护者细节 — 点击展开</summary>

Host 控制器 `ImConnectorController`（服务键 `imConnectorController`）注入 `imConnector`，并把 connector 的机器人投影为浏览器安全的值：省略密钥，选项只保留字符串、数字和布尔值，调度会话只保留页面编辑的四个字段。`provision` 把 connector 的 `notify` 回调转为流的条目，并以 reason `prompt` 拒绝 `prompt`；其 `finally` 中止流程并等待其结束，因此被放弃的流不会留下等待中的流程。

浏览器挂载生成的 contribution，然后由一个 `ImBotsModel` 持有机器人列表：页面或 Bundle 摘要关注期间，它通过一个 `ctx.remote.$stream` 跟随 `watch`，该流在连接丢失后会重新连接；最后一个关注者停止关注时关闭该流。修改操作只通过该流改变列表。连接丢失期间或流永久结束后，页面保留最后的列表，并提供打开新流的“重试”。页面通过该模型上的普通回调操作；保存、更换、移除和开关切换的回调把结果报告到一个提示存储，由 `shell.overlay` 条目渲染，因此提示在发起它的对话框关闭后仍会显示。调度选项分别来自 `agentPresets.list()` 和 `models.catalog()`。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 控制器及其 Remote 方法 |
| [`src/types.ts`](src/types.ts) | 浏览器安全的值和 `imConnector/*` 失败代码 |
| [`src/links.ts`](src/links.ts) | 哪些平台页面可以到达浏览器 |
| [`src/client/model.ts`](src/client/model.ts) | 共享的页面状态、`watch` 流和 Remote 操作 |
| [`src/client/mount.ts`](src/client/mount.ts) | 侧边栏入口、页面、提示和 Bundle 摘要的注册 |
| [`src/client/actions.ts`](src/client/actions.ts) | 页面的回调及其提示 |
| [`src/client/BotsPage.tsx`](src/client/BotsPage.tsx) | 机器人列表、行菜单及其打开的对话框 |
| [`src/client/AddBotDialog.tsx`](src/client/AddBotDialog.tsx) | 添加机器人的步骤、扫码与凭据流程 |
| [`src/client/BotDialogs.tsx`](src/client/BotDialogs.tsx) | 编辑、检查配置、更换密钥和移除对话框 |
| [`src/client/DispatchFields.tsx`](src/client/DispatchFields.tsx) | 回复 Agent 的字段 |
| [`src/client/BotsToast.tsx`](src/client/BotsToast.tsx) | 结果提示 |
| [`src/client/BundleSummary.tsx`](src/client/BundleSummary.tsx) | IM Bundle 详情页上的摘要 |
| [`src/client/QrCode.tsx`](src/client/QrCode.tsx) | 使用 [`uqr`](https://github.com/unjs/uqr) 渲染二维码 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [IM connector](../im-connector/README.zh.md) — 机器人记录、密钥、准入规则和创建流程。
- [飞书 / Lark 平台](../im-connector-lark/README.zh.md)和 [QQ 平台](../im-connector-qq/README.zh.md) — 选项、扫码流程和就绪问题代码。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — 调度会话与准入。
- [Connector 账号界面](../../client/ui-connector-account/README.zh.md) — connector 账号在插件页的注册表，IM 机器人不使用它；原因见 [IM 接入服务](../im-connector/README.zh.md#relationship-to-connector-plugins)。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 [IM host](../im/README.zh.md#model-experience)：页面保存的调度组合决定回复机器人消息的会话所用的 Agent 预设、模型和工作目录。

#### KV Cache 效果

页面不添加模型输入。修改机器人的调度会话会改变其调度会话的组合；IM host 拥有该会话的前缀复用。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 创建流程中平台提出的问题会被拒绝并结束流程；飞书 / Lark 和 QQ 平台都不会提问。
- 工作目录可手动输入或从已知工作区中选择；对话框不会打开 Host 的目录选择器，它只服务于工作区流程。
- 页面只在创建时选择飞书 / Lark 的产品；其他平台选项保持默认值。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

无。

</details>
