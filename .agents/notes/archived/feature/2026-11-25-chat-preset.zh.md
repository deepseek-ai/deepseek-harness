# Agent Note: 聊天 preset

Status: implemented
Archived: 2026-12-13

[English](2026-11-25-chat-preset.md) | 中文

## 问题

随发行版交付的 Web preset 都让模型准备好在工作区里干活：连 `minimal` 也给它一个 shell。想要单纯对话、并使用 DeepSeek 聊天应用所发送的系统提示词和上下文的人，只能自己编写 preset。聊天应用通过它的 latest reminder 在每条消息里把日期、星期、地名、平台和语言告诉模型；没有随发行版交付的插件产生这段文字，因此不带 `time-context` 的 preset 让模型不发起网络请求就说不出日期。

## 决策

- `@deepseek-ai/dsh-web-app` bundle 交付第五个 preset `chat`，位于 [`presets/chat.patch.yml`](../../../../packages/bundle/web-app/presets/chat.patch.yml)：`persona` 以聊天应用的一句话系统提示词作为完整提示词并关闭可选运行时上下文，另有 `latest-reminder`、`tool-web`，以及 `minimal` 使用的 `compaction-basic` 与 `command-compact` 这一对。
- [`dsh-latest-reminder`](../../../../packages/context/latest-reminder/README.zh.md) 是新的 preset 行。它通过 `time-context` 使用的 `agent/pre-step` 监听器与 `<system-reminder>` 外框，在每条用户消息之后追加聊天应用的那一行 `<date>,<weekday>,<location>,<platform>,<language>`。地名为空，平台为 `Web`。
- reminder 的语言是 Host 的事实：行配置优先，其次是 Node 进程语言，否则为英语。八种界面语言的星期名与语言名采用聊天应用自己的写法。
- 该 preset 在列表中排第二，关闭 Coding Tools 时仍然列出。新任务默认值仍是 `standard`。

## 考虑过的替代方案

**把这一行作为 API 的 `latest_reminder` 消息发送。** DeepSeek 的 Messages 与 Chat Completions API 接受位于用户消息之前的 `latest_reminder` 角色，聊天应用用的就是这种形式。只有 `dsh-llm-deepseek` 的序列化代码能产出角色，其他模型路由没有这种角色，而 `<system-reminder>` 消息让每条路由得到相同的文本。该行在来源的 `sections` 中保留不带外框的那一行，适配器以后可以改用原生角色而不改变格式。

**复用 `time-context`。** 它不需要新包，也能让模型说出日期，但它的三行内容是时间戳、浏览器时区策略和已过时长，不是聊天应用的五个字段。

**使用 DeepSeek 的服务端工具。** `deepseek_web_search` 与 `deepseek_read_url` 在服务端执行搜索、打开网页和页内查找，与聊天应用完全一致。适配器目前拒绝它们的响应内容块，Session 内容与对话视图也没有对应的表示，因此该 preset 保留由 Host 执行的 `web_search` 与 `web_fetch`。

**从浏览器取语言。** Host 随每条消息收到浏览器时区，但收不到界面语言；传递它需要为这一个使用方修改 Session Controller 和输入框。

**抑制工作目录上下文。** Host 的工作目录上下文插件把它登记为必需，因此 `chat` 的请求仍然带着它。去掉它要么给提示词注册表加开关，要么把这项登记移进 preset，而后者会破坏用户编写的 preset；该 preset 没有读取目录的工具，所以多一条上下文消息的代价小于这两种改动。

## 影响

一次 `chat` 请求带有一句系统提示词、两个工具 schema、用户消息、首次使用和压缩之后的必需工作目录快照，以及每轮一行 reminder。可选 bundle 或 MCP 服务器登记在 Host 上的工具会像进入每个 preset 一样进入 `chat`。模型看到的 `web_search` 与 `web_fetch` 的名称、参数和结果外框与聊天应用不同，历史在压缩之前保留工具往来。启动时没有 locale 环境的 Host 用英语书写 reminder。产品埋点以单独的 `chat` 类别上报这个 preset。`latest-reminder` 是新的 user 消息来源；[确认记录](../../../../docs/persistence-changes/2026-11-25-latest-reminder-source.zh.md)把它记为同版本的来源标记变更。

## 测试

`latest-reminder` 的单元测试覆盖每种语言和每个星期的这一行、浏览器时区与回退时区下的日期、不会得到这一行的步骤、加载时校验和卸载；一个 headless Loader 测试覆盖所记录的来源。`chat-preset` Web 快照固定系统提示词、两个工具 schema、所记录的上下文消息和对话视图。preset 列表的测试覆盖 Coding Tools 开启和关闭时的菜单与设置页。
