---
description: "发现 Windows 应用、管理应用授权，并观察或操作明确选择的窗口。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-windows

[English](README.md) | 中文

## 概述

通过共享的 [Computer Use API](../cua/README.zh.md) 发现 Windows 应用、获取授权，然后观察和操作应用窗口。模拟键盘和鼠标输入已可用，支持文本输入、粘贴、按键、独立按下与抬起事件、鼠标移动、点击、滚动和拖拽。选择应用、选择窗口、读取辅助功能树和前台激活是彼此独立的动作。本页说明 Windows 平台的接口语义与安全交互规范。

## 目录

- [运行条件与配置](#setup)
- [接口语义](#interface-semantics)
- [交互规范](#interaction-rules)
- [npm 发布与失败恢复](#npm-release)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="setup"></a>
## 运行条件与配置

通过预设的 [`tool-cua` 条目](../tool-cua/README.zh.md#use-this-package)选择 `cua` 或 `cua_run_code`。在 Web 和 Desktop 中，插件页的电脑操作总开关控制所有预设。

Windows x64 的 Desktop 和 npm 安装包在 `native/bin/win-x64` 下自带 helper。在原生 Windows 上，[源码构建](../../../docs/development.zh.md#cua-helper-build)通过 PATH 中的 .NET 10 SDK 为当前主机架构生成自带运行时的 helper。在仓库根目录运行 `pnpm run build:native-cua` 可单独重建 helper。激活时读取 `native/.build/prepared/<arch>/selection.json`，不运行 `dotnet`。

`helperPath` 可指定现有 exe 的绝对路径来覆盖构建选择，例如在已安装的 Windows ARM64 Host 上指向 ARM64 构建产物。包内命令 `pnpm run build:native:x64` 和 `pnpm run build:native:arm64` 将产物写入 `native/bin`，不改变本地构建选择。使用独立 win-x64 ZIP 时，需要完整解压，并将 `helperPath` 指向其中的 exe。使用 `build:native` 生成的 `native/bin/local` 产物时，需要匹配的 Windows .NET 运行时，并显式配置 `helperPath`。

在原生 Windows 上，`helperPath` 只指定自动电脑操作的辅助程序。如果本包中有与 Host 架构匹配的采集程序，[app-cast](../app-cast/README.zh.md) 仍可用它预览窗口。

共享服务在接受连接前加入命名的 kill-on-close Job，该 Job 的最后一个句柄关闭时 Windows 结束服务，指向安装目录外的 `helperPath` 同样适用。启动服务的 `--serve` 连接器以显式 breakaway 在自身的子进程 Job 之外启动服务。Windows 上的 Host 进程在启动连接器时得到一个句柄，并持有到进程退出或被终止，因此在所有此类 Host 退出后，最后一个剩余句柄关闭会结束服务。WSL 中的 Host 无法持有 Windows 句柄，由它的连接器持有到连接器退出。没有连接的服务也会在 `connectTimeoutMs` 后退出。

提供方仍接受 `buildTimeoutMs` 以兼容旧配置，但该字段不再生效。`connectTimeoutMs` 默认 600000，`pollIntervalMs` 默认 25。辅助功能树默认最多读取 2000 个节点、深度 25。一次读取可传入 `maxElements` 和 `maxDepth`。组合包仅在原生 Windows 上加载此提供方。在 WSL 的源码仓库中显式配置提供方时，请指定 `helperPath`；`windowsPowerShellPath` 默认是 `powershell.exe`。WSL 缓存只复制 exe，多文件发布目录不能直接从该缓存启动。

<a id="interface-semantics"></a>
## 接口语义

### 应用发现

`cua.listApps()` 从当前 Windows 会话中符合条件的可见顶层窗口聚合应用。名称搜索和空查询的 `cua.findApps` 返回通过 AppsFolder 枚举的 StartApps 目录中的已安装应用。窗口观察用于补充这些目录条目的运行状态和已知可执行文件路径。目录可能不完整；找不到应用时，可以询问用户其位置。

发现结果包含 `id`、`identity: null` 和 `isRunning`；`listApps` 使用 `name`，`findApps` 使用 `displayName`。窗口 ID 依次取其显式 AUMID、打包应用的进程 AUMID、可执行文件路径。只有完全相同的 ID 字符串才合并，比较区分大小写。将返回的 ID 原样传给 `cua.getApp`，也可以传入现有 `.exe` 文件的绝对路径。Shell 名称、进程名和可执行文件元数据提供显示名称；显示名称不决定身份。

`listApps` 结果中的 `isRunning` 为 `true`。在 `findApps` 结果中，`isRunning` 表示存在关联窗口；目录中的应用没有窗口时返回 `false`。无法访问的窗口或进程会被忽略。应用目录读取失败时，按名称或空查询调用的 `findApps` 请求失败。`listApps` 和显式路径选择不读取应用目录。`cua.getState().apps` 来自 `listApps()`。

`cua.findApps(query)` 对显示名称、ID 和已知可执行文件路径做不区分大小写的字面子串匹配，或直接检查 `.exe` 绝对路径。`""` 和 `null` 返回目录中的全部应用。非空查询须包含非空白字符，并受 `maxAppMatches` 限制，默认 20；匹配过多时返回 `AMBIGUOUS_APP`。响应大小和时间限制适用于所有查询。

### 应用与窗口选择

在当前会话中首次选择尚未保存决定的应用时，审批窗口提供“拒绝”和“允许”（主按钮）；如果当前 profile 可以保存决定，窗口还会显示“记住对此应用的选择”复选框。未勾选时，“允许”仅在当前会话生效，“拒绝”仅拒绝本次请求；勾选后，“允许”或“拒绝”会保存为同一 profile 下跨会话生效的“始终允许”或“始终拒绝”规则，直到用户在自动电脑操作插件页点击“再次询问”清除。在审批详情区按 Enter 会按当前复选框状态执行允许。

应用授权依据选择时读到的[权限属性](#permission-attributes)。拥有共同属性的不同版本和副本可以共享授权，不区分可执行文件位置或签名。权限判等不合并发现 ID、不改变启动目标，也不关联额外窗口。启动器与实际运行程序可以共享授权，同时保留各自的原生应用对象。

审批卡片和权限列表使用共用的自动电脑操作界面和文案，展示应用名称与图标。helper 对打包应用读取 Shell 图标，其他应用读取可执行文件图标；图标无法读取时使用系统通用可执行文件图标，目标已不存在时不提供图标。在同一会话内复用应用授权时，保留已保存的名称和图标查询目标。只有明确选择“始终允许”才保存跨会话授权，已有会话授权不会升级。选择可执行文件路径时保留该启动目标，即使它与其他副本共享授权。

- `cua.getApp(id)` 请求应用授权，成功后返回 App。它不读取辅助功能树，也不激活应用。尚未运行的应用在授权后通过 Explorer 启动。
- `app.getWindows()` 读取应用当前的窗口列表。一个应用可以跨多个进程拥有多个窗口。已接纳的 HWND 在有效期间保留在列表中，包括隐藏窗口。
- `app.getWindow(windowId)` 返回 Window 对象，不读取辅助功能树。窗口 ID 是提供方返回的不透明字符串，请原样传递。Windows 在首次接纳时检查应用关联，之后在 HWND 有效期间信任该句柄；后续观察和输入不比较目标 PID、进程启动时间或应用身份。
- `window.getAccessibilityTree()` 显式读取辅助功能树。元素 ID 属于当前观察；读取同一 App 的另一个窗口会替换门面当前使用的快照。不要跨窗口混用元素或快照。
- 读取期间消失的元素（例如仍在渲染的网页）显示为缩进的 `[One child could not be read.]` 行，不带元素 ID；无法继续枚举的子项列表以 `[Child list incomplete.]` 结尾。此时原始 `getState` 结果设置 `hasUnreadableElements: true`，其余行仍可使用。缺失内容请通过截图查看。只有窗口根元素消失时，读取才以 `STALE_SNAPSHOT` 失败。
- 连续读取同一窗口时传入 `showDiff: true`，可查看 UI Automation 的结构、属性和文本通知。首次读取、取消读取后的下一次观察、更换窗口或读取选项、树被截断、树中有未能读到的元素时，返回本次读到的树。Windows 提供方配置 `maxDiffNotifications` 限制两次读取之间的通知条数，默认 50 条，相同事件类型和 RuntimeId 只计一次。超过条数上限，或非空摘要的 UTF-8 字节数达到当前树的大小时，首行显示 `Diff too large. Showing the current tree instead.`，下一行起返回本次读取范围内的树。能定位到当前元素的通知会附上元素信息，删除通知可能带有旧元素的 ID。控件可能漏报变化，也可能只报告整个容器。省略该参数或传 `false` 可读取当前树并停止监听。关闭连接时，退订仍在 UIA 线程上排队也能收到关闭应答。退订抛错时，helper 记录一次诊断。
- 通过 `getActionSchema(action)` 查询动作的参数 JSON Schema。
- `window.getScreenshot()` 截取明确指定的窗口，不读取或替换辅助功能树。辅助功能读取失败时，截图仍可能可用。截图会裁掉不可见的窗口缩放边框所占的填充区域，返回的宽高与裁剪后的 PNG 一致。
- `app.launch()` 请求启动应用的新实例，等待所选应用的 HWND 集合变化或启动等待时限到达。单例程序可能仅激活已有实例，启动的实例也可能归属于另一个应用 ID。
- `app.activate()` 会还原最小化窗口或显示已识别的隐藏窗口，并请求一次前台焦点。激活可能切换虚拟桌面。通过输入空隙检查后，辅助程序最多等待 100 毫秒，确认目标窗口可见且位于前台后就提前返回。等待到期也会正常返回。后续系统输入会重新检查前台窗口，可能返回 `FOREGROUND_REQUIRED`。窗口被禁用或显示请求被拒绝时返回 `FOREGROUND_DENIED`。
- `app.show()` 恢复默认窗口而不请求激活。`window.show()` 恢复指定窗口。没有默认窗口时返回 `WINDOW_NOT_FOUND`，无法唯一确定默认窗口时返回 `AMBIGUOUS_WINDOW`。

<a id="permission-attributes"></a>
### 权限属性

选择应用时，向共享[授权匹配器](../cua/README.zh.md#permission-controls)提供现有授权摘要和可选的 AUMID、可执行文件路径。窗口、打包应用和 Shell 解析的 AUMID 放在同一种属性集合中，比较区分大小写；可执行文件路径放在另一种集合中，比较不区分大小写。空值或不可用值不参与匹配。名称、图标、发布者签名、安装目录和进程祖先均不参与。

可选的 [Shell 解析器](native/entry/ApplicationResolver.cs)在 STA 线程查询所选可执行文件路径的注册快捷方式和所选应用的窗口。它使用未公开的 Windows 8+ 接口，接口可能不可用；查询失败不提供属性值，其他属性仍可使用。应用枚举和窗口归属不调用它。不维护产品特判名单。

这些属性用于权限分组，不认证发布者。声明了已授权 AUMID 的应用可以共享该授权。没有共同属性时仍需分别授权。参见[升级指南](../../../docs/upgrade-guide/v0.2.3-alpha.2/windows-cua-identities/guide.zh.md)。

<a id="interaction-rules"></a>
## 交互规范

对于启用了输入策略的动作，Windows helper 检查是否存在足够长的输入空隙；仍有近期输入时，按该间隔复查，并在截止时再检查一次。helper 取得桌面队列后检查输入空隙，通过后持有队列直到目标校验和派发结束；等待重试前释放队列。等待 Host 答复 `prepare` 帧（对应 `cua/operation-prepare`）的请求在等待期间同样释放队列；等待结束后重新取得队列，再次检查输入空隙并校验目标，然后才派发。各策略可以通过 Cordis 独立配置：

```yaml
inputGap:
  show: off
  activate:       { quietForMs: 1000, maxWaitMs: 4000, events: keyboard }
  useSystemInput: { quietForMs: 500,  maxWaitMs: 1000, events: all }
```

`show: off` 跳过输入采样和输入空隙的截止时间，仍保留正常的桌面串行执行、授权、目标校验和取消。将 `show` 设置为策略对象会启用检查，未指定的字段默认为空闲 500 毫秒、等待 2000 毫秒和 `keyboard` 事件。`events` 接受 `keyboard` 或 `all`，两个时间字段都是正整数毫秒。单独覆盖字段时，其他字段保留默认值。Windows 的 `typeText`、`paste` 和 `scroll` 始终发送系统输入，使用 `useSystemInput` 策略。启动应用可能使其置前，因此使用 `activate` 策略。读取、普通后台输入和显式释放不检查空隙。已准入的拖动继续到终点，取消任务仍会释放输入。

`USER_ACTIVE` 表示最后一次检查仍有近期输入；`DESKTOP_QUEUE_TIMEOUT` 表示截止前未能取得桌面队列；`INPUT_GAP_TIMEOUT` 表示检查发生延迟，无法确认截止时已有空隙。三者均在本次动作的第一个桌面副作用前返回工具错误，依赖该动作的输入必须停止。后续动作重新检查，关闭窗口监视时也一样。

读取授权窗口的辅助功能树或截图时，监视从采样开始，读取成功后生效。向窗口派发动作也会开启或续期监视，默认 30 秒。第一次命中该窗口的外部按键、鼠标按下、滚轮或其他 Agent 的派发会消耗本次监视。下一次模型请求前，Host 核对授权，把命中按来源合并成一条提醒，每种来源下的窗口按编号排序并去重。已命中的提醒可以跨回合保留到提取，断开连接会清除。`recentActivityWindowMs` 接受正整数毫秒或 `"off"`；关闭监视不影响输入让路。[WindowInputMonitor.cs](native/entry/WindowInputMonitor.cs) 负责外部按键、鼠标按下与滚轮输入的窗口归属。

要测试智能体受到打扰时的反应，请在 Windows 提供方[设置 `simulateUserInput: true`](../cua/README.zh.md#simulate-user-input)。

1. 选择操作前先检查 `cua.getCapabilities()`。Windows 的辅助功能和键盘输入仅支持窗口作用域；截图和指针操作也必须使用 Window 对象。
2. 使用元素 ID 前先读取辅助功能树。绝对指针坐标采用最近一次返回的截图像素，以该窗口为原点。`normalized: true` 在相应的 AX 观察或截图之后使用 0 到 999 的整数千分比坐标。窗口尺寸变化后重新截图。向窗口投递 `moveBy` 时，位移以物理像素为单位。投递鼠标消息前，按接收窗口 DPI 与其所在显示器 DPI 的比值换算客户区坐标。每次移动从客户区中心开始，横纵坐标超出范围时分别截到最近的边界像素。重复发送相同位移时落点相同，桌面指针保持不动。显式传入 `useSystemInput: true` 时，`moveBy` 将 `[dx, dy]` 直接传给 `SendInput`。目标窗口必须位于前台，指针可以在窗口外或其他窗口上。Windows 将移动事件交给捕获鼠标的窗口。没有窗口捕获鼠标时，由指针下方的窗口接收。鼠标速度和加速设置可能影响实际距离。系统输入的 `systemPointerMoved` 表示 Windows 是否接收了非零位移，即使应用锁定了光标也可能返回 `true`。
3. `pressKey`、`click` 和 `drag` 都接受 `ctrl`（别名 `control`）、`alt` 和 `shift`。只有 `click` 和 `drag` 接受 `win`。使用 `useSystemInput: true` 时，键盘和指针输入要求目标窗口位于前台；解释必要的焦点切换，显式激活应用或让用户聚焦目标窗口，再重新观察。省略或传 false 则通过窗口消息投递，不改变前台。不要假定选择 App 或 Window 会改变焦点。
4. 向窗口投递 `mouseMove` 时，`dispatched: true` 表示 helper 已找到接收窗口并调用 `PostMessage`。只有投递成功才更新记录的鼠标位置。继续操作前先观察结果。窗口变化、快照过期、超时或取消后，不要盲目重放输入，也不要自动切换目标窗口。
5. 用户拒绝或撤销授权后，应停止访问该应用。重新连接后需要重新选择应用以取得新句柄。

自动电脑操作插件详情页的「允许请求使用系统鼠标和键盘」默认开启。模型可以按[当前 profile 的授权策略](../cua/README.zh.md#permission-controls)请求系统输入。关闭后仍可使用后台窗口消息。

`useSystemInput` 为一次 `mouseMove`、`toggleMouse`（`down`）、`click`、`drag`、`pressKey` 或 `sendKeyEvent` 选择投递方式。省略或传 false 通过窗口消息投递给所选窗口，不改变前台。传 true 使用系统键盘和鼠标队列，要求目标窗口位于前台。绝对移动、按下鼠标键、点击和拖动还会检查指针命中的窗口。

`win.toggleMouse(button, direction)` 在当前指针位置发送一次鼠标按键事件。`down` 选择投递方式：`useSystemInput: true` 要求所选窗口位于前台且指针命中该窗口，省略或传 false 则投递窗口消息。`up` 沿用按下时的投递方式，松开已按住的系统鼠标按键时不切换焦点也不移动指针，并通过原 Window 对象松开。

<a id="npm-release"></a>
## npm 发布与失败恢复

发布 npm 包时，Windows 打包机还会一并把 `win32-x64` [app-cast](../app-cast/README.zh.md) helper 构建进同一 `native/bin/win-x64` 载荷目录，使用 Authenticode 为两个 helper 签名并验证发布证书和时间戳。执行任何 npm 命令前，发布器要求 `publish-order.txt` 中恰好有一个 `@deepseek-ai/dsh-cua-windows` 包。发布器检查包内清单的提交号与发布检出一致、签名状态为 Authenticode，并按清单逐一核对 `native/bin/win-x64` 下的全部文件（包括内置的 app-cast helper、许可证和构建记录）。其他原生产物目录会被拒绝。

在 **Release publish (dsh)** 中，留空 `cua_windows_run_id` 会查找近 14 天内由同一提交和相同 .NET SDK 版本构建的已签名 win-x64 ZIP。找到后跳过依赖安装、编译和签名，找不到则重新构建。要指定某份 ZIP，请填写打包摘要中原始构建的 run ID。指定的产物不可用或不匹配时，发布流程会停止。手动打包和内部发布生成的未签名 ZIP 不能复用。

npm 发布在上传部分包后失败时，只重跑 **Publish to npm**，复用原始 `dsh-npm-tarballs`（保留 7 天）。如果必须重新打包，同时指定原始构建的 `cua_windows_run_id` 和 `cua_macos_run_id`。重新签名会改变时间戳和包的哈希值。原产物不可用或已发布版本的字节不一致时，应停止重试。

<a id="model-experience"></a>
## 模型体验

### 明确指定应用与窗口的操作

#### 模型看到什么

程序可以读取应用和窗口标识、观察结果及动作结果。仅执行选择操作不会提供辅助功能树。程序成功后，提醒会列出仍按住的键和鼠标按钮、所属窗口和桌面输入方式。一条连接持有按键或鼠标按钮时，其他连接仍可使用不同的键或按钮。程序出错、取消或重置时，helper 按键盘和鼠标的按下顺序，从后往前尝试发送松开事件。应用实际处理事件的顺序可能不同。窗口按下消息入队后，helper 才记录按下状态。清理时，helper 向原控件发送松开消息。控件已销毁或消息未入队时，helper 会清除记录，提醒中不会列出这次松开。系统输入仍向桌面发送松开事件。断连时，helper 会在关闭时限内最后尝试一次。失败或超时后，它会静默丢弃这条连接的持有记录。

##### 窗口近期活动

```markdown
<system-reminder>
A user or an automated program interacted with windows 7 and 8.
Another agent interacted with window 7.
Recheck any listed window before relying on an earlier observation.
</system-reminder>
```

#### Token 影响

程序可以在内存中处理返回的树和截图。需要展示时，把选定的文字或图片传给 `inspect(...values)`。

#### KV 缓存影响

传给 `inspect` 的结果会追加到模型历史。在程序中保留 App、Window 或观察结果时，已有提示词前缀保持不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 已安装的包仅自带 win-x64 helper。在 Windows ARM64 上，将 `helperPath` 指向[匹配架构的构建产物](#setup)。
- `scroll` 通过系统指针发送滚轮输入，没有窗口消息路径，也不接受 `useSystemInput` 选项。滚动不会单独申请系统输入授权。
- 后台输入（`useSystemInput` 省略或为 false）的键盘不支持 UWP 应用，因为无法附加其输入线程；鼠标不支持启用 mouse-in-pointer 的 UI 框架（UWP、WPF、WinUI），Chromium 系应用已知可用。按住修饰键和多键组合依赖窗口消息投递，可能不可靠。
- 窗口处于跨多个显示器的临界状态时，投递窗口消息的鼠标位置可能计算不正确。
- 拖拽只检查起点处最上层的窗口。若其他应用遮住路径或终点，即使目标仍在前台，也可能把内容拖到其他应用。
- 持有提醒和清理只依据 helper 自己派发的输入。如果你也按住同一个键或按钮，helper 之后发送的 up 可能打断你的按压。
- Windows 通过桌面派发输入。焦点变化或原窗口关闭后，确认释放表示桌面接受了 up，原窗口可能收不到该事件。释放时直接发送保存的 up 事件，无需检查当前前台窗口或锁屏状态。显式 up 返回 `foregroundChanged: null`。若 Windows 在处理显式清理请求时拒绝 up，本任务不能继续使用 CUA。请先检查桌面，再开始新任务。
- 清理完整动作内的临时输入时，helper 不检查每个按键或鼠标按钮的释放结果。操作失败后如有按键或按钮仍处于按下状态，请先手动释放。
- 重新构建前请先关闭使用同一输出目录的 Host，避免文件被占用。
- Windows 握手要求 `maxClickHoldMs` 为正整数。设为 0 会使连接以 `INVALID_CONFIG` 失败，连普通点击和状态查询也不可用。
- 不支持应用级辅助功能；读取树前必须明确选择窗口。
- 如果启动后 `getWindows()` 仍为空，请让用户打开所需窗口。
- UI Automation 逐个兄弟节点枚举子项。元素消失后，Windows 可能拒绝越过它继续枚举，因此它之后的兄弟节点会被 `[Child list incomplete.]` 取代，直到重新读取。

<a id="dev-note"></a>
### 开发备注

无。
