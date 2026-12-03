---
kind: upgrade-guide
description: "macOS Computer Use 把所选窗口内被遮挡点上的系统指针输入报告为 WINDOW_OBSCURED，不再报告为 FOREGROUND_REQUIRED。"
---

# macOS Computer Use 报告被遮挡的指针目标

[English](guide.md) | 中文

## 变更

在 v0.2.3-alpha.3 中，只要系统指针输入没有落到所选窗口，macOS helper 就返回 `FOREGROUND_REQUIRED`，目标点被程序坞或其他窗口遮挡时也是如此。激活应用无法露出程序坞下方的点，所以先激活再重试的调用方会再次收到同一个错误。

现在，对于带 `useSystemInput: true` 的 `click`、`mouseMove` 和 `drag`，以及两种路线的 `toggleMouse`，helper 会区分两种情况：

- `FOREGROUND_REQUIRED`：所选应用不在前台，或指针位于所选窗口之外。
- `WINDOW_OBSCURED`：所选应用在前台，目标点也在所选窗口内，但该点的指针被其他窗口接收。消息会指明这个窗口是程序坞、位于应用窗口之上的窗口、其他应用的窗口，还是所选应用的另一个窗口；用窗口宽高的千分比报告所选窗口被遮挡的部分；并给出适用于被拒绝输入的替代做法。

Windows 原本就对被遮挡的目标点使用 `WINDOW_OBSCURED`。面向模型的 Computer Use 说明写明，收到 `WINDOW_OBSCURED` 后不能原样重试。

## 迁移

1. 凡是按 Computer Use 错误码分支的代码，都要处理来自 macOS 的 `WINDOW_OBSCURED`，例如在 `cua_run_code` 程序中捕获的 `NativeError`。不要用 `app.activate()` 后原样重试来应对它。
2. 按消息中的替代做法处理：
   - 改选报告区域之外的点；
   - 使用 `app.invoke(id)` 等已公开的无障碍动作；
   - 对于 `click`、`mouseMove` 或 `drag`，去掉 `useSystemInput` 后重新调用；
   - 对于 `toggleMouse`，先用带 `useSystemInput: true` 的 `mouseMove` 把指针移出该区域。
3. 只在收到 `FOREGROUND_REQUIRED` 时才用激活应对。
4. 验证方法：把所选应用的一个窗口放到常驻程序坞下方，对被遮挡的点调用带 `useSystemInput: true` 的 `click`。调用返回带遮挡区域的 `WINDOW_OBSCURED`；同一个 `click` 去掉 `useSystemInput` 后能送达窗口。
