---
kind: upgrade-guide
description: "用户操作 Mac 时，Computer Use 可能拒绝需要前台的动作。"
---

# 处理 macOS 前台动作遇到的用户输入

[English](guide.md) | 中文

## 变更

系统键鼠先检查最近 500 毫秒的整机输入，若繁忙，在 500 毫秒和 1000 毫秒时复查。窗口动作只看键盘活动。`activate` 每 1 秒复查，最多等 4 秒，`show` 每 500 毫秒复查，最多等 2 秒。等待耗尽返回 `USER_ACTIVE`。等待桌面队列超时会在派发前返回 `DESKTOP_QUEUE_TIMEOUT`。

## 迁移

1. 收到 `USER_ACTIVE` 时，程序应停止依赖该前台动作的后续步骤。工具错误指明本次未派发的动作，程序里更早的动作可能已完成。可以等待用户或继续后台工作。
2. 收到活动提醒后，如果下一步依赖之前看到的窗口内容，先重新读取。窗口活动提醒会指明窗口，以及活动来自其他 Agent 还是外部输入。
3. 可在 macOS 提供方配置里用 `userActiveThresholdMs` 和 `userActiveBackoffMs` 调整 `show` 的空闲间隔和最长等待时间，用 `activateThresholdMs` 和 `activateBackoffMs` 单独调整 `activate`。系统输入用 `userActiveThresholdMs` 和 `systemInputBackoffMs` 设置空闲时长和等待上限。指定了 `helperPath` 时，请随提供方一起更新 helper。
