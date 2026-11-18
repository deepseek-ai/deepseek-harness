---
kind: upgrade-guide
description: "Auto 模式合并审查每次回复的调用，拒绝即为最终结果，仅在审查故障时询问用户，移除插件后 Session 改用 Workspace write。"
---

# Auto 模式按回复审查

[English](guide.md) | 中文

## 变更

在 v0.2.2-rc.1 中，实验性的 `@deepseek-ai/dsh-experimental-auto-review` 层分别审查每个原生调用和每个 `run_code` 内部调用；审批策略为 `ask` 时，拒绝后会询问用户；审查本身失败时，调用以 `AUTO_REVIEW_FAILED` 失败；应用运行期间移除插件时，活跃的 Auto Session 会切换到 Full access。

现在，Auto 授权合并判断一次模型回复中的所有工具调用，并把 `run_code` 连同程序（包括其中的 `tools.*` 调用）作为一个调用审查。只读取、或只在工作区内写入的回复无需审查即可运行。默认情况下，审查器只拒绝会造成用户未要求的危害的调用。只要它拒绝任一调用，无论审批策略如何，这次回复的调用都不会运行：被拒调用以 `AUTO_REVIEW_DENIED` 失败，被放行的同批调用以新代码 `AUTO_REVIEW_STOPPED` 失败。结果文本用调用在回复中的序号代替工具名，并把审查器称为 `the auto-permission reviewer`。审查失败时，有人值守的 Session 会就整次回复询问用户一次；用户拒绝时，调用以新代码 `AUTO_REVIEW_USER_REJECTED` 失败。`AUTO_REVIEW_FAILED` 现在只在无人可问时出现。插件未加载（例如应用关闭期间）时，仍选择 Auto 的 Session 的调用会以 `AUTO_PRESET_UNAVAILABLE` 被拒绝。应用运行期间移除插件时，活跃的 Auto Session 会切换到 Workspace write；若打开的持久终端使沙箱无法收紧，则切换到 Full access。如果 `permission` 行没有同时配置 `workspace-write` 和 `danger-full-access`，插件将无法加载。`auto-review` 行接受 `model`、`maxOutputTokens`、`safeCalls`，以及四条拒绝更多调用的 [`deny*` 规则](../../../../packages/experimental/auto-review/README.zh.md#use-this-package)。权限选择器把该模式显示为 `Auto`，插件页面把插件显示为“自动权限模式”；包名、行、预设和错误码保持不变。

在 Web 和 headless profile 中使用 Auto 的用户，以及读取 Auto 模式错误码或结果文本的脚本会受到影响。

## 迁移

1. 确认 profile 的 `permission` 行仍配置了 `workspace-write` 和 `danger-full-access` 预设；默认的 Web 和 headless profile 已经配置。
2. 更新从 `dsh headless --json` 输出读取 `tool_result.error.code` 的脚本，使其接受 `AUTO_REVIEW_STOPPED`、`AUTO_REVIEW_USER_REJECTED` 和 `AUTO_PRESET_UNAVAILABLE`，并不再匹配旧的 `Auto review rejected tool "<name>"` 文本以及其他以 `Auto review` 开头的结果文本。每次审查的记录还会以名为 `plugin:auto-review/review` 的 `plugin_record` 行出现。
3. 如需使用 Session 模型以外的模型审查，在 `auto-review` 行设置 `model`，例如 `{ provider: deepseek-official, model: deepseek-test }`。
4. 如需审查每次回复（包括读取和工作区写入），在 `auto-review` 行设置 `safeCalls: false`。
5. 在一个 Session 中选择 Auto，让它运行一条命令，确认插件页面列出 Auto 模式设置，且工具行显示盾牌。
