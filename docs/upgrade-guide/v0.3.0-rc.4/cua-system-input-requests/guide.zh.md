---
kind: upgrade-guide
description: "自动电脑操作现在默认允许请求使用系统鼠标和键盘。"
---

# 默认允许请求使用系统鼠标和键盘

[English](guide.md) | 中文

## 变更

在 macOS 和 Windows 上，未设置 `blockSystemInput` 的 profile 过去会禁止请求系统输入，现在会向模型提供 `useSystemInput` 选项。默认情况下，每次会话首次请求系统输入时仍需用户授权。如果原生提供方设置了 `requireSystemInputApproval: false`，智能体现在可以直接使用系统键鼠，无需单独申请授权。已设置的 `blockSystemInput` 值仍然有效。

## 迁移

1. 如需继续禁止请求，请在「自动电脑操作」插件详情页关闭「允许请求使用系统鼠标和键盘」，或在当前 profile 的 `cordis.patch.yml` 中为已有的 `ui-cua` 条目设置 `blockSystemInput: true`。如果 profile 没有加载 `ui-cua`，或原生提供方已覆盖开关设置，请在原生提供方的条目中设置该字段。
2. 调用 `cua.getCapabilities()`，确认 `systemInput` 为 `false`。
