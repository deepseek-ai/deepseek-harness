---
kind: upgrade-guide
description: "macOS Computer Use 在原桌面显示其他桌面的窗口，activate 只在实际发出请求时报告已派发，辅助功能未暴露的其他桌面窗口读树返回 WINDOW_ON_OTHER_SPACE。"
---

# macOS Computer Use 处理其他桌面的窗口

[English](guide.md) | 中文

## 变更

在 v0.2.3-alpha.3 中，macOS helper 把其他桌面（Space）上的窗口当作不存在的窗口或当前桌面的窗口处理：

- 对其他桌面上已显示的窗口，`window.show()` 可能返回 `WINDOW_UNAVAILABLE`；应用在其他桌面仍有窗口时，`app.show()` 可能请求重开应用。
- 应用已在前台时，`app.activate()` 仍返回 `dispatched: true`，并且可能在桌面切换完成前返回。
- 对辅助功能未暴露的其他桌面窗口，`getAccessibilityTree()` 返回空树。

现在 helper 的行为如下，`show()` 和 `activate()` 的签名与结果字段不变：

- `show()` 保持当前桌面不变。其他桌面上已显示的窗口返回 `dispatched: false`。隐藏的应用会取消隐藏，最小化的窗口在其所在桌面还原。无法确认窗口状态或无法确认键盘焦点已归还时，`show()` 返回 `BACKGROUND_RESTORE_UNAVAILABLE`；已关闭的窗口返回 `WINDOW_UNAVAILABLE`。`app.show()` 优先选择当前桌面的窗口。
- 开启台前调度时，只有辅助功能确认了窗口的完整尺寸，其他桌面上的窗口才算已显示。否则 `show()` 把它当作侧栏窗口，把该显示器切到窗口所在桌面、展开窗口后再切回。用户会看到这次往返。这一步需要本会话的系统输入授权；未获授权时 `show()` 以 `SYSTEM_INPUT_*` 错误码失败，例如 `SYSTEM_INPUT_DENIED`，配置禁止系统输入时为 `SYSTEM_INPUT_UNAVAILABLE`。
- 应用已在前台时，`app.activate()` 返回 `dispatched: false`。它会在有限时间内等待前台和可能发生的桌面切换稳定；显示器可能停留在被激活应用所在的桌面。
- 对上述窗口，`getAccessibilityTree()` 返回 `WINDOW_ON_OTHER_SPACE`。
- 坐标 `mouseMove` 不在该应用任何窗口内时返回 `HOVER_UNAVAILABLE`，不再返回 `NATIVE_ERROR`。对其他桌面上的窗口，`FOREGROUND_REQUIRED` 建议改用当前桌面的窗口或请用户切换桌面，不再建议 `app.activate()` 或 `AXRaise`。

## 迁移

1. 把 `app.activate()` 返回的 `dispatched` 理解为“已发出激活请求”。窗口输入前，读取 `app.getWindows()` 中的 `onCurrentSpace` 或重新读取辅助功能树。
2. 原先接受 `getAccessibilityTree()` 返回空树的代码，需要处理 `WINDOW_ON_OTHER_SPACE`：查看窗口截图并核验每次坐标输入的效果，或请用户切换桌面。
3. `show()` 返回 `SYSTEM_INPUT_*` 错误码或 `BACKGROUND_RESTORE_UNAVAILABLE` 时，报告错误并检查窗口，不要重复同一调用。
4. 对 `onCurrentSpace` 为 false 的窗口收到 `FOREGROUND_REQUIRED` 时，按消息处理，不要激活应用。
5. 验证方法：把测试应用的一个窗口移到其他桌面，对它调用 `window.show()`。调用返回 `dispatched: false`，当前桌面保持不变。
