---
kind: upgrade-guide
description: "用户操作 Mac 时，Computer Use 可能拒绝需要前台的动作。"
---

# 处理 macOS 前台动作遇到的用户输入

[English](guide.md) | 中文

## 变更

系统输入、`activate` 和 `show` 等待配置的退避时长（默认两秒）后，用户仍在操作时会在派发前返回 `USER_ACTIVE`。活动提醒按窗口报告其他 Agent 的操作，按整台 Mac 报告用户输入。

## 迁移

1. 收到 `USER_ACTIVE` 时，程序应停止依赖该前台动作的后续步骤。工具错误会指明未派发的动作，程序里更早的动作可能已完成。可以等待用户或继续后台工作。等待后实际派发的动作会在模型下一步收到的提醒中列出。
2. 收到活动提醒后，如果下一步依赖之前看到的窗口内容，先重新读取。只有 Agent 活动提醒会指明窗口。
3. 可在 macOS 提供方配置里用 `userActiveThresholdMs` 调整用户活动阈值，用 `userActiveBackoffMs` 调整等待时长。指定了 `helperPath` 时，请随提供方一起更新 helper。
