---
kind: upgrade-guide
description: "ForgeFailure.code 和 ForgeReadiness.state 新增 tool-missing，forge-github 和 forge-gitlab 在找不到 gh 或 glab 时返回它，对这两个联合类型做穷尽 switch 的代码因此无法通过编译。"
---

# `ForgeFailure.code` 和 `ForgeReadiness.state` 新增 `tool-missing`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-forge` 的 `ForgeFailure['code']` 和 `ForgeReadiness['state']` 新增 `'tool-missing'`：主机上找不到提供方要运行的命令行工具，安装之前每次读取都会失败。[forge-github](../../../../packages/experimental/forge-github/README.zh.md#use-this-package) 在主机按 `ghCommand` 找不到程序时返回它，消息为 `gh was not found: <ghCommand>`；[forge-gitlab](../../../../packages/experimental/forge-gitlab/README.zh.md#use-this-package) 在按 `glabCommand` 找不到程序时返回它。此前两者都报告为 `unavailable`，消息里重复了整条命令行。就绪检查、状态轮询、检查读取、评审读取、diff、文件读取、登录用户的列表与描述读取都可能返回它。

受影响的是对这两个联合类型做穷尽 switch 的第三方插件：以 `assertNever` 结尾、或声明了 `Record<ForgeFailure['code'], …>`、`Record<ForgeReadiness['state'], …>` 的代码会编译失败；靠 `unavailable` 消息的文字来识别未安装 `gh` 或 `glab` 的代码也会受影响。从不返回 `tool-missing` 的提供方无需修改。

## 迁移

1. 在插件中搜索 `ForgeFailure['code']`、`failure.code`、`ForgeReadiness['state']`、`readiness.state`，以及针对它们的 `assertNever(`，给每个穷尽的 switch 或 record 加上 `'tool-missing'`。没有安装指引可显示时按 `unavailable` 对待。
2. 把对 `unavailable` 消息文字的匹配，改成检查 `tool-missing` 代码或状态。
3. 运行命令行工具的提供方，找不到该工具时可以在任何返回 `ForgeFailure` 的读取中返回 `{ code: 'tool-missing', message }`，并在 `readiness` 中返回 `{ state: 'tool-missing', message, signIn: null }`。
4. 运行类型检查；所有穷尽的 switch 都列出新成员后即可通过。
