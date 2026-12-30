---
description: "用于选择并注册一个桌面提供方的计算机操作能力包。"
kind: "package-group"
---

# packages/computer-use

[English](README.md) | 中文

## 概述

DSH 的自动电脑操作可在 macOS 和 Windows 上观察和操作应用。共享注册服务确保每个配置只启用一个桌面提供方。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

选择一个提供方并挂载共享注册服务。

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`computer-use`](computer-use/README.zh.md) | 按名称独占注册提供方 | `ctx.computerUse` |
| [CUA](cua/README.zh.md) | 应用与窗口对象、授权执行和权限控件。 | `ctx.cuaAccess` |
| [`tool-cua`](tool-cua/README.zh.md) | 按预设提供电脑操作工具、指引和技能 | `ctx.cuaTools` |
| [macOS CUA](cua-macos/README.zh.md) | Swift 原生执行与平台组件准备。 | `ctx.computerUse` |
| [Windows CUA](cua-windows/README.zh.md) | 通过 Windows UI Automation 操作应用与窗口。 | `ctx.computerUse` |
| [`cua-mcp`](cua-mcp/README.zh.md) | 由 `cua-mcp` profile 向外部 agent harness 提供的 Computer Use MCP stdio 服务器 | — |
| [`app-cast`](app-cast/README.zh.md) | 在 Desktop 中预览会话正在操作的窗口 | — |
| [`cua-animations`](cua-animations/README.zh.md) | 在自动电脑操作所操作的窗口上绘制边框和指针 | — |

<a id="related-documentation"></a>
## 相关文档

- [计算机操作](../../docs/subsystems/computer-use.zh.md) — 能力归属和提供方选择。
- [自动电脑操作](cua/README.zh.md)：启用原生 CUA 并使用权限管理功能。
- [实验性包](../experimental/README.zh.md)：第三方 Cua Driver 适配包。

<a id="dev-note"></a>
## 开发备注

无。
