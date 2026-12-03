---
kind: upgrade-guide
description: "Computer Use 现在默认禁止请求使用系统鼠标和键盘。"
---

# 使用系统输入前需要手动开启权限

[English](guide.md) | 中文

## 变更

在 macOS 和 Windows 上，省略 `blockSystemInput` 的 profile 现在默认禁止显式系统输入。模型看不到 `useSystemInput` 参数，程序传入此参数会在询问用户前报错。设置了 `requireSystemInputApproval: false` 的 profile 也受此限制。

## 迁移

1. 如需允许申请，在 Computer Use 插件详情页开启「允许请求使用系统鼠标和键盘」，或在当前 profile 的 `cordis.patch.yml` 中为已有的 `ui-cua` 条目设置 `blockSystemInput: false`。若原生提供方显式设置了 `blockSystemInput`，该值优先。如需用开关管理，将该字段及其原值从原生提供方移到 `ui-cua`。
2. 调用 `cua.getCapabilities()`，确认返回值的 `systemInput` 为 `true`。智能体使用系统输入前是否需要询问用户，仍由 `requireSystemInputApproval` 决定。
3. 直接调用 `CuaBackend.getGuidance(kind, systemInput)` 时，第二个参数须传入当前生效的系统输入能力。如果开关两种状态使用相同的指引，提供方的回调可以省略这个参数。
