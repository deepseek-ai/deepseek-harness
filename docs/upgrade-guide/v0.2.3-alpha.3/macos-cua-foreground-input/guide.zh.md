---
kind: upgrade-guide
description: "用户操作 Mac 时，Computer Use 可能拒绝需要前台的动作。"
---

# 处理 macOS 前台动作遇到的用户输入

[English](guide.md) | 中文

## 变更

默认情况下，系统键鼠先检查最近 500 毫秒的整机输入，若繁忙，在 500 毫秒和 1000 毫秒时复查。窗口动作检查键盘活动。`activate` 每 1 秒复查，最多等 4 秒，`show` 每 500 毫秒复查，最多等 2 秒。

`USER_ACTIVE` 表示最后一次检查时仍检测到近期输入。`DESKTOP_QUEUE_TIMEOUT` 表示未能在期限内排到桌面执行队列的队首。`INPUT_GAP_TIMEOUT` 表示检查发生延迟，无法确认截止时已满足空闲时长。

## 迁移

1. 收到 `USER_ACTIVE`、`DESKTOP_QUEUE_TIMEOUT` 或 `INPUT_GAP_TIMEOUT` 时，本次动作尚未派发，应停止依赖它的后续步骤。程序里更早的动作可能已完成。收到 `USER_ACTIVE` 时可等待用户或继续后台工作。收到两种超时错误时可稍后重试该动作。
2. 收到活动提醒后，如果下一步依赖之前看到的窗口内容，先重新读取。窗口活动提醒会指明窗口，以及活动来自其他 Agent 还是外部输入。
3. 在 `inputGap.show`、`inputGap.activate` 或 `inputGap.useSystemInput` 下单独设置该动作的 `quietForMs`、`maxWaitMs` 或 `events`（`keyboard` 或 `all`）。指定了 `helperPath` 时，请随提供方一起更新 helper。
