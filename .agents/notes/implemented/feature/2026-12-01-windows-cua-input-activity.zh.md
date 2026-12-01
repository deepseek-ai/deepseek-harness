# Agent Note: Windows 桌面输入与 CUA 窗口活动

Status: implemented

[English](2026-12-01-windows-cua-input-activity.md) | 中文

## 问题

另一个 Agent 操作同一窗口后，之前的截图可能已经过时。Agent 发送系统输入还可能打断正在其他应用里工作的用户。这两种情况需要分别判断。

## 决策

Windows 共享 helper 知道哪个连接派发了动作，也知道接收动作的窗口句柄和进程。它为已经读取窗口的连接保留最近一次由其他连接成功派发的动作。Host 在下一次模型调用前核对已有授权和读取凭据，再报告对应窗口。桌面输入只归到当前 Windows 会话。

helper 在独立线程上创建只接收消息的窗口，注册当前会话的键盘和鼠标 Raw Input。它给自己发送的按键、指针事件和释放事件加上 32 位标记。接收方只检查设备句柄、事件类型和来源标记，只保留最近一次输入的时间。事件带有设备句柄时，即使标记恰好相同，也按用户输入处理。辅助输入软件同样可以触发让路。[Raw Input 注册](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerrawinputdevices)，[RAWINPUTHEADER 的设备字段](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-rawinputheader)

动作第一次改变桌面前，helper 若检测到近期输入，就拒绝派发并释放队列。Host 在应用锁和剪贴板锁外等待一次，之后重查授权，再由 helper 重新解析目标。等待可以取消。用户仍在操作就返回带错误码的失败。此时尚未写剪贴板、切换前台或发送输入。其他连接在等待期间可以读取界面或松开按键。[时限与提醒配置](../../../../packages/experimental/cua-windows/README.zh.md#interaction-rules)

## 考虑过的替代方案

**每次动作只查会话空闲时间。** Windows 接受 SendInput 提供的事件时间。helper 只在启动时用 GetLastInputInfo 补上注册前的活动。由于无法追溯这条输入的来源，历史提醒只说明这台电脑上发生过输入。[GetLastInputInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo)

**排除所有设备句柄为空的事件，或忽略 Agent 动作之后一段时间内的输入。** 精确式触控板的设备句柄可能为空，用户也可能紧接着 Agent 按键。Chromium 曾为远程输入加标记，后来因输入法和远程触控会额外生成无标记事件而扩大过滤范围。CUA 对这些输入也会让路。[加入标记的改动](https://github.com/chromium/chromium/commit/aec6b0749859289ed90c653883ad6ba24684c92c)，[后续修订](https://github.com/chromium/chromium/commit/ccbc6cacb39a9849d67be95fba5efd7a68c7fc39)

## 结果

输入时间只覆盖当前交互式 Windows 会话。其他软件发出的无标记事件也可能引发等待。应用向自己的窗口投递消息不能证明用户动过键鼠。来源标记用于区分 helper 的输入。在 Windows 桌面上，需要分别验证按键、Unicode 文本、移动和点击的标记是否保留，再验证这些动作后紧接着发生的真实设备输入。
