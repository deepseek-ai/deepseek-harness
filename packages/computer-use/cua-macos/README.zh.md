---
description: "通过按应用和窗口限定的对象，观察和操作原生 macOS 应用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-macos

[English](README.md) | 中文

## 概述

检查 macOS 权限，选择运行中的应用和窗口，读取辅助功能树，从选定窗口截图并发送输入。默认情况下，标准、创造和极简模式通过 `cua_run_code` 使用保留对象。PTC 使用已有运行时。内置聊天预设不提供 CUA 工具。Swift 辅助进程直接使用 macOS 框架，并改写选取的 MIT 许可 Cua Driver 行为。[共享 CUA 包](../cua/README.zh.md)负责工具注册和专用运行时；本提供方负责原生操作。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

helper 为授权提示和已授权应用列表提供 64 像素 PNG 图标。安装项没有可读取的图标时使用系统通用应用图标，已保存的目标不存在时不提供图标。读取图标不会启动应用或检查窗口，图标不决定可复用授权。

helper 通过 LaunchServices 作为独立应用运行，正式版为 `DSH Computer Use.app`，源码开发版为 `DSH Computer Use Dev.app`。辅助功能和屏幕录制权限属于此应用。授权引导使用启动时记录的责任应用 bundle URL、标识、文件名和系统图标；系统归属信息不可用时使用独立 helper 自身的 bundle。拖动和 Finder 选择通过应用发现模块读取磁盘上当前的 bundle 标识及可执行文件。页面和引导框统一显示应用的 `.app` 文件名。其他构建更新 `current.json` 后，已有连接仍指向正在运行的应用版本。 helper 嵌套在其他 `.app` 中时，会从经过校验的独立副本启动，存放与校验规则见[原生构建与服务](native/README.zh.md#build-and-service)。

权限请求打开对应隐私设置页和原生悬浮引导框。引导框首次选择面积最大的设置窗口，随后按窗口 ID 跟随。它使用普通窗口层级，紧邻所选窗口上方排列，使认证弹窗保持在其上方。引导框优先显示在设置窗口外的下方，其次尝试上方和两侧。四周空间不足时，引导框靠上显示，留出列表底部的操作按钮。定位读取窗口边界，不申请辅助功能权限。引导框等到识别出设置窗口后才显示；打开设置失败时独立显示手动导航说明。圆角面板外侧带有渐淡的蓝色阴影。最新请求替换共享引导，连接清理只关闭自身创建的引导。应用不可用时仍尝试打开设置，并在页面报告失败原因。权限已授予时只打开设置；显式进入设置会关闭原有引导。系统拒绝打开设置时报告 `SETTINGS_UNAVAILABLE`；应用目标缺失或被替换时报告 `APPLICATION_UNAVAILABLE`。系统设置决定是否接收拖入的应用，以及是否要求重新启动。

provider 按当前界面语言生成引导和恢复文案，不支持的语言使用英语。鼠标移入引导框的应用行时会高亮，按住即可拖入权限列表，再开启开关；已有此应用时直接开启现有条目。拖动时隐藏引导框，放置被接收后关闭，拖动取消或被拒绝后恢复。返回按钮关闭引导框并返回之前的应用。右键点击应用行，或点击它使引导框获得键盘焦点后按 Return、空格，可在 Finder 中选中同一应用。拖动设置窗口时，引导框在每个显示帧最多更新一次位置，松手时再对齐一次。停止拖动后逐帧更新暂停。引导框还会每隔 `permissionPollIntervalMs` 检查权限和窗口位置，默认 1000 毫秒；在确认授权、用户关闭、系统设置窗口消失或所属连接清理时关闭。拖动应用不代表授权完成。若 macOS 提示退出并重新打开应用，请按提示操作；系统不会自动终止共享 helper。

-----

<a id="use-this-package"></a>
## 使用本包

首次调用 `getAccessibilityTree({ showDiff: true })` 返回带编号的应用或窗口树。按顺序应用后续差分即可复原当前可见树。`~ID` 更新行内容，`+ID` 插入节点，`>ID` 移动整棵子树并保留编号。位置紧跟节点编号，例如 `7^3` 将 7 放到父节点 3 的首位，`7>4` 将 7 放到兄弟节点 4 之后，`^root` 表示放到所有根节点的首位。连续插入共用一个起点。没有位置标记的 `+ID` 依缩进放到刚新增父节点的首位，或紧跟本段同一深度最近新增的兄弟节点。末尾的编号区间列全删除项。焦点或选中文本以本次摘要为准，没有摘要时清除上一次摘要。操作控件使用当前快照中的可操作编号。省略参数或传 `false` 返回完整树，并对已开始的编号序列重新编号。读取不完整、失败、读取选项不一致或树的附注改变时，需要重新建立基准。

本包是仅限 macOS 的可选依赖。本地开发时运行 `pnpm --dir packages/computer-use/cua-macos run build:native`，在 `native/bin` 下生成临时签名应用及 `current.json`。正式打包需要指定 `--identity "Developer ID Application: <name> (<team>)"` 并完成公证，参见[原生构建与服务](native/README.zh.md#build-and-service)。安装版保留分发时的签名。位于 Electron `app.asar` 归档内的包从同级的 `app.asar.unpacked` 目录读取应用，该目录由 Desktop 安装包提供；已安装包缺少应用时，准备阶段报错并给出预期目录。源码准备需要 Apple Command Line Tools 提供的 Swift 和 Python 3。

从仓库运行 Web 时，在插件页开启 [Computer Use](../cua/README.zh.md)。首次启用会在 macOS 14 及以上准备本机组件。现有 Web profile 保持选中时，后续构建继续检查更新。未开启的 profile 不准备原生组件。也可以显式加载源码覆盖层：

```sh
pnpm dsh headless --patch packages/computer-use/cua-macos/examples/macos.cordis.yml --dump-config
```

配置输出命令不发起模型请求。执行真实任务时，将 `--dump-config` 替换为任务提示，并配置该 profile 的模型凭据。配置挂载 computer-use 注册表和本 provider；使用前需移除已有的竞争 provider。helper 需要辅助功能权限来读取 AX 和输入，需要屏幕录制权限来截图；通过 Computer Use 权限页打开系统设置并添加 helper。源码构建的应用包名为 `DSH Computer Use Dev.app`，Info.plist 声明名称 `DSH Computer Use Dev`；授权时选择开发版条目。`getCapabilities` 返回提供方声明的平台能力，以及实际查询的权限和锁屏状态。桌面会话锁定或不可用时，界面观察与输入会在分派前拒绝，需由用户解锁 macOS 后继续。`listApps` 列出运行中的应用。`cua.getState().apps` 来自 `listApps()`。`findApps(query)` 按名称、bundle ID 或绝对路径搜索 macOS 标准应用目录。空字符串或 null 列出全部扫描到的安装副本；使用非 null 的 `identity` 区分相同 ID 的副本。`getApp` 按唯一名称、bundle ID、路径或运行中的 PID 选择应用，取得应用许可后，在需要时后台启动尚未运行的应用。授权前从磁盘读取应用的 Bundle ID 和可执行路径，在启动前后重新读取并核对；没有 Bundle ID 的应用使用规范化的可执行路径复用授权。找到指定的安装包后，`getApp` 用可执行文件路径查找已有进程，进程显示名可以是其他语言。需要启动时，macOS 打开指定的安装副本，也可以复用授权期间启动的进程。helper 等待应用完成启动后返回运行状态。启动后验证失败会使待启动句柄失效，但进程可能仍在运行；应先查看运行中的应用，再取得新句柄。返回对象时不读取 AX，也不激活应用。启动被取消时，应用可能已经运行。模型指引要求先在后台观察和输入，不在初始化或每次动作前激活应用。使用 `app.show()` 显示运行中的应用。已经有窗口显示时保持原状，有可恢复的最小化窗口时将其恢复，否则请求应用重新打开一次，返回实际显示的窗口 ID。`window.show()` 只操作原窗口。如果窗口已关闭，调用 `app.show()` 后用返回的 ID 选取窗口。优先在后台显示窗口，临时切换后归还焦点。台前调度开启时，侧栏缩略图需要加入当前窗口组，归还焦点后再核实目标窗口已展开。需要应用持续接收键盘输入时，使用 `app.activate()`。

源码构建默认使用 `sourceSigning: ad-hoc` 临时签名，不创建证书或钥匙串。二进制变化后可能需要重新授权。需要减少开发重建和跨 worktree 的授权次数时，在 DSH home 的 `cordis.patch.yml` 中选择已有证书及其钥匙串绝对路径；`cua-macos` 是加载 `@deepseek-ai/dsh-cua-macos` 的节点 ID：

```yaml
- id: cua-macos
  config:
    sourceSigning:
      identity: "<certificate SHA-1 fingerprint>"
      keychain: "/Users/<user>/.cua-macos-keys/dev/signing.keychain-db"
```

`identity` 是已有证书名称或 SHA-1 指纹，`keychain` 是必填的绝对路径。开发者负责生成和解锁钥匙串；构建只使用所选证书。合并配置时保留该节点已有的其他字段。仓库的[开发者签名 skill](../../../.agents/skills/dsh-cua-macos-signing/SKILL.md)指导 Agent 在 `~/.cua-macos-keys/` 中生成、复用和移除身份，并只将选择身份的配置写入 DSH home。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `agentPreset` | `ptc` | 为该预设注册原始 `cua`，在[程序工具所需服务](../cua/README.zh.md#use-this-package)可用时为其他 Agent 注册 `cua_run_code`。`false` 表示全局注册原始 `cua`。预设的工具限制仍然有效。 |
| `offerSkill` | `true` | 挂载了 skill 注册表时注册 [`computer-use` skill](../cua/README.zh.md#computer-use-skill-switch)。 |
| `standaloneRunCode.runtime` / `standaloneRunCode.executor` | 共享 Node / PTC 上限 | 专用 CUA 运行时的资源、启动和嵌套调用设置；参见 [CUA](../cua/README.zh.md)。 |
| `screenshotTarget` | 未设置 | 截图使用的固定 `{ longEdge, maxBytes }` 请求图片目标。未设置时按 Agent 的模型路由解析，该路由未声明图片输入时拒绝截图。 |
| `allowedApps` | `[]` | 旧路径和签名许可，只导入 profile 存储一次供撤销，不授予新 Bundle ID 身份访问权限。 |
| `helperPath` | 包内可执行文件 | 已签名 helper `.app` 内可执行文件的绝对路径；裸二进制会触发 `NATIVE_APPLICATION_REQUIRED`。 |
| `blockSystemInput` | `false` | 隐藏并拒绝显式系统输入，已有会话授权也受此限制。 |
| `requireSystemInputApproval` | `true` | 主任务首次请求系统键盘或鼠标输入时询问用户。 |
| `sourceSigning` | `ad-hoc` | 源码签名：`ad-hoc` 临时签名，或 `{ identity, keychain }` 指定已有证书及钥匙串路径。安装版和 `helperPath` 忽略此项。 |
| `buildTimeoutMs` | `300000` | 原生组件准备的最长时间。 |
| `timeoutMs` | `30000` | 单次操作截止时间，取消后可能已发生部分输入。 |
| `simulateUserInput` | `false` | 让使用该提供方的所有会话[模拟用户输入](../cua/README.zh.md#simulate-user-input)。 |
| `recentActivityWindowMs` | `30000` | 每次使用窗口后监视该窗口的时长，单位为毫秒。设为 `"off"` 可关闭当前连接的监视。 |
| `inputGap.show` | `{ quietForMs: 500, maxWaitMs: 2000, events: keyboard }` | 显示窗口前检查。 |
| `inputGap.activate` | `{ quietForMs: 1000, maxWaitMs: 4000, events: keyboard }` | 激活应用前检查。 |
| `inputGap.useSystemInput` | `{ quietForMs: 500, maxWaitMs: 1000, events: all }` | 派发系统键鼠输入前检查。 |
| `connectTimeoutMs` | `5000` | 连接或启动共享 helper 的截止时间。 |
| `permissionPollIntervalMs` | `1000` | 原生引导打开期间检查权限和窗口位置的间隔，单位为毫秒。 |
| `screenshotTimeoutMs` | `5000` | 截图总期限，包含排队时间，且不超过 `timeoutMs`。 |
| `axTimeoutMs` | `3000` | 每次 Accessibility 系统调用的截止时间，与完整操作截止独立配置。 |
| `maxRequestBytes` / `maxResponseBytes` | `1048576` / `33554432` | UTF-8 请求与响应字节限制。 |
| `maxClipboardBytes` | `33554432` | 粘贴时保存原剪贴板内容的字节上限；超限会在替换前拒绝。 |
| `pasteReadTimeoutMs` | `1000` | Paste 命令返回后等待剪贴板读取的上限；到期返回 `PASTE_NOT_CONSUMED`。 |
| `maxAppMatches` | `20` | 非空搜索的匹配数量上限，超限时拒绝；空字符串和 null 查询不受这一数量限制。 |
| `maxElements` / `maxDepth` | `5000` / `50` | 读取树时的默认值。每次读取可单独调高或调低任一项。查找粘贴菜单始终使用配置值。 |
| `maxClickHoldMs` | `5000` | 显式点击按住时长的上限，单位为毫秒，接受非负整数。设为 0 时只允许立即松开。 |
| `dragDurationMs` / `dragSteps` | `400` / `20` | 拖动时长和移动分段数。 |
| `textEventIntervalMs` | `0.25` | 每个 Unicode 按下或抬起事件后的间隔，范围为 0 至 1000 毫秒。击键节奏独立。 |

会话读取窗口辅助功能树或截图时，从采样开始监视。读取成功后保留这枚令牌。刷新失败时，之前的令牌依原到期时间继续生效。向可识别的窗口派发操作也会取得令牌。会话再次使用同一窗口时重新计时。有效期内，外部鼠标按下、滚动、键盘输入或其他 Agent 对该窗口的操作首次发生时，会消耗令牌。每次请求模型前，提供方把通过授权检查的命中合成一条提醒，同一窗口在每种来源下只列一次。只有一个窗口和一种来源时沿用单条提醒的文案。正在执行的程序继续运行。

各会话分别监视自己的窗口。令牌到期或连接关闭时自动失效。Agent 的键盘输入按派发时接收进程的焦点窗口归属。同一次文本输入期间换窗也会更新归属。应用无法报告焦点变化时，只核对首尾字符的收键窗口。外部键盘输入优先使用事件自带的窗口编号，缺少编号时查询接收进程的焦点窗口。无法确认窗口时跳过该次输入。最后一个令牌失效时停止监听。提醒只包含窗口 ID 和输入来源。

每个 `inputGap` 动作都可以单独覆盖任一字段。`events` 选 `keyboard` 时检查按键按下、松开和修饰键变化，选 `all` 时检查全部桌面输入，包括鼠标移动和滚动。helper 立即检查，遇忙每隔 `quietForMs` 复查，到 `maxWaitMs` 做最后一次检查。首次查到足够长的空闲间隔就派发，审批后的第一次操作也按此处理。例如，要给用户多留一点时间在审批后挪动鼠标，在插件的 `config` 中只需设置下面这一项。

```yaml
inputGap:
  useSystemInput:
    maxWaitMs: 1500
```

以下三种错误都表示本次动作尚未派发。`USER_ACTIVE` 表示最后一次检查时仍检测到近期输入。`DESKTOP_QUEUE_TIMEOUT` 表示未能在期限内排到桌面执行队列的队首。`INPUT_GAP_TIMEOUT` 表示检查发生延迟，无法确认截止时已满足空闲时长。程序应停止依赖这次动作的后续步骤。

拖动开始后的用户输入由下一次调用检查。拖动正常执行至终点后松开鼠标，任务取消或手势本身出错时仍会清理。显式松开和清理无需等待。关闭窗口活动提醒时仍会执行这些检查。

[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-cua-macos)列出全部字段。原生工具调用使用 `{method, params}`，模型可以看到每个方法的完整参数定义。`getApp` 返回每个面向应用的操作所需的 `appHandle`，`app.getWindow(windowId)` 返回负责截图和指针输入的对象。

`pressKey(key, modifiers?)` 按下并松开一个键。使用快捷键时单独传入修饰键，例如 `pressKey('a', ['command'])`。单独调用 `pressKey('shift')` 时，按下事件带有 Shift 标志，释放事件清除该标志。传入美式键盘布局中需要按 Shift 输入的符号（例如 `+`、`?` 或 `~`）时，会发送 Shift 和该符号所在的键；`plus` 表示 `+`。`sendKeyEvent` 拒绝这些按键名；应把 `shift` 和对应的不带 Shift 的键作为独立事件分别发送。`pressKey`、`click` 和 `drag` 都接受修饰键 `command`、`shift`、`option`/`alt`、`control`/`ctrl` 和 `fn`。只有 `pressKey` 的修饰键参数还接受 `command` 的别名 `cmd`。`typeText` 发送字面文本，包括其中的换行和制表符。短按使用 App 对象上的 `pressKey`。

各平台独立确定按键的推荐名和别名。一个平台接受的名称在另一个平台上可能不可用，也可能指向不同的键。例如，`Delete` 在 macOS 上表示退格键 `Backspace`，在 Windows 上表示向前删除键 `ForwardDelete`。

[macOS 按键名](native/Sources/CuaNative/KeyChord.swift)不区分大小写。按住的键用推荐名记录。小键盘数字键推荐用 `Numpad0` 到 `Numpad9`。例如，`KP_1`、`Keypad1` 和 `KP1` 都记为 `Numpad1`。小键盘加号用 `NumpadAdd` 或 `KP_Add`。左方向键推荐用 `ArrowLeft`，也接受 `Left` 和 `Left_Arrow`。向上翻页用 `PageUp` 或 `Page_Up`，减号用 `-` 或 `minus`。

长按时调用 `app.sendKeyEvent('w', 'down')`。显式键盘和鼠标按下会跨程序、跨回合保持，直到显式 up 按保存的目标释放。成功结束的程序通过 system reminder 报告剩余持有输入，包括目标和实际输入方式。程序失败、用户取消、断连、重置和销毁按实际派发顺序的反序统一释放所属键盘键和鼠标按钮。完整的 `pressKey`、`typeText`、`click` 和 `drag` 保持操作内及时清理。

Agent 销毁和插件卸载会取消并等待完整工具调用，包括图像接入检查和附件存储。已经开始的图像写入必须结束后，销毁才会返回；已取消的调用不会返回成功截图。

CUA 工具在读取 AX、窗口标题、截图、激活和输入前检查应用授权。首次选择应用时询问用户，可选择本会话允许、拒绝；profile 提供持久存储时还可保存长期授权。会话许可按对话和应用身份持久化，重启 DSH 或关闭 Computer Use 后仍可复用，其他对话需要单独授权。应用身份使用区分大小写的 Bundle ID，因此不同路径下的版本和副本共用许可与撤销决定，不受签名状态影响。运行中应用具有有效 Bundle ID 时，即使操作系统无法提供运行中的可执行路径，也可以授权。该路径取自 macOS 应用元数据，因此 Google Chrome 等从临时代码签名副本运行的应用仍可选择；只有没有应用元数据的进程才使用内核报告的进程路径。路径可取得时仍须与所选目标一致。进程实例和窗口归属检查始终保留。缺少 Bundle ID 时，授权必须取得规范化可执行路径。在同一路径下重启或更新会沿用许可，移动或复制到另一个路径则需要重新决定。这项规则不验证发布者身份，其他程序声明相同标识，或替换路径授权所对应的可执行文件时，也会继承许可。拒绝后，同一会话不会反复询问。撤销与长期许可的保存共用队列，在队列内读取并移除许可，然后使相关 Agent 连接失效并等待原生清理完成，不自动重放输入。同一 Agent 连接中的其他应用也需要重新选择，其他应用的会话许可和长期许可仍可复用。这些检查的范围是 CUA 调用。persistent PTC 与已授权的 shell 仍按各自执行权限运行。

原始 `getState` 操作返回经过校验的状态字段，以及按本次披露选项生成的完整文本。原生 helper 还返回供原生检查使用的结构化元素诊断数组，其中 `elementId` 是不透明字符串；工具投影会从模型文本和结构化工具值中移除这份重复数组。

AX 观察默认只展示菜单栏入口。使用 `app.getAccessibilityTree({ includeMenus: true })` 展开菜单内容，使用 `app.getAccessibilityTree({ details: true })` 读取标识符、全局 point 坐标和完整动作名。原始 `getState` 也接受这两个选项。每次读取都会替换应用当前的快照；应使用该次读取返回的元素 ID。传入 `maxElements` 或 `maxDepth` 可调整本次读取的上限。树被截断时会提示触发的上限。子项无法读取时，树中会标出缺失部分，原始结果会返回 `hasUnreadableElements: true`。控件旁边有缺失提示时，仍可按该控件的元素 ID 操作。执行时需要重新查找目标的，macOS 会沿用读树时的分段读取方式找回可读子项。

实际值与占位文字分别展示。有名称、状态或可用动作的分组和滚动区域保留独立行。同一节点中重复的名称、描述和帮助只显示一次。实际值、占位文字和 URL 即使文字相同也保留各自含义，不删除不同节点共有的正文。相关控件明确展示可写性，包括 `AXIncrementor`；`unknown` 表示系统未报告。缺少可选状态字段不代表 false。读树时，AXValue 或 AXSelectedTextRange 的可写性探测返回 -25200，会将该字段保留为未知并继续读取其他节点。实际写入仍严格校验；权限、通信和失效元素错误仍向上传播。超出当前值长度的 UTF-16 选区标为不可用。树中的动作简称可能省略 AppKit 的 target 和 selector 信息。从 `win.listActions(elementId)` 选取完整动作名，用 `win.getActionSchema(name)` 确认是否需要参数，再用 `win.performAction(elementId, name, argument?)` 传入参数值。按名称查询可以得到参数类型，具体控件的数值上下限则需要观察该控件。

调用 `inspect(await app.getAccessibilityTree())` 展示整棵树，也可以先筛选返回的文本，再将匹配项传给 `inspect`。若后续截图失败，先前已显式输出的 AX 文本仍然可见。

截图诊断使用带工具请求 ID 的 `[cua-screenshot]` 记录。原生阶段记录经本次 Agent 连接返回，覆盖窗口及 AX 几何检查、系统截图、PNG/Base64 编码和响应写出。Host 调试日志补充发送、响应和清理耗时。每次请求最多保留 8192 字节完整诊断记录，超限会明确标记；截图失败时附在错误中，保留到 Session trace。记录只含阶段、耗时和错误码，不含窗口标题、AX 正文或图片内容。

原生准备通过文件锁串行构建和签名，将完整应用保存在 `native/.build/prepared` 下的内容摘要目录中，再原子更新 `current.json`。旧连接继续使用原应用，相同构建复用已有文件，损坏的副本拒绝使用。取消或准备失败后，先完成受管进程清理再释放锁。

### 接入外部执行环境

使用 persistent PTC 时，在 macOS 配置后追加 `--patch packages/computer-use/cua-macos/examples/persistent-ptc.cordis.yml`。该 provider 为存活的 Agent 保留变量，并遵守当前选择的文件沙箱策略。调用方导入适配模块，并提供当前执行中已授权的 `tools.cua` 绑定。persistent PTC 会在 CUA 指引中收到安装目录内 bridge 的文件 URL，项目无须安装本包。下面的例子用于能从自身安装目录解析本包、且已提供 `tools` 的外部宿主。`cua_run_code` 可用时会自动提供全局对象，并通过[共享 CUA 包](../cua/README.zh.md)保留变量：

```javascript
import { connectCua } from '@deepseek-ai/dsh-cua/bridge'
const cua = connectCua(() => tools.cua)
const app = await cua.getApp("com.apple.TextEdit")
const windows = await app.getWindows()
if (windows.length === 0) throw new Error("Open a TextEdit window first")
const window = await app.getWindow(windows[0].windowId)
inspect(await window.getScreenshot())
```

独立浮层有自己的窗口 ID。需要截图或点击浮层时，从 `app.getWindows()` 中选中它。

使用 `cua` API 发现并选择应用（`listApps`、`getState`、`findApps`、`getApp`）；使用选定的应用来激活它、枚举其窗口并选择窗口。截图和指针输入都要求选择窗口，不只在存在多个窗口时才需要。`getApp` 和 `app.getWindow(windowId)` 返回时不读取 AX；根据 `getWindows()` 中的标题与位置选择窗口。

`getWindow` 不发送原生请求；截图和指针输入会拒绝已关闭或属于其他应用的窗口。元素操作前须显式读取 `getAccessibilityTree()`。截图不要求 AX 读取成功。所有坐标输入（包括归一化坐标）都要求先成功读取覆盖该窗口的 AX 或取得截图；绝对像素坐标要求已交付的截图。仅当窗口和 sheet 发现过程未遇到不可读元素时，已确认归属但没有 AX 界面的窗口才返回空快照。在单个 API 实例内，门面按应用句柄保存一份当前辅助功能快照，该句柄的所有应用对象和窗口对象共享它，包括重复选择。读取任一窗口都会替换该快照；元素操作使用最新快照 ID，因此应使用最新树中的元素 ID，不应假定旧 ID 仍指向同一控件。局部 AX 节点失效时会成功返回带明确不可用分支标记的部分快照；原始状态包含 `hasUnreadableElements: true`。这些分支没有元素 ID，内容未知，应通过截图查看。致命观察错误不发布快照。处理错误前请参阅[原生观察与错误语义](native/README.zh.md#observation-and-input)；不要自动重复此前的输入。窗口对象负责截图和指针输入。键盘方法保留在 `app` 上，因为输入跟随应用的当前焦点。

普通 `mouseMove(target)` 默认通过辅助功能悬停。如果目标或其祖先没有同时声明 `AXShowAlternateUI` 和 `AXShowDefaultUI`，则返回 `HOVER_UNAVAILABLE`，不会弹窗。只有任务确实需要移动用户的鼠标时，主任务才调用 `win.mouseMove(target, { useSystemInput: true })`。用户允许后，Host 重新检查窗口和目标位置，再执行本次移动。每次移动系统指针都要显式传 `useSystemInput: true`。指定坐标或元素时，省略参数或传 `false` 会使用辅助功能悬停。拒绝时不派发输入。会话记住此次选择，直到关闭会话或重启 DSH。传入 `moveBy: true` 时，默认向窗口中心发送位移事件，按住窗口鼠标键时在按下的位置发送拖动事件。部分应用会忽略后台事件。只有显式传入 `useSystemInput: true`，才会在前台窗口的当前指针位置发送系统位移事件。两种方式都保持系统指针位置不变。只在应用读取相对位移时使用 `moveBy`，例如在捕获鼠标的游戏中转动视角。普通窗口和菜单请使用绝对坐标或元素 ID。

`win.toggleMouse(button, direction)` 默认向窗口投递事件。按下时必须命中选定的前台窗口。向窗口发送 `moveBy` 拖动后，即使指针或窗口移动，松开时仍使用按下时的窗口内坐标。没有拖动时，在当前指针位置松开。需要系统按钮状态时，在 `down` 上传入 `{ useSystemInput: true }`，沿用拖动审批。`up` 始终使用保存的输入方式和窗口，即使焦点改变或窗口关闭也如此。原进程退出后，系统按钮清理仍在当前鼠标位置释放；定向释放会检查保存的进程身份，跳过已退出或复用的 PID。

默认拖动向目标窗口发送鼠标事件。需要系统鼠标按键状态的控件可使用 `win.drag(from, to, { useSystemInput: true })`。该操作与系统指针移动共用会话授权，起点和拖动路径必须位于可接收输入的前台窗口内。取消或失去目标窗口时，helper 在最后投递的位置释放鼠标键。

「允许请求使用系统鼠标和键盘」默认开启。开启时，`useSystemInput` 在 `mouseMove`、`toggleMouse`、`click`、`drag`、`pressKey` 和 `sendKeyEvent` 上选择本次输入方式。省略或传 `false` 保留辅助功能或进程定向输入。`true` 使用系统键鼠队列，要求目标应用处于前台；系统鼠标操作还检查目标窗口未被遮挡；目标点被其他窗口或程序坞接收时返回 `WINDOW_OBSCURED`，并说明遮挡来源、被遮挡区域和替代做法。系统点击和拖动先按下所需修饰键，再发送鼠标事件，最后先释放鼠标、再反序释放修饰键；取消也执行释放。已按住的系统键返回 `INPUT_BUSY`，不会由新操作释放。`pressKey` 的选项为第三个参数；`sendKeyEvent` 的按下和松开需选择相同输入方式，松开仍可在失焦后完成。`typeText`、`paste`、`scroll` 和 AX 动作保持固定输入方式。

`paste(text, { format: "text" | "html" })` 临时提供指定格式的剪贴板内容，并调用应用已启用的标准 Paste 菜单命令。临时格式保留到剪贴板读取方请求其数据，然后只在仍持有剪贴板时恢复保存的全部原格式，保留期间产生的新复制内容。粘贴操作共用跨进程锁，取消会等待辅助进程清理。强制终止进程可能阻止恢复。应用不支持 Paste 命令时明确失败，不自动改成逐字输入；`typeText` 仍单独提供按键事件输入。

`selectText` 通过可写的 `AXSelectedTextRange` 选中唯一的字面文本，或把光标放在它的前后。紧邻的前后文用于区分重复文本。选区操作保留其余文字和格式，并核对实际 UTF-16 范围；控件不支持、文本不存在、匹配不唯一或文字变化时明确失败，不自动改用键盘输入。AX 文本包含可用的 `selectionWritable`、选区范围和选中文字。

截图要求附件服务可用，并确认当前模型支持图片输入。共享附件接入校验规范 Base64、图像数据及配置容量，然后保存一次图片。程序调用方仍可取得原生数据，模型内容包含坐标元数据和持久图片引用。响应字节上限在解析前执行。

`win.click(id)` 向元素中心发送鼠标事件，`win.click([x, y])` 向给定位置发送鼠标事件。`click(id)` 和 `mouseMove(id)` 使用的元素须属于所选窗口。后台控件优先用 `invoke(id)` 执行默认动作。默认点击可以发送到后台窗口，系统指针保持原位。有些应用会忽略后台点击。系统打开或保存面板的鼠标点击投递给已核实的文件面板服务窗口。在 macOS 14.2 及以上版本，截图只包含所选窗口，图像按该窗口的边界对齐。

`mouseMove`、`click` 和 `drag` 的绝对坐标使用 `[x, y]` 元组；`scroll` 使用命名的 `x` 和 `y`。它们都使用最近返回截图中的像素。传入 `normalized: true` 时使用 0～999 的千分比整数；省略或传入 `false` 时使用像素。归一化坐标可基于成功的 AX 读取或截图，绝对坐标必须先截图。Host 根据实际送入模型的图片尺寸换算原生 point，包含附件归一化和模型请求阶段的缩放。999 映射到窗口边缘以内。坐标选项不适用于元素 ID。窗口宽高与最近一次观察不同时，在输入前返回 `WINDOW_CHANGED`，即使原始坐标调用不传快照 ID 也会检查；重新读取 AX 或截图后再操作。单纯移动窗口不使窗口内坐标失效。截图和鼠标输入会核对所选窗口的辅助功能框与显示边界；已知两者不一致时，在发送任何鼠标事件前返回 `WINDOW_CHANGED`。当 AX 保留完整窗口框时，这也会拦住 Stage Manager 变换后的窗口。需要重新读取状态；激活应用或抬起窗口仍须显式调用。元素声明的 AX 动作保持可用。缺少 AX 几何时保留无 AX 路径，不代表变换后的窗口一定可以操作。

保留的对象会在每次调用时获取当前工具绑定。外部运行时负责持久化、导入、取消和最终表达式值的序列化。截图返回保存的 `Image` 值，通过 `inspect` 显式展示。使用其他程序分派器的调用方可以通过 `./api` 的 `createCuaApi(dispatch)` 创建对象。

AppKit 的 sheet 可以出现在文档窗口的树里，并有独立的窗口 ID。对 sheet 发送鼠标输入时，先用 `app.getWindow(sheetId)` 选择它，再使用该窗口树中的元素 ID。只有应用当前获得焦点的 sheet 指向唯一的 Apple 面板服务窗口，且该服务仍聚焦于同一面板时，键盘输入才转交系统打开或保存面板。无法确认或存在歧义的远端接收方会在输入前报错。

元素点击使用当前快照中的不透明元素 ID。左键支持单击或双击；右键和中键支持单击。点击和拖动选项可指定按键与修饰键名称。拖动期间保持指定按键，并在移动和释放事件中携带修饰键。AX 文本标明禁用控件、`valueWritable=true` 和可读取的 `selected` 状态。动作返回只表示输入已分派。可视指针或点击标记可以独立绘制；AX 动作无需移动系统指针。窗口定向鼠标输入仍可能改变应用焦点、选区或对话框。输入后需要读取状态确认结果。`STALE_APP` 需要重新获取应用，`STALE_SNAPSHOT` 需要重新读取 AX。请求超时或取消会等待原生停止确认，保留仍可用的句柄；无法确认清理完成时关闭该 Agent 的连接。未返回系统回调的截图 RPC 占用唯一捕获槽位，新截图立即返回 `CAPTURE_BUSY`，AX 和输入仍可使用。迟到图片被丢弃，真实回调结束后释放槽位。只有操作无法停止或清理失败时，才可能使共享进程及所有旧句柄失效。不能自动重试结果不确定的输入。关闭 Agent 会释放其连接和 AX 引用，但不会撤销应用中的修改。

-----

<a id="understand-the-implementation"></a>
## 理解实现

共享 helper 的 `HeldInputs` 在派发前记录连接、进程代次、应用或窗口和实际输入方式。同一把锁维护派发、状态查询和释放。程序中间件在成功执行后查询原生状态，并把已记录的提醒附加到外层工具结果。失败和取消会关闭输入准入，通过独立且有超时限制的请求等待 `releaseHeldInputs`。原生连接关闭会先取消并等待在途操作，再做兜底释放。宿主被强杀时依赖断连清理，无法保证宿主回调执行。

宿主通过 `cuaCompanionLauncher` 发送 `startCompanion` 请求，指定种类 `app-cast` 和已监听的 Unix socket。helper 应用校验已签名的内置程序 `Contents/Helpers/dsh-app-cast-helper`，以该 socket 为标准输入输出启动子进程，等子进程向该 socket 写入采集协议的握手消息后，返回 `{ ready: true }`。macOS 把采集归属于 helper 应用，因此预览沿用该应用的屏幕录制授权。关闭控制连接会停止子进程。provider 开始卸载时会拒绝新的伴随进程启动请求，并等待已有的控制连接关闭。

<details>
<summary>操作分派与资源归属</summary>

对象接口将应用和窗口方法转换为 JSON 操作。在单个 API 实例内，它按应用句柄保存一份当前辅助功能快照；原生 helper 在该门面之后保留自己的应用快照和可选窗口快照。适配模块通过标准工具链保留授权、嵌套日志和图片接入。同一用户的相同 helper 构建由多个 Agent 和 Host 共享。每条连接独立保存句柄、快照、配置和取消状态，桌面操作通过全局队列执行。受管启动器将服务生命期交给这些连接，最后一条连接清理完成后服务退出。进程锁覆盖构建身份及真实可执行路径，防止重复启动或覆盖运行版本后产生路径冲突。原生句柄绑定进程身份及内核启动时间，快照中的 AX 引用只保存在辅助进程内。

[Zod 操作定义](../cua/src/protocol.ts)负责模型参数，并单独声明 Host 资源字段和内部续接操作。公共数据类型从这些定义推导。`pnpm exec tsx packages/computer-use/cua-macos/native/generate-protocol.ts` 生成原生 JSON Schema 和 Swift 字段、枚举校验表；包测试检查产物是否同步，并验证模型不能提交 Host 专属字段。原生目标验证、资源上限和操作行为仍在执行处检查。

[AX 文本格式化](native/Sources/CuaNative/AXTextFormatter.swift)只接收已读取的节点数据。AX 遍历器独自分配不透明元素 ID 并保存原生引用，格式化不维护另一套快照或目标注册表。

原生请求 ID 与工具日志中的调用 ID 一致。成功的激活操作会在原始工具结果中保留前台操作信息，以及操作前后的即时焦点观察。应用已在前台时跳过重复激活。无法确认时保留原请求。这些观察不能确认其他焦点切换的发起者，也不代表操作已经完成。

每次观察在同一批 AX 请求中读取节点角色和元数据。透明容器省略自身文本与边界，但仍可遍历其子节点。不支持批量读取时保留逐个属性读取。AX 遍历对每个原生身份只访问一次，包括表示同一元素的不同代理引用，避免循环子节点重复展开整个子树。[源码清单](native/upstream.json)记录改写的上游行为和本地 Swift 模块。AppKit 使用主事件循环，独立串行执行器持有 AX 引用并发送同步输入。一条请求在截图和结果发送期间仍独占执行。本包不发布 invariant 入口，因为没有需要对照的独立注册表投影或持久执行器状态。协议验证、目标身份和资源清理由对应实现负责。

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [Computer-use 注册](../computer-use/README.zh.md)
- [原生协议](native/protocol.schema.json)
- [对象接口](../cua/src/types.ts)

-----

<a id="model-experience"></a>
## 模型体验

### 原生应用操作

#### 模型可见内容

配置指定的 PTC preset 通过 `run_code` 获得一个定义各方法参数的 `cua` 操作工具。在提供 `cua_run_code` 的预设中，全局 `cua` 对象可直接使用，程序内只绑定 `tools.cua`。下方逐字引用默认的 PTC 操作指引。关闭系统输入请求后，一级打扰的说明会提示无法申请，指引会移除授权规则、`useSystemInput` 选项和系统输入的等待条件。PTC 指引使用 `tools.write`、`tools.grep` 和 `tools.read` 处理较大的 AX 树。`cua_run_code` 版本使用 `node:fs/promises` 保存树，再在程序外直接调用普通会话工具搜索；初始化和程序说明由[共享 CUA 包](../cua/README.zh.md#model-experience)选择。

##### PTC 操作指引（原文）

```markdown
macOS: accessibility tree operations are available at app or window level. Simulated keyboard input is available at app level. Simulated mouse input is available at window level. pressKey, click, and drag accept command, control (or ctrl), option (or alt), shift, and fn. pressKey also accepts cmd for command. For pointer input on a sheet, select its window ID with app.getWindow(id). For menu items outside a window, use app.invoke(id). findApps searches /Applications, /System/Applications, and ~/Applications. Use the Computer Use permission page to grant the helper application Accessibility and Screen Recording permissions in System Settings. Native window and AX bounds use macOS points, while delivered screenshots carry their own pixel dimensions. show() restores a window on its own Space without taking focus; app.activate() may switch Spaces. Stage Manager can present reduced window geometry; explain any required foreground step before calling app.activate() or performing an advertised AXRaise action.

Use cua to observe and operate native applications. Always use cua.getCapabilities() to confirm whether a specific API is available on the current platform; its reported capabilities take precedence over availability statements in these instructions. All methods are async. Actions report dispatch evidence, not verified completion. If sessionLocked is true or an operation reports SESSION_LOCKED, stop UI actions and ask the user to unlock the desktop session; null or unknown means verify a usable unlocked desktop session first. cua.getApp requests user consent; if access is denied or revoked, stop using that application until the user explicitly permits another request, and never bypass a refusal or switch tools to avoid it. Never replay uncertain input without a fresh observation.

Computer Use actions have four levels of disruption:

1. **Level 1 — System input.** The action uses the system mouse or keyboard and can interrupt the user’s own input. You can request system input.
2. **Level 2 — Foreground focus.** Activating the target app takes focus from the user’s current window. This does not prompt for approval.
3. **Level 3 — Background window restore.** Restoring a minimized window changes the desktop layout without taking focus. Other windows may still cover it.
4. **Level 4 — No interruption.** The action runs in the background without restoring a window, taking focus, or using the system mouse or keyboard.

Use the least disruptive action that can complete the task. Start in the background. When a control in the current accessibility tree has the default action you need, prefer invoke(id) over click(id) or a coordinate click. invoke usually does not require activating the app. It never moves the pointer. If a minimized window must be visible, use window.show() to restore it in the background (level 3) and check its state. Use app.activate() only when the operation needs the foreground (level 2); explain the focus change first.

System keyboard or mouse input is the most disruptive option (level 1). Pass useSystemInput: true only when less disruptive actions cannot complete the task. Omitting the option or passing false uses the provider default. When approval is enabled, the first explicit system input requests permission; otherwise it executes immediately. The approval question interrupts the user; approval or refusal lasts until this session closes or DSH restarts. Approval does not change later calls: pass true on each system operation. If the user dismisses the request, ask again only if they request it. Wait for an outstanding request to finish. Subagents cannot request system input.

Call inspect(...values) to display selected observation results.

Signatures show resolved return values after await. ActionResult = { dispatched: boolean, foregroundChanged?: boolean | null }; foregroundChanged is omitted when not sampled and null when the sample is unavailable. JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }; numbers must be finite. App is the application object with readonly app.appHandle: string (opaque) and the methods listed below for app level. Window is the window object with readonly window.windowId: string and the methods listed below for window level. Window IDs are opaque provider-issued strings; preserve them verbatim.

CuaAppInfo = { id: string, displayName: string, identity: string | null, isRunning: boolean, pid?: number }. Pass id unchanged to cua.getApp. For entries sharing the same id, pass identity unchanged or String(pid), when available, to select the intended entry. On macOS, identity comes from the canonical application bundle path. For installations sharing an id, pass their non-null identity unchanged to cua.getApp. To select a specific running instance, pass String(pid); instances of the same installation can share both id and identity. Running records include a pid; stopped records omit it.

Supported modifier names depend on the platform and the operation; see the platform guidance.

Setup and discovery:
- cua.getCapabilities() -> { platform: string, permissions: { accessibility: boolean, screenRecording: boolean }, appLevelAccessibility: boolean, systemInput: boolean, keyboard: ('app' | 'window')[], sessionLocked: boolean | null, methods: string[], coordinateSpace: 'screenshot-pixels', browser: false } — inspect reported permissions, sessionLocked, methods, and keyboard scopes without requesting permissions.
- cua.listApps() -> CuaAppInfo[] — list running applications exposed by the provider. Each row represents one running process.
- cua.findApps(query: string | null) -> CuaAppInfo[] — query is a partial-match search string for discoverable applications, including stopped apps. Discovery does not launch applications. Pass an empty string or null to list all discoverable apps without a match-count limit. Excessive matches for a nonempty query reject instead of truncating. Whitespace-only queries reject; strings are not trimmed. Response-size and operation-time limits still apply. Each row represents an installation.
- cua.getState() -> { apps: CuaAppInfo[], browsers: [] } — return the running application list from listApps(), together with an empty browser list.
- cua.getApp(selector: string) -> App — select an application by a returned id or non-null identity, or by an exact name, bundle ID or absolute path where supported, and return without reading the accessibility tree or activating a window. If the application isn't running, launch() is implicitly called to start it in the background.
- app.getWindows() -> { windowId: string, appName: string, title: string, bounds: { x: number, y: number, width: number, height: number }, isOnScreen: boolean, onCurrentSpace: boolean | null }[] — enumerate windows with global native bounds; null onCurrentSpace means unknown Space membership.
- app.getWindow(windowId: string) -> Window — select a window by an ID from getWindows without reading the accessibility tree. Use IDs from the intended app; window validation follows platform rules.
- app.launch() -> ActionResult — use only when the task requires a new application instance. To work with the app selected by cua.getApp(), use the returned App directly, for example with app.getWindows().
- app.activate() -> ActionResult — request explicit foreground activation; use only when foreground access is required. dispatched is false when the app was already in front.
- app.show() -> { dispatched: boolean, windowId: string | null, foregroundChanged: boolean | null } — show an application window. Use the returned windowId to select it. If a window is already visible, no action is taken. Otherwise restore a window or ask the app to reopen one; the resulting window ID may be new.
- window.show() -> { dispatched: boolean, windowId: string | null, foregroundChanged: boolean | null } — show the specified window. If the selected window was closed, call app.show() and use the returned windowId. Use app.activate() to keep the app in front.

## Accessibility tree
Available at app or window level depending on the platform.

Read getAccessibilityTree explicitly before using element ids. Selection and screenshots do not read or replace the current accessibility snapshot. Element ids are opaque strings from the latest successful tree; the object facade keeps one current snapshot per app across its repeated app and window objects, a new read replaces it, and a failed read invalidates the previous one. Repeated strings can appear for different elements, so do not reuse an old id blindly, and element operations do not fall back to pointer input or typing.
- getAccessibilityTree(options?: { includeMenus?: boolean, details?: boolean, showDiff?: boolean, maxElements?: number, maxDepth?: number }) -> string — set the node count or depth for one read. Omitted limits use the provider settings. includeMenus expands menu contents and details adds identifiers, native bounds, and complete action names. Pass showDiff: true for a numbered tree, then apply edits in order: ~ updates a row, + inserts one, > moves its subtree. The position suffix ^P means first child of P (^root for the first root); >S means after sibling S. Unanchored + rows continue an insertion by indentation (first child or next sibling). Remove the listed IDs last. Use current actionable IDs for input. Omit showDiff or pass false for a full tree. macOS accepts maxElements up to 100000 and maxDepth up to 512. If the tree is truncated, select a narrower window or raise the reported limit on the next read. In persistent PTC, capture a large tree with const tree = await win.getAccessibilityTree(). Filter its lines in memory, or save it with await tools.write({ file_path: path, content: tree }) to a new workspace file. Search its contents with tools.grep({ path, pattern }) and use tools.read around a matching line. Use inspect to display the matches you need. Use element ids from the file only while that observation is current.
- listActions(elementId: string) -> string[] — list the actions an element advertises.
- getActionSchema(action: string) -> JSON Schema — query the parameter schema for an action.
- invoke(elementId: string) -> ActionResult — invoke the element's default action; dispatched is false when it has none.
- performAction(elementId: string, action: string, argument?: JsonValue) -> ActionResult — perform an observed action with an optional direct JSON argument.
- setValue(elementId: string, value: JsonValue) -> ActionResult — write a control value.
- selectText(elementId: string, text: string, options?: { prefix?: string, suffix?: string, selectionType?: 'text' | 'cursor_before' | 'cursor_after' }) -> ActionResult — select one literal occurrence or place the cursor beside it, using adjacent context to disambiguate.

## Screenshots
Use an explicit window for screenshots.
- getScreenshot() -> Image — capture the selected window as a stored image with readonly attachmentId, path, width, and height. Pass selected screenshots to inspect(...values) to display them; read the window ID from window.windowId.

## Simulated mouse
Leave useSystemInput unset for ordinary operations, even after approval. Prefer selectText for a supported text range and ordinary window-directed drag for a draggable control. If the effect is unclear, inspect the window before choosing another action.

Use an explicit window for pointer input. Pixel positions require a screenshot. Normalized positions require getAccessibilityTree or a screenshot of that window.
- mouseMove(target: string | [number, number], options?: { normalized?: boolean, moveBy?: true, useSystemInput?: boolean }) -> { dispatched: boolean, foregroundChanged?: boolean | null, hoverRoute: 'accessibility' | 'system-pointer' | 'window-message', systemPointerMoved: boolean } — With moveBy: true, no screenshot or accessibility tree is required. Use signed 32-bit integers for [dx, dy]. Positive x moves right and positive y moves down. Using moveBy and normalized together is not supported. hoverRoute identifies delivery. systemPointerMoved reports requested pointer movement, not the final position. Later calls do not restore it. For positions and elements, macOS defaults to accessibility hover and returns HOVER_UNAVAILABLE if unavailable. On macOS, moveBy sends relative motion events. Use it for applications that consume relative motion, such as games with mouse capture. For ordinary windows and menus, use absolute coordinates or element IDs instead. System input requires an unobscured foreground target. For moveBy, the pointer must already be over that window. It stays in place even with useSystemInput: true. For moveBy, match useSystemInput to the held mouse button.
- toggleMouse(mouseButton: 'left' | 'right' | 'middle', direction: 'down' | 'up', options?: { useSystemInput?: boolean }) -> ActionResult — press or release the specified mouse button at the current pointer position without moving it. No coordinates are accepted. Send 'up' to release a held button immediately. Press over the selected foreground window. By default the window receives the events, even a release outside it, and the system button stays up. Pass useSystemInput: true on each down to hold multiple system buttons in the same window. Up uses the route and window saved for that button. Physical moves can then drag, including your own mouse movements.
- click(target: string | [number, number], options?: { mouseButton?: 'left' | 'right' | 'middle', clickCount?: 1 | 2, modifiers?: Modifier[], holdMs?: number, normalized?: boolean, useSystemInput?: boolean }) -> ActionResult — click an element id or point, or perform a left-button double-click; holdMs controls the press duration of each press. By default, win.click(target) sends mouse events to the selected window without moving the system pointer. The window can be in the background. Some apps ignore background clicks. win.click(id) targets the center of the element’s full bounds. If that point falls outside the window, use win.click([x, y]) on a visible part of the control. With useSystemInput: true, the app must be in front and the click point unobscured. The system pointer moves to that point. Requested modifier keys are held for the click and released even on cancellation.
- scroll(options: { x: number, y: number, deltaLinesX: number, deltaLinesY: number, normalized?: boolean }) -> ActionResult — scroll at a point; deltas are integers from -10 to 10 with at least one nonzero, and positive values reveal content above or left.
- drag(from: [number, number], to: [number, number], options?: { mouseButton?: 'left' | 'right' | 'middle', modifiers?: Modifier[], normalized?: boolean, useSystemInput?: boolean }) -> ActionResult — drag between two points of one window. Omitting useSystemInput or passing false directs the drag to the window without asking for mouse control. System input requires an unobscured foreground target, presses the requested keyboard modifiers, and releases the mouse button before those modifiers, including on cancellation.

A string target is an element id; coordinate targets are [x, y] and are pixels in the latest returned screenshot by default. With normalized: true they are integer thousandths of the window width and height from 0 to 999, based on the current accessibility observation or screenshot. Left clicks support one or two presses; right and middle clicks support one. On FOREGROUND_REQUIRED, check whether an accessibility action can complete the task in the background. If foreground input is necessary, explain why, call app.activate() and observe again. WINDOW_OBSCURED means another window or system interface covers the target point; do not repeat the same input, and follow an alternative that the error names. Read fresh state after actions, and treat WINDOW_CHANGED, STALE_SNAPSHOT, and SCREENSHOT_REQUIRED as requiring the stated fresh observation or capture before any retry.

## Simulated keyboard
Available at app or window level depending on the platform.
- typeText(text: string) -> ActionResult — type literal text at the app's current focus; line endings send Return and tabs send Tab.
- paste(text: string, options?: { format?: 'text' | 'html' }) -> ActionResult — deliver text or HTML through the app's Paste command, restoring prior clipboard contents unless another writer changes them; a Paste failure is surfaced without substituting typeText, and PASTE_NOT_CONSUMED means inspect before any retry.
- pressKey(key: string, modifiers?: Modifier[], options?: { useSystemInput?: boolean }) -> ActionResult — press and release one complete keystroke. For example pressKey('Tab', ['shift']) or pressKey('+'). Key names are platform-defined strings. Pass key and modifiers separately; do not pack them into a chord string. System input requires the selected foreground application and sends modifiers and the main key through the system keyboard queue, then releases them in reverse order.
- sendKeyEvent(key: string, direction: 'down' | 'up', options?: { useSystemInput?: boolean }) -> ActionResult — send one key-down or key-up event; key accepts a single key name, including a modifier. For example W down, D down, D up, W up. A repeated 'down' for an ordinary held key sends one repeat without adding another hold. System down requires the selected foreground app; use the same useSystemInput value for explicit key up.

Explicit downs from sendKeyEvent and toggleMouse remain held across programs and turns until an explicit up releases them through the same target. After a successful run_code or cua_run_code, a system reminder lists any remaining keys and mouse buttons, their targets and input modes. No reminder is added when none remain. Program failure, a received cancellation, connection closure, and disposal release owned inputs together in reverse dispatch order. After a DSH stop, the next CUA operation waits for any pending cleanup. A client pause between completed MCP calls is not observable by the server, so held input can remain pressed. pressKey, typeText, click, and complete drag release their own inputs within the operation.

click, drag, and pressKey are convenience operations; sendKeyEvent, mouseMove, and toggleMouse are primitive operations. For complex action combinations, decompose convenience operations into sequences of primitive operations supported by the current platform.

Before dispatch, macOS checks for a quiet interval. If input is recent, it checks again at the interval shown below and once at the deadline.

- `show()` requires 500 ms without keyboard input and waits up to 2000 ms.
- `activate()` requires 1000 ms without keyboard input and waits up to 4000 ms.
- An action using `useSystemInput: true` requires 500 ms without desktop input and waits up to 1000 ms. Explicit releases skip this check.

USER_ACTIVE means the helper exhausted the wait budget and the action was not dispatched. Continue with background work if possible, or wait for the user before retrying.

After you read or act on a window, a notice identifies the first subsequent interaction by another agent or external input during its watch interval. Check the window before using an earlier observation.

Accessibility tree defaults: maxElements=5000, maxDepth=50.

Maximum click holdMs: 5000 ms.
```

#### Token 影响

CUA 工具可见时会增加固定参数定义和指导文本。直接调用原生 `cua` 工具时，结果文本和通过检查的截图会进入模型输入。在 TypeScript PTC 和 `cua_run_code` 中，程序用 `inspect` 选择要展示的文本和图片。在程序中保留应用或窗口对象不会增加提示词内容。窗口中有更多节点可读时，调高默认值或单次读取上限可能使返回的 AX 文本变长。每个可见辅助窗口（例如状态栏图标、菜单或工具提示）都会给 `getWindows()` 和原始 `getState` 的结果增加一条窗口记录。截图需要单独请求。

#### KV Cache 影响

工具结果追加到 Session 历史。修改插件配置或工具呈现方式可能改变请求前缀；保留应用对象不会改变已有历史。

## 已知限制与后续工作

外部输入监听只覆盖 session 事件流；PID 定向后台输入和仅通过 AX 执行的自动化可能不可见。监听依赖 macOS 输入监控或辅助功能权限，监听不可用不阻止应用操作。缺少活动提示不能证明无人操作。

读取较大的树仍受原生操作超时（`timeoutMs`）、单次 AX 调用超时（`axTimeoutMs`）和响应大小限制（`maxResponseBytes`）约束。

队列只排序单次原生请求。等待 Host 答复 `prepare` 帧（对应 `cua/operation-prepare`）的请求在等待期间让出队列；等待结束后重新排队，helper 再次确认输入空隙并重做该请求的检查，然后才执行。持有 app 对象不会为 Session 保留应用，连续交互不在调用之间独占应用。一直不返回的系统截图 RPC 会占用唯一捕获槽位，重新创建 app 对象不会重置该系统连接。

<a id="known-limitations-and-deferred-work"></a>

- 原生确认表示事件已派发，不表示应用已处理。回合清理被拒绝、超时或断连时，CUA 会报告不确定结果，并禁止该任务的全部 CUA 操作。请手动检查桌面状态后再创建新任务。
- 最低支持 macOS 14；设置导航、拖放接收和权限刷新需要在各支持版本验收。若 macOS 要求在修改屏幕录制权限后退出并重新打开 helper，权限检查在重启前可能仍返回未授权。可以关闭引导框，不必终止其他连接。
- 所选设置窗口离开可见窗口列表时，引导框会关闭，包括切换桌面空间或最小化导致窗口不再可见的情况。返回后再次申请权限可重新打开引导。
- 本提供方适用于 macOS。Windows 的配置见 [Windows 提供方](../cua-windows/README.zh.md#setup)。不支持浏览器标签、无法确认应用归属的系统面板和仅后台辅助类型的应用。
- 元素 ID 只对应用当前的辅助功能快照有效；之后的读取会替换它们。截图和指针输入都要求显式的窗口对象。
- 坐标使用包含标题栏的返回截图像素；`normalized: true` 使用 0～999 的整数，由 Host 换算原生 point。窗口移动、应用变化及其他桌面使用者的操作可能与观察和输入交错。
- macOS 台前调度可能将后台窗口的尺寸与截图变为缩略图，当前无法保证这种状态下的完整画面与坐标输入；模型指引要求说明前台需求并避免反复抢回焦点。
- 对其他桌面上台前调度侧栏中的窗口，`show()` 通过私有 SkyLight 进程函数短暂把该窗口设为键盘焦点窗口并提到最前，程序坞随之把其显示器切到窗口所在桌面，台前调度展开窗口；随后用同样方式把原焦点窗口提回最前。只有原焦点窗口所在的显示器会切回原桌面，其他显示器停留在窗口所在桌面。辅助功能通常不暴露其他桌面的窗口，读取其树会返回 `WINDOW_ON_OTHER_SPACE`。
- 系统鼠标拖动的每一步都必须命中所选窗口。同一应用中拦截鼠标的弹窗也会中断手势。检查窗口和投递事件的耗时会计入实际拖动时间。默认路径只在鼠标事件上记录修饰键，读取系统键盘状态的应用可能无法识别；`useSystemInput: true` 会发送系统键盘按下和松开事件。
- 后台输入依赖私有 SkyLight 符号，macOS 升级可能使其不可用，需在目标系统版本验证。
- 表示字符的按键名使用美式键盘布局的键码。目标应用使用其他布局时，同一个键可能输入不同的字符；输入字面文本时使用 `typeText`。
- 实测 Blender Unicode 输入曾出现分派成功但界面未显示文本，后台 AppKit 的 Command+A 曾未选中全文。输入后必须检查应用状态；工具返回成功只表示已分派。
- 源码构建默认使用 `ad-hoc`，二进制变化后可能需要重新授权。[开发者固定身份](../../../.agents/skills/dsh-cua-macos-signing/SKILL.md)保存在 DSH home 之外；删除 DSH home 只删除选择它的配置，不删除证书和私钥。正式分发应以固定 Developer ID 签名并完成公证；构建命令支持 `--identity` 指定签名身份，安装版保留分发时的签名。[权限页面](../cua/README.zh.md)提供 helper 授权入口和目标应用许可撤销。
- 发布打包不自动验证 GUI 启动、helper 身份或退出清理。发布维护者可在发布前，在已登录桌面的 Mac 上执行[分发 smoke](native/README.zh.md#build-and-service)；打包成功不能证明这些运行行为已通过验收。
- 已保存许可的条目显示一个已批准副本的名称、路径和图标，不枚举共享身份的所有安装副本。删除该副本后图标可能不可用，撤销仍作用于同一身份的所有副本。
- macOS 无法提供运行中应用的 Bundle ID 时，helper 仅在其报告的 bundle 可执行路径与运行中的可执行路径相同时读取该 bundle，仍无标识则使用路径。只有 Bundle ID 和运行中的可执行路径均不可用时才拒绝生成授权身份；进程实例验证仍可能独立失败。
- 共享 CUA 包及 PTC 提供方负责程序执行和状态保留，本包负责原生操作。真实模型任务成功率需要在原生测试和协议测试之外单独评估。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景</summary>

无。

</details>
