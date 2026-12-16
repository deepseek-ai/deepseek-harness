# Agent Note: System-input approval activates the Desktop application through the CUA native helper

Status: implemented

[English](2026-12-16-cua-desktop-activation-via-helper.md) | 中文

## Problem

会话首次请求显式系统输入时要向用户征求授权，但 Agent 通常刚把目标应用带到前台，承载授权提问的 Desktop 窗口因此被挡在后面。用户必须切回来才能看到提问，而从未聚焦的窗口作答又容易让后续输入误入目标应用。

Desktop 外壳本身也不适合承担前台切换。它的 Electron 主进程在 macOS 上无法可靠取得前台（非活动应用的激活受系统限制），在 Windows 上受 `SetForegroundWindow` 前台锁约束；它也无法使用原生 helper 在每次前台切换前执行的输入空隙策略。

## Decision

### helper 激活承载宿主的应用

当宿主运行在 Desktop 外壳内时，`SystemInputControl` 在 `userQuestions.ask` 之前通过该 Agent 的 CUA 连接发送仅原生请求 `activateOwner { pid }`。pid 是宿主的父进程（`process.ppid`），也就是 Desktop 外壳启动时作为其 Electron 主进程的进程。该请求不携带模型可见参数，且仅在 `process.versions.electron` 存在时发出，因此 CLI、Web 和 WSL 宿主永远不会请求。

整个前台切换由 helper 负责。准入阶段使用配置的 `inputGap.activate` 策略，用户正在输入时与目标 `activate` 一样延后或跳过激活；`USER_ACTIVE`、`INPUT_GAP_TIMEOUT` 和 `DESKTOP_QUEUE_TIMEOUT` 属于正常的跳过，授权提问照常发出。已在前台的应用保持不变。否则 helper 执行一次普通的应用激活：

| 平台 | 激活方式 | 前台被拒绝时 |
|---|---|---|
| macOS | `NSRunningApplication.activate`；缺失窗口由应用的 `activate` 处理器显示或重建 | 返回 `{ activated: false }` |
| Windows | 恢复最上层的合格窗口，再调用 `SetForegroundWindow` | 返回 `{ activated: false }` |

其他 helper 错误照常传播并终止授权，与原生连接损坏会终止操作本身一致。

### 不新增 Host ↔ Main 控制通道

Desktop Host 不提供 `ctx.desktopWindow` 服务，Electron 主进程也不处理聚焦请求通道。Desktop 应用不会为系统输入授权自行置前；`focusPrimaryWindow` 仍只属于窗口、托盘、协议和恢复等既有动作。

隐式准备请求 `activateOwner` 与授权后的 `activate` 不触发 `cua/operation-submit`；监听器仍然只看到 Agent 提交的操作。

## Alternatives considered

**Host ↔ Electron Main `desktop-window` IPC 通道与 `ctx.desktopWindow`。** 这是本分支最初的设计：带过期时间的 `isFocused`/`focus`/`cancel` 请求-应答通道、app-boot 接口以及 Electron 侧置前。它落选是因为仅为一个消费者增加了 Desktop 专属服务和跨进程协议，在 helper 之外重新实现输入空隙时序与过期请求处理，并且仍然让 Electron 主进程在 helper 已能绕开的同一平台限制下争取前台。

**宿主通过新的原生插件自行激活应用。** 这需要第二个带 Accessibility 权限的受信任组件和相同的激活逻辑，重复 helper 的权限与稳定化行为。

**把 Desktop 当作普通 CUA 目标应用激活。** helper 的 `activate` 需要经应用选择与授权解析出的应用句柄；宿主不是目标应用，没有句柄，也不应出现在应用授权界面中。

**先单独请求输入空隙，再请求激活宿主。** 两个请求之间用户输入可能到达，并且会保留第二个仅有一个消费者的原生操作；把激活并入一次准入请求消除了这个竞态。

## Consequences

现在所有前台切换都来自同一个受信任执行者并遵循同一套激活策略，Desktop 应用对 computer-use 层保持普通应用身份。helper 复用已有的空隙配置和会话锁定检查，两个平台上的激活都是一次普通调用。

代价是 Desktop 窗口自身的显示/重建逻辑不再被调用，macOS 上激活也不会恢复最小化窗口（Windows 与其普通激活一样恢复窗口）。被“关闭到后台”隐藏的窗口在 Windows 上无法由 helper 显示，因为 Electron 没有对应事件，隐藏窗口下的授权因此要等用户从托盘重新打开应用。macOS 上激活无窗口的应用会触发外壳的 `activate` 处理器，由它显示或重建窗口。

验证由 CUA 提供方生命周期测试（`activateOwner`、授权提问与授权后目标 `activate` 的顺序，以及跳过与失败码）、原生 schema 准入测试、Swift 输入空隙与协议测试、Windows 活动与协议检查以及 CUA 录制会话快照承担。
