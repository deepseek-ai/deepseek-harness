---
kind: upgrade-guide
description: "Computer Use 将窗口坐标选项 relative 更名为 normalized。"
---

# 将 CUA 坐标选项改为 `normalized`

[English](guide.md) | 中文

## 变更

`mouseMove`、`click`、`drag` 和 `scroll` 及其对应的原始 `cua` 请求不再接受 `relative: true`，错误提示会引导你改用 `normalized`。`relative: false` 和省略该选项的效果仍然相同。`normalized: true` 按窗口宽高的千分比接受 0 到 999 的整数。省略该选项时使用截图像素。

## 迁移

1. 将 CUA 程序、工具参数和已保存示例中的 `relative: true` 改为 `normalized: true`，删除 `relative: false`。例如，用 `win.mouseMove([500, 500], { normalized: true })` 指向窗口中心。
2. 观察窗口后运行修改过的调用，确认目标位置与原来一致。仅在发送鼠标位移时使用 `moveBy`。
