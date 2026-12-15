---
kind: upgrade-guide
description: "Computer Use 将窗口坐标选项 relative 更名为 normalized。"
---

# 将 CUA 坐标选项改为 `normalized`

[English](guide.md) | 中文

## 变更

`mouseMove`、`click`、`drag` 和 `scroll` 及其对应的原始 `cua` 请求不再接受 `relative`。窗口坐标的换算方式不变。`normalized: true` 按窗口宽高的千分比接受 0 到 999 的整数。省略该选项时使用截图像素。

## 迁移

1. 将 CUA 程序、工具参数和已保存示例中的 `relative` 改为 `normalized`，保留原值。例如，用 `win.mouseMove([500, 500], { normalized: true })` 指向窗口中心。
2. 观察窗口后运行修改过的调用，确认目标位置与原来一致。仅在 macOS 上发送带方向的鼠标位移时使用 `moveBy`。
