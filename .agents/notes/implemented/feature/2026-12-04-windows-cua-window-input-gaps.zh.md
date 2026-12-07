# Agent Note: Windows 窗口活动与分动作输入空隙

Status: implemented

[English](2026-12-04-windows-cua-window-input-gaps.md) | 中文

## 问题

其他 Agent 操作窗口，或有人在窗口内点击、滚动，都可能使已有观察失效。另一个独立问题是当前动作能否打断桌面操作：显示窗口、激活应用和发送系统输入的干扰程度不同。

## 决策

Windows 显示窗口时不请求前台激活，因此不要求桌面空闲，输入策略默认为 `off`。它省略输入采样和准入截止时间，保留正常的桌面串行执行；零等待预算则会在队列被占用时直接拒绝。

窗口活动在模型下一次正常调用时形成 system reminder，不打断当前程序。Windows provider 通过已有的 `CuaBackend.windowRead` 回调管理自己的监听器，其共享原生 helper 为已授权的窗口观察记录其他连接的成功派发，以及被动检测到的外部点击、滚轮输入。截图或辅助功能遍历前即开始观察，首次读取失败会撤销观察，刷新失败则保留此前已送达的观察。提醒送达后停用该窗口，直到再次读取或观察方自身的动作重新启用。Host 重新核对缓存授权，历史查询绕过桌面队列。[README](../../../../packages/experimental/cua-windows/README.zh.md#interaction-rules)负责配置和模型可见行为。

存在启用的窗口观察时，Windows 在专用线程上通过 `WH_MOUSE_LL` 回调观察点击和滚轮。它根据事件坐标、前台线程的鼠标捕获和滚轮路由设置识别根 HWND，再匹配所属进程。旧的混合滚轮路由无法明确识别跨进程目标，因此不报告。回调只保留目标、来源和时间，不阻止或改变输入。[鼠标钩子](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelmouseproc)、[事件元数据](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-msllhookstruct)、[滚轮路由](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfow)。

准入使用独立的 Raw Input 接收器，分别保留键盘和全部输入的时间。helper 为 SendInput 和释放事件添加 32 位标记，只有设备句柄为空且标记匹配时才排除，真实设备优先。启动时用一次 `GetLastInputInfo` 初始化两个时钟。由于无法知道这次输入的类型，它会保守地影响两种范围，直到满足所需空闲时长。[Raw Input 注册](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerrawinputdevices)、[设备身份](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-rawinputheader)、[启动时钟](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo)。

原生 `findGap` 立即检查，之后按配置的空闲间隔复查，并在截止时再查一次。排队时间消耗同一份预算。每次尝试在睡眠前释放队列，并在第一个桌面副作用前验证输入与目标。检查延迟时，必须确认截止时已经存在所需空隙。动作开始后，新输入只影响后续动作，取消仍会释放已按住的输入。Windows 的文本输入、粘贴和滚动使用系统输入策略，启动应用可能使其置前，因此使用激活策略。

## 考虑过的替代方案

**Host 固定退避，并报告整机历史输入。** 固定等待无法表达不同的干扰程度，也不能提前找到空隙。桌面时间戳不能证明已观察窗口发生变化。原生分动作准入与单独判断归属的窗口提醒保持两种决策独立。

**每次操作查询 GetLastInputInfo。** 它不能区分键盘与指针输入，也不能识别发送者。SendInput 可以提供事件时间，因此单独查询会话空闲时间无法排除 helper 输入。

**排除所有空设备事件，或忽略 Agent 动作之后紧接着的输入。** 精确式触控板可能没有设备句柄，用户也可能紧接着 Agent 输入。输入法和远程输入可能派生无标记事件，这些事件保守地按外部输入处理。Chromium 的[标记改动](https://github.com/chromium/chromium/commit/aec6b0749859289ed90c653883ad6ba24684c92c)及[后续修订](https://github.com/chromium/chromium/commit/ccbc6cacb39a9849d67be95fba5efd7a68c7fc39)记录了这一限制。

## 结果

输入时钟覆盖当前 Windows 交互会话。无标记自动输入可以延迟派发，应用投递的窗口消息不能证明硬件输入。窗口提醒在投递前推断路由，应用转发或后续钩子可能改变实际接收方。Windows 可能静默移除过慢的低级钩子，输入保护独立于这项可选观察。除真实 SendInput 夹具外，物理键盘、鼠标、精确式触控板、输入法和 RDP 仍需分别验收。可控时钟测试覆盖截止时间与取消，桌面测试覆盖带标记输入、各动作的检测范围、配置覆盖和两种提醒来源。
