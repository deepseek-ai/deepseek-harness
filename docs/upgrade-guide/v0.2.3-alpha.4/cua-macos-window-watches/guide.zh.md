---
kind: upgrade-guide
description: "macOS Computer Use 使用 recentActivityWindowMs 设置一次性窗口监视的时长，共享 helper 协议升级为版本 2。"
---

# macOS Computer Use 窗口监视

[English](guide.md) | 中文

## 变更

`recentActivityWindowMs` 设置会话使用窗口后的监视时长。原先默认回看最近 60000 毫秒，现在默认从当次操作起监视 30000 毫秒。其他来源的第一次输入会消耗令牌，并向会话发送提醒。自定义 macOS helper 需要使用共享协议版本 2，并主动发送 `windowActivity` 帧。

## 迁移

1. 使用默认的 30 秒时，省略 macOS 提供方配置中的 `recentActivityWindowMs`。需要监视一分钟时，将其设为 `60000`。已有的数值和 `"off"` 仍然有效。
2. 如果配置了 `helperPath`，请随提供方一同更新该可执行文件。使用 `CuaBackend.windowRead` 的提供方请改用 `windowActivity` 接收通过授权检查的提醒。
3. 读取窗口后，在配置的时限内连续点击它两次。观察该窗口的会话在下一次模型请求时会收到一条包含窗口 ID 的提醒。
