---
description: "按 DeepSeek 聊天应用的 reminder 格式逐轮提供用户元信息，供组装聊天类 preset 的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-latest-reminder

[English](README.md) | 中文

## 概述

`dsh-latest-reminder` 把对话者的日期、星期、平台和语言告诉模型，使用 DeepSeek 聊天应用称为 latest reminder 的单行格式。每个接纳用户消息的步骤都会在其后追加一行持久、带来源标记的内容。随附 Web 组合不带它的 Host 行；`chat` preset 声明它。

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

当 preset 的模型应当不调用工具就知道今天的日期，并且按 DeepSeek 聊天应用的写法读到它时，挂载本插件。每一行都是持久历史中额外的一条 user 角色消息。还需要当天时刻、浏览器时区策略或已过时长的 preset 改为挂载 [`dsh-time-context`](../time-context/README.zh.md)。

### 模型能得到什么

每一行都是一个 `<system-reminder>` 块，表明它是注入的上下文而非用户输入。这一行有五个以逗号分隔的字段：`YYYY-MM-DD` 形式的日历日期、用 reminder 语言书写的星期、空的地名、平台 `Web`，以及用该语言自身书写的语言名。

### 配置

最小挂载不需要任何配置。

```yaml
- name: '@deepseek-ai/dsh-latest-reminder'
  config:
    language: zh
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `language` | Host 进程语言；没有对应条目时为 `en` | 星期与语言字段使用的语言：`zh`、`en`、`ja`、`es`、`fr`、`de`、`ru` 或 `pt` |
| `timeZone` | 进程时区 | 用户消息没有报告浏览器时区时，日期所用的时区 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-latest-reminder)是每个受支持字段及其 JSDoc 的穷尽式真源。

### 选择日期与语言

日期是最新一条进入步骤的用户消息所带 `clientTimeZone` 中的日历日期：Web Host 在那里记录经过校验的浏览器时区。没有该字段的消息使用配置的 `timeZone`；省略时在插件加载时解析一次 Node 进程时区，显式值在加载时校验：平台不接受的时区使加载失败，错误是 `code` 为 `LATEST_REMINDER_INVALID_CONFIG` 的 `HarnessError`。语言在插件加载时确定：配置值优先，其次是 Node 进程 locale 的语言子标签，否则为英语。Host 收不到浏览器的界面语言。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明插件的设计；可观察行为见[使用本包](#use-this-package)。

### 设计理念

插件前置一个 `agent/pre-step` 监听器：先委托下游，当下游决定进入步骤且其中有来源种类为 `user` 的消息时，追加一条带来源的 `UserMessage`。每一行使用快照来源 `{ kind: 'latest-reminder', form: 'snapshot', sections: [{ name: 'latest-reminder', text }] }`，其中 `text` 是不含 `<system-reminder>` 外框的那一行。插件不在步骤之间保存状态。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置、pre-step 监听器、消息组合 |
| [`src/reminder.ts`](src/reminder.ts) | 语言词表、从 locale 选择语言、渲染这一行 |

### 主要流程

加载时，插件解析语言与回退时区，并渲染一行以校验时区。对每个进入的步骤，它选出最新一条用户消息，读取该消息的浏览器时区或回退时区，采样墙上时钟，再渲染这一行。被拒绝的步骤、被取消的步骤、工具结果步骤，以及消息全部来自其他来源的步骤都不会得到这一行。一行记录的是已进入的步骤，而非已完成或已发送的请求；之后的准备失败可能把它留在历史中。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。

- [context 分组地图](../README.zh.md)——同组的请求上下文包。
- [`dsh-time-context`](../time-context/README.zh.md)——带当天时刻、浏览器时区策略和已过时长的时钟上下文。
- [生成的配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-latest-reminder)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 逐轮用户元信息

#### 模型看到的内容

每条注入的消息把一行内容包在 `<system-reminder>` 块中。`<date>` 为 `YYYY-MM-DD`；`<weekday>` 与 `<language>` 用 reminder 语言书写，例如 `2026-11-25,星期三,,Web,中文`。

##### Reminder 行

```markdown
<system-reminder>
<date>,<weekday>,,Web,<language>
</system-reminder>
```

#### Token 影响

用户发起或中途追加消息的每一轮增加一行短文本。这些行会累积，直到压缩将其遮蔽。

#### KV Cache 影响

仅追加；新可见内容跟在可复用的请求前缀之后，不会使已有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本 reminder 何时不合适。它们是当前包约束。

- **载体与聊天应用不同**——DeepSeek API 接受把这一行作为 `latest_reminder` 消息放在用户消息之前；本插件把它作为 `<system-reminder>` user 消息放在其后，因此每条模型路由收到相同的文本。
- **没有地名**——地名字段始终为空。
- **语言是 Host 的事实**——语言跟随 Host 进程或该行的配置，而不是每个浏览器的界面语言。启动时没有 locale 环境的 Host 会报告英语。
- **八种语言**——`zh`、`en`、`ja`、`es`、`fr`、`de`、`ru`、`pt` 之外的进程语言使用英语。
- **只有日期**——这一行不带当天时刻。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
