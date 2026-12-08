---
kind: upgrade-guide
description: "用户正在使用电脑时，Windows Computer Use 可以跳过桌面动作。"
---

# Windows 桌面动作可能返回 USER_ACTIVE

[English](guide.md) | 中文

## 变更

Windows Computer Use 在激活或启动应用、发送系统输入之前检查输入空隙。显示窗口默认使用 `inputGap.show: off`，不检查输入活动。`USER_ACTIVE`、`DESKTOP_QUEUE_TIMEOUT` 和 `INPUT_GAP_TIMEOUT` 都表示本次动作尚未改变桌面。关闭窗口监视后，工具仍报告失败。窗口活动提醒单独处理，不打断正在执行的程序。

## 迁移

1. 如果 Windows provider 配置了 `helperPath`，请换成与 provider 版本一致的 helper。私有握手要求完整解析后的 `inputGap` 策略，并支持监视命中查询。
2. 如果程序自行捕获 CUA 错误，遇到这三种错误中的任何一种，都必须停止依赖本次动作的点击或输入。稍后重新操作前，先观察窗口。
3. 检查[各动作的默认值](../../../../packages/experimental/cua-windows/README.zh.md#interaction-rules)。`inputGap.show` 默认为 `"off"`，设置为策略对象即可启用检查。策略对象可以独立覆盖 `quietForMs`、`maxWaitMs` 和 `events`。
4. 发出系统输入请求时持续移动鼠标，确认等待预算耗尽后动作被拒绝。持续输入键盘时，默认的 `show` 仍执行，`activate` 则被拒绝。`recentActivityWindowMs: "off"` 只关闭窗口监视。设为正整数时，表示每次使用窗口后的监视时长，默认 30000 毫秒。
