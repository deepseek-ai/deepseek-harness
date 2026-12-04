---
kind: upgrade-guide
description: "用户正在使用电脑时，Windows Computer Use 可以跳过桌面动作。"
---

# Windows 桌面动作可能返回 USER_ACTIVE

[English](guide.md) | 中文

## 变更

Windows Computer Use 在显示窗口、激活或启动应用、发送系统输入之前检查输入空隙。`USER_ACTIVE`、`DESKTOP_QUEUE_TIMEOUT` 和 `INPUT_GAP_TIMEOUT` 都表示本次动作尚未改变桌面。关闭历史提醒后，工具仍报告失败。窗口活动提醒单独处理，不打断正在执行的程序。

## 迁移

1. 如果 Windows provider 配置了 `helperPath`，请换成与 provider 版本一致的 helper。私有握手要求完整解析后的 `inputGap` 策略，并支持 `recentActivityWindowMs`。
2. 如果程序自行捕获 CUA 错误，遇到这三种错误中的任何一种，都必须停止依赖本次动作的点击或输入。稍后重新操作前，先观察窗口。
3. 检查[各动作的默认值](../../../../packages/experimental/cua-windows/README.zh.md#interaction-rules)。在 provider 的 Cordis 配置中设置 `inputGap.show`、`inputGap.activate` 或 `inputGap.useSystemInput`，可以独立覆盖 `quietForMs`、`maxWaitMs` 和 `events`。
4. 发出系统输入请求时持续移动鼠标，确认等待预算耗尽后动作被拒绝。默认的 `show` 和 `activate` 策略检查键盘活动。`recentActivityWindowMs: "off"` 只关闭窗口历史提醒。
