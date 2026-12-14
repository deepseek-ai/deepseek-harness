---
kind: upgrade-guide
description: "Windows CUA 程序要通过原窗口释放按住的输入，Windows 和 macOS 重复按下鼠标按钮时都不会再派发一次。"
---

# 通过原目标释放 CUA 按住的输入

[English](guide.md) | 中文

## 变更

Windows 原先在程序清理时只跟踪系统输入。现在也会报告窗口消息按住的键和鼠标按钮，程序失败、取消或重置时按派发顺序从后往前释放全部输入。没有对应按下记录的窗口松开请求可能返回 `INPUT_NOT_HELD`。重复按下普通键会发送重复按键事件，只保留一条记录。重复按下修饰键或改变已按住键的输入方式会返回 `INVALID_ARGUMENT`。

再次按下同一鼠标按钮时，macOS 原先可能返回 `INPUT_BUSY`，Windows 可能再次发送窗口消息。现在同一连接在同一应用和窗口重复按下同一鼠标按钮时，两端都返回 `dispatched: false`。松开时沿用首次按下的方式。

## 迁移

1. 保留原窗口对象。调用 `sendKeyEvent` 松开键时，`useSystemInput` 要与按下时一致。每次鼠标长按只需调用一次 `toggleMouse` 松开。要再次点击，先松开按钮。
2. 同步升级 Windows 提供方和 helper，包括自定义 `helperPath` 指向的程序。清理失败后，只有原 helper 在断开时确认已释放输入，`cua_reset` 才能恢复操作。若仍无法确认，请手动检查桌面后再开始新任务。
3. 让程序按住一个窗口键后正常结束，确认提醒中列出了这个键，重置后该键已松开。重置后请重新选择应用。
