---
kind: upgrade-guide
description: "macOS 和 Windows 自动电脑操作辅助程序在原生 getApp 授权记录中省略 persistable 字段。"
---

# 自动电脑操作的应用授权

[English](guide.md) | 中文

## 变更

macOS 和 Windows 辅助程序的原生 `getApp` 回复省略了 `authorization.persistable`。握手继续使用协议 1。旧辅助程序显式返回 `false` 时，即使 profile 内已有该应用的长期授权，新版 Host 也只按当前会话的授权决定处理。

## 迁移

1. 如果配置了 `helperPath`，先升级使用该辅助程序的 Host，再替换辅助程序。旧 Host 要求回复包含 `authorization.persistable`。替换 Windows 辅助程序时，安装完整的构建产物。
2. 调整自定义客户端，使其接受省略 `persistable` 的授权记录。通过 `getApp` 选择应用，确认客户端能够读取返回的应用 ID 和名称。
