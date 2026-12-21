---
description: "通过机器人页面创建的机器人，把飞书/Lark 与 QQ 聊天接入 agent 会话，并提供聊天斜杠命令。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-im-bundle

[English](README.md) | 中文

## 概述

在已有的 profile（如 `web`）中加入实验性的 IM 自动化。安装包不随附本组合包，插件管理器在按包名安装它之前也不会列出它。它会插入 Satori IM 核心、IM 宿主（`@deepseek-ai/dsh-im`）、斜杠命令、[IM 接入](../im-connector/README.zh.md)及其飞书/Lark 与 QQ 平台等 Host 条目。机器人在运行时创建，每个平台可创建任意多个，每个机器人都有自己的凭据、接纳规则与 agent 会话；组合包本身不读取任何凭据或环境变量。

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

按包名安装本组合包：运行 `dsh plugin --profile web add @deepseek-ai/dsh-im-bundle`，或在插件管理器的“添加插件”对话框中输入 `@deepseek-ai/dsh-im-bundle`。安装后，它会出现在已安装的插件中，可以在那里关闭或移除。IM 条目随该 profile 的进程运行，并随之停止。

### 创建机器人

在侧边栏的机器人页面上创建、编辑、检查和移除机器人（插件管理器中本组合包的页面也链接到该页面；由 [`@deepseek-ai/dsh-client-ui-im-connector`](../client-ui-im-connector/README.zh.md) 提供），或通过 `ctx.imConnector` 操作。借助 [`@deepseek-ai/dsh-im-connector-lark`](../im-connector-lark/README.zh.md)，用飞书或 Lark App 扫码即可创建新应用；借助 [`@deepseek-ai/dsh-im-connector-qq`](../im-connector-qq/README.zh.md)，用手机 QQ 扫码即可绑定 QQ 机器人。已有凭据的机器人通过应用 ID 与密钥创建。密钥保存在该 profile 的凭据存储中。

机器人的 `access` 决定它接纳哪些聊天与发送者、托管会话能否向这些聊天发送消息，以及它的消息交给哪个分派会话（`dispatch`：agent 预设、模型路由与绝对工作目录）。没有 `dispatch` 的机器人仍会接纳并保存消息，但在设置 agent 之前不会把消息交给任何 agent。机器人创建后，`ctx.imConnector.check(id)` 会报告其平台应用还缺少什么。

### 在聊天中对话

每条投递到分派会话的消息都附带标明来源聊天的 `<im-chat key="…" />` 头部，会话通过 `im_reply` 或 `im_send` 在该聊天中作答。会话不会发布其他内容：由于没有挂载轮次渲染器，只有 agent 调用 `im_send`、`im_reply` 或 `im_send_file` 时用户才会看到回答。默认的 `delivery: steer` 会将轮次运行期间收到的新消息在下一步注入当前轮次，`followup` 会排队启动新轮次，`inject` 仅添加上下文而不唤醒空闲会话。聊天成员可发送 `/stop` 停止当前轮次，在会话的 home 聊天中发送 `/clear` 或 `/new` 重置会话，发送 `/status` 查看会话状态，发送 `/help` 列出可用命令，发送 `/compact` 压缩会话历史（均由 [`session-commands`](../im-session-commands/README.zh.md) 处理）。

重启时请把 `$DSH_HOME` 保持在持久存储上，使会话日志、机器人记录与 `im_*` 存储域能够一致恢复。每个分派会话都沿用该 profile 的沙箱与审批策略；审批请求由该 profile 自身的审批界面处理。`im` 条目激活时，会先从存储域恢复待处理的投递，再接纳新消息。释放该 profile 时会关闭适配器连接、活动 agent 与存储域。

-----

<a id="understand-the-implementation"></a>
## 实现机制

<details>
<summary>实现细节——点击展开</summary>

[组合包补丁](cordis.patch.yml)依次插入 HTTP（`im-http`）、Satori 核心（`im-core`）、用于兜底的 `<markdown>` 元素插件（`im-markdown`）、IM 宿主（`im`）、斜杠命令（`im-session-commands`）、IM 接入（`im-connector`）、其机器人页面（`im-connector-ui`）及其平台（`im-connector-lark`、`im-connector-qq`）。通过 `@deepseek-ai/dsh-im` 发布的回答在进入 `im/publish` 之前已由 `dsh-im`（`ctx.im.markdown`）展开 `<markdown>`；`im-markdown` 留在组合包中仅作为在 `dsh-im` 之外直接通过 Satori 核心发布 `<markdown>` 的调用方兜底，因此仅通过 `dsh-im` 发布消息的自定义 profile 不再需要 `im-markdown` 条目。`im-http`、各 IM 条目、IM 接入及其平台都以 `isolate: { http: im }` 隔离 `http`，因此组合包的传输层不会与 profile 上的其他 `http` 服务冲突，平台启动的每个适配器也使用它。它不声明应用入口，也不覆盖 profile 的任何条目。某个平台在有机器人之前不运行任何适配器；IM 接入在平台条目之下为每个已启用的机器人运行一个适配器。由于 `dsh-im` 在全局注册 `im_*` 工具，分派会话的预设无需额外的插件条目。

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [IM 接入](../im-connector/README.zh.md) — 机器人记录、创建应用、就绪检查与接纳规则。
- [IM 宿主服务](../im/README.zh.md) — 接纳规则、托管会话、分派会话与 `im_*` 工具。
- [IM 子系统](../../../docs/subsystems/im.zh.md) — 公开类型、存储域与 Cordis API 目录。
- [实验性分组](../README.zh.md) — 实验性状态与其他实验性包。

-----

<a id="model-experience"></a>
## 模型体验

间接通过 [IM 服务](../../../docs/subsystems/im.zh.md) 及其挂载的 `im_*` 工具影响模型。

#### KV Cache 影响

组合包自身不添加任何文本；请求内容与前缀复用由挂载的服务与预设负责。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

以下约束适用于本组合包：

- **仅支持 WebSocket 长连接** — 组合包不包含接收 webhook 的服务器，也不自动回填历史消息。
- **单进程独占** — 每个 `$DSH_HOME` 及其机器人和 IM 存储域同一时间只能由一个进程使用；两个进程会把每个机器人的事件分散到各自的连接上。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作记录——点击展开</summary>

无。

</details>
