---
kind: upgrade-guide
description: "用户正在使用电脑时，Windows Computer Use 可以跳过桌面动作。"
---

# Windows 桌面动作可能返回 USER_ACTIVE

[English](guide.md) | 中文

## 变更

Windows Computer Use 在切换前台或发送系统输入时可能返回 `USER_ACTIVE`。收到这个错误说明本次动作尚未改变桌面。模型在下一次正常调用时会收到原因，关闭历史活动提醒后也一样。

## 迁移

1. 如果 Windows provider 配置了 `helperPath`，请换成与 provider 版本一致的 helper。它们建立连接时会传递新增的 `recentActivityWindowMs`。
2. 如果程序自行捕获 CUA 错误，遇到 `USER_ACTIVE` 时应停止依赖本次动作的点击或输入。稍后重新操作前，先观察窗口。
3. 在受保护动作等待的两秒内持续移动鼠标。确认模型收到跳过原因，目标窗口没有收到本次输入。
