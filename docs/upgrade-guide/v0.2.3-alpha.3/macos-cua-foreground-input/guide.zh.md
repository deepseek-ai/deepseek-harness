---
kind: upgrade-guide
description: "用户操作 Mac 时，Computer Use 可能拒绝需要前台的动作。"
---

# 处理 macOS 前台动作遇到的用户输入

[English](guide.md) | 中文

## 变更

系统输入遇到用户活动时立即返回 `USER_ACTIVE`，中途打断会释放系统按键和鼠标按钮，手势可能已部分派发。一级系统输入默认要求最近 0.5 秒内没有输入。只有键盘操作会推迟窗口动作。用户按下、松开按键或改变修饰键后，`activate` 每 1 秒复查一次，最多等待 4 秒。`show` 每 0.5 秒复查一次，最多等待 2 秒。两者都在首次查到完整空闲间隔时派发。活动提醒按窗口报告其他 Agent 的操作，按整台 Mac 报告用户输入。

## 迁移

1. 收到 `USER_ACTIVE` 时，程序应停止依赖该前台动作的后续步骤。工具错误会区分派发前拒绝与手势中途打断，程序里更早的动作可能已完成。可以等待用户或继续后台工作。等待后实际派发的动作会在模型下一步收到的提醒中列出。
2. 收到活动提醒后，如果下一步依赖之前看到的窗口内容，先重新读取。只有 Agent 活动提醒会指明窗口。
3. 可在 macOS 提供方配置里用 `userActiveThresholdMs` 和 `userActiveBackoffMs` 调整 `show` 的空闲间隔和最长等待时间，用 `activateThresholdMs` 和 `activateBackoffMs` 单独调整 `activate`。一级输入使用 `userActiveThresholdMs` 判断是否放弃。指定了 `helperPath` 时，请随提供方一起更新 helper。
