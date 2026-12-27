---
description: "复用 Computer Use 应用和窗口对象，通过已授权并记录日志的平台操作完成任务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua

[English](README.md) | 中文

各提供方通过 `installCua` 安装应用/窗口对象 API；调用方通过 `connectCua` 连接。`cua` API 负责发现应用，`CuaApp` 对象通过 `launch()` 请求新实例，激活选定的应用并枚举其窗口。`CuaApp` 与 `CuaWindow` 都扩展 `CuaSurface`；显式窗口对象负责截图和指针输入。macOS 和 Windows 提供方负责各自平台的原生操作。

## 概述

通过保留对象检查并操作应用：选择应用、读取辅助功能树、截取显式窗口并派发已授权输入。默认情况下，传统模式、极简模式以及未组合预设的 Agent 使用 `cua_run_code`，其中自动提供 `cua` 对象。内置聊天预设不提供 `cua` 和 `cua_run_code`。持久 PTC 使用显式 bridge 初始化。平台提供方负责原生执行；CUA 负责授权与图像接纳。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

应用授权从 `src/locales.ts` 提供中英日展示文案。它使用 User Questions 的固定审批呈现，仍独立于会话的工具审批策略。本机图标用于授权提示和权限页；保存的授权仅记录图标查询目标，不保存图像数据。安装项没有可读取的图标时使用平台的通用应用图标；目标已不存在时不返回图标，页面将无路径记录，以及图标查询结束后仍没有图标的目标标记为不可用。系统权限、保存的决定和图标分别查询。`applications()` 无需本机操作即可读取最新决定和已保存的名称；`applicationIcons()` 根据已保存的查询目标加载图标。页面在进入、获得焦点、重新连接以及权限或插件操作完成后刷新。

-----

<a id="use-this-package"></a>
## 使用本包

挂载 [macOS 提供方](../cua-macos/README.zh.md)或 [Windows 提供方](../cua-windows/README.zh.md)以启用对应平台的原生操作。外部 PTC 宿主从 `@deepseek-ai/dsh-cua/bridge` 导入 `connectCua`，并提供当前 `tools.cua` 绑定。源码组合与原生组件准备由提供方负责。

`cua_run_code` 为每个 agent（智能体）在独立的持久 Node 环境中按 scoped REPL 语句运行 TypeScript。程序开始时即可使用全局 `cua` 对象。`tools` 包含 `cua` 和 CUA 扩展注册的私有工具。其他普通工具在程序外直接调用。使用顶层 `await`，通过 `inspect(...values)` 展示选中的文字和截图；顶层 `return` 无效。工具接受与 `run_code` 相同的超时和沙箱控制参数。运行时重启会自动重建 `cua`，但其他变量和已选择的应用对象需要重新创建。

通过提供方的 `standaloneRunCode.runtime` 配置运行时资源和启动设置，通过 `standaloneRunCode.executor` 配置程序调用上限。在其中设置 `disableNodeApi` 会被拒绝。这些设置不改变 profile 的共享 PTC 运行时。

原始 `cua` 的注册使用基础 CUA 服务和 preset 选择，不依赖私有 Node 运行时，也不依赖仅供程序工具使用的 `workingDirectory`。只有程序工具所需的服务可用时，提供方才会为其他 Agent 注册 `cua_run_code`。[聊天预设](../../bundle/web-app/presets/chat.patch.yml)只允许 `web_search` 和 `web_fetch`，因此模型无法调用 `cua` 或 `cua_run_code`。只有创建使用程序形态的 Agent 时，才会等待私有运行时启动并报告其失败。修正无效设置后，显式重载已失败的插件；补齐缺失依赖会使等待中的插件继续启动。`agentPreset: false` 全局注册原始 `cua`，不创建私有运行时。

环境初始化时，CUA 会安装一次 `globalThis.cua`。扩展的初始化语句可以替换这个对象。模型编写的程序应直接使用初始化后的对象，不要覆盖它。需要重建损坏的环境时，在 `cua_run_code` 中执行 `process.exit(0)`；该次工具调用会因进程退出而返回失败。下一次调用启动新环境并恢复 `cua`。请重新创建其他变量，并重新选择应用和窗口。

每次调用 `cua.getApp(selector)` 都会先读取提供方的当前能力，再选择应用。它会获取授权、按需在后台启动已停止的应用，不读取辅助功能树。在 macOS 上，`cua.listApps()` 返回每个运行进程的数字 `pid`。应用 ID 优先使用 bundle ID，没有 bundle ID 时使用 PID 字符串。遇到同名或相同 bundle ID 的多个进程，把 `String(row.pid)` 传给 `cua.getApp()` 即可选中对应进程。应用发现统一使用带有 `identity: string | null` 的 `CuaAppInfo`；将非 null 的 identity 原样传给 `getApp`，可区分相同 ID 的应用。`findApps("")` 和 `findApps(null)` 列出发现范围内的全部应用，不受 `maxAppMatches` 限制，响应大小和时间限制仍然有效。`cua.getState()` 返回 `{ apps: await cua.listApps(), browsers: [] }`。Windows 返回提供方给出的应用 ID，不提供 PID。`app.launch()` 请求新实例并返回 `ActionResult`；当前 App 对象保持原选择，启动后的应用和窗口通过发现接口取得。`app.activate()`、`app.getWindows()` 和 `app.getWindow(windowId)` 操作选定的应用；`getWindow` 返回对象时不发送原生请求；窗口校验遵循各提供方的规则。进行任何截图或指针输入前，必须选择应用及其一个窗口。元素操作前须显式读取 `app.getAccessibilityTree()` 或 `window.getAccessibilityTree()`。AX 读取失败时仍可截图。读取应用或窗口时，可以单独传入 `maxElements` 或 `maxDepth`。省略的参数使用当前平台配置。在单个 API 实例内，门面按应用句柄保存一份当前辅助功能快照，该句柄的所有应用对象和窗口对象共享它，包括重复选择；每次新读取都会使上一份快照失效。元素操作使用最新快照 ID，因此调用方应使用最新树中的元素 ID，不应假定旧 ID 仍指向同一控件。元素 ID 是不透明字符串。macOS 和 Windows 共用的原始 `getState` 结果可返回 `hasUnreadableElements: true`，表示本次树中有未能读到的元素。其他情况下可省略该字段。节点数或深度达到上限时，由 `truncated` 单独标记。

`getAccessibilityTree({ showDiff: true })` 请求查看与上一次可比较的观察之间的变化。省略 `showDiff` 或传 `false` 可读取完整树。原始 `getState` 接受相同参数。

通过 `getActionSchema(action)` 查询动作的参数 JSON Schema。

键盘方法可在 provider 声明的作用域中使用；每个作用域内的输入投递由 provider 负责。连接丢失会使其句柄和坐标失效。操作期间连接丢失时，该调用会同时报告操作错误和清理错误（如有）。待该调用完成连接清理结算并返回后，如果按键和鼠标按钮的释放状态允许恢复，下一次显式调用 `getCapabilities()` 即可打开新连接。再次输入前，应重新选择应用并读取新状态。截图图像错误会保留失败阶段和附件错误码。请求参数校验失败时，在分派前返回包含方法、参数和要求的可读消息。

通过 `connectCua(() => tools.cua)` 连接 PTC，或将自定义分派器传给 `createCuaApi(dispatch)`。观察方法返回结果供程序使用。需要展示时，调用 `inspect(await app.getWindows())` 或传入筛选后的值。`window.getScreenshot()` 返回 `Image`，其 `path` 指向程序可读取的附件文件，`width` 和 `height` 是图片的像素尺寸。使用 `inspect("操作前", before, "操作后", after)` 展示选中的截图，从 `window.windowId` 读取窗口 ID。

`tools.cua` 的截图操作在 TypeScript 程序中返回 `Image`。宿主侧的规范化截图结果包含编码图像数据与持久的 `attachment` 引用；原生渲染器将坐标元数据和图片投影为模型内容。截图前要求附件服务可用，且已配置 `screenshotTarget` 或当前模型路由声明图片输入。图片接入或保存失败会拒绝调用。 失败调用带有结构化标识：原生与 Host 拒绝使用 `NativeError` 及原生或 Host code，例如 `APP_ACCESS_DENIED`、`NATIVE_TIMEOUT`，模型不支持图片输入时为 `MODEL_DOES_NOT_SUPPORT_IMAGES`，它仍属于 `NativeError`，因为这是本包唯一的错误类，其 message 也与所有 `NativeError` 一样带 `CODE: ` 前缀；缺少 Agent、附件服务或模型路由时使用 `ToolContextUnavailableError`；参数 schema 无法检查的参数错误使用 `ToolArgsError`；调用方取消后的原生取消记录为 `AbortError` 与 `ABORTED`。对象桥接保留截图字节和已校验的元数据，不重复上传或输出同一张图片。 `screenshotTarget.maxBytes` 是编码字节硬上限；继续缩图后，截图坐标使用最终编码尺寸。

应用授权发生在启动、观察、截图和输入之前。会话许可按对话和应用身份持久化，重启 DSH 或关闭 Computer Use 后仍可复用。受委派的子智能体沿用根对话的会话许可；分叉对话、侧边对话和其他对话需要单独授权。受委派子智能体选择根对话尚未批准的应用时，会以 `APP_APPROVAL_UNAVAILABLE` 失败，并提示通过 `send_message` 给根智能体发消息，由根智能体为共享会话请求授权。长期许可要求平台提供可复用的应用身份。在挂载了 `ui-cua` 的配置（如 Web 和 Desktop）中，应用访问与系统输入审批会超时，并在拒绝按钮上显示倒计时；其他组合忽略该超时并无限期等待。`approvalTimeoutMs` 默认为 30000，可设为其他正整数毫秒数，设为 `false` 则无限期等待。切换到该会话、在卡片内移动指针或通过键盘操作卡片后，Host 会取消本次超时，仍需用户明确授权。profile 首次选择应用前显示的一次性功能介绍使用同一超时，倒计时显示在「知道了」按钮上；超时后介绍关闭且不保存，下次选择应用时会再次显示。用户手动关闭介绍后，同一次调用中随后出现的应用访问审批不再超时。审批超时分别返回 `APP_ACCESS_TIMED_OUT` 或 `SYSTEM_INPUT_APPROVAL_TIMED_OUT`，不保存或缓存拒绝记录。拒绝或撤销会关闭受影响的 Agent 连接，因此旧对象必须重新选择目标。取消、超时或重新连接后均不重放输入。

动作返回 `dispatched` 布尔值；`mouseMove` 还会返回 `hoverRoute` 和 `systemPointerMoved`，`show()` 还会返回 `windowId` 和 `foregroundChanged`。请读取新状态以验证结果。截图和指针操作只能通过显式窗口对象使用。坐标操作默认使用最近返回截图中的像素；成功读取覆盖该窗口的 AX 或取得截图后，传入 `normalized: true` 可使用 0～999 的整数坐标。仅选择窗口不会建立该观察。数值除以 1000 后按窗口尺寸缩放，并限制在窗口内。Host 在返回截图前解析附件归一化和当前模型的图片缩放规则，再将输入换算为提供方的原生窗口坐标。窗口尺寸变化会使截图映射失效，绝对坐标遇到 `SCREENSHOT_REQUIRED` 时需要重新截图。窗口缩放后以 `WINDOW_CHANGED` 拒绝旧坐标；单纯移动窗口不改变窗口内坐标。调用 `win.mouseMove([dx, dy], { moveBy: true })` 发送相对位移。两个分量均为带符号的 32 位整数，x 为正时向右，y 为正时向下。`moveBy` 和 `normalized` 不能一起使用。传入 `moveBy: true` 时，TypeScript 和运行时校验都会拒绝元素 ID。位移无需先截图或读取辅助功能树。默认只向窗口发送事件，显式传入 `useSystemInput: true` 才使用系统鼠标。按住鼠标键时，每次移动都要使用与按下时相同的 `useSystemInput` 值，否则返回 `INPUT_BUSY`。系统位移获批后，macOS 在激活应用前检查指针是否在选中窗口内。如果指针在窗口外，这次调用会返回 `POINTER_OUTSIDE_WINDOW`，不会激活应用或发送位移。Windows 要求目标窗口位于前台，允许指针在窗口外。

优先选择能完成任务且对用户打扰最小的操作。四级表示在后台操作，无需恢复窗口、切换焦点或使用系统鼠标键盘。先在后台读取辅助功能树。如果目标控件的默认动作能完成任务，优先调用 `invoke(id)`。调用该动作通常无需把应用切到前台，也绝不会移动鼠标指针。三级打扰用 `window.show()` 在后台恢复最小化窗口。二级打扰用 `app.activate()` 将目标应用切到前台。一级打扰用 `useSystemInput: true` 操作系统鼠标或键盘。

允许请求后，支持系统输入的提供方允许 `mouseMove`、`toggleMouse`、`click`、`drag`、`pressKey` 和 `sendKeyEvent` 传入 `useSystemInput`。`true` 请求系统键鼠输入，省略或传 `false` 保留提供方的默认方式。`pressKey(key, modifiers, options)` 和 `sendKeyEvent(key, direction, options)` 的选项是第三个参数。

要在两次调用之间保持按下状态，可先调用 `win.toggleMouse('left', 'down')`，再对同一窗口调用 `win.toggleMouse('left', 'up')`。左键、右键和中键均可单独按下或松开。每次调用只在当前指针位置发送一个事件。

`click(target, { holdMs: 800 })` 按住鼠标按钮 800 毫秒后松开。`holdMs` 仅适用于 `click`；它接受非负整数，双击时应用于每次按下；0 表示按下后立即松开，不额外等待。提供方配置 `maxClickHoldMs` 限制显式按住时长，默认 5000 毫秒。指定时长后使用鼠标事件；省略时保留普通点击行为。按住时间计入操作超时，取消或超时会松开按钮。已接收的输入无法撤销；辅助进程被强制终止时无法保证松开。

### 对话中的操作行

Web 对话把每次 `cua` 调用显示为一条简短的操作标签，模型直接调用或由 `cua_run_code` 程序发出的调用都适用。标签在各个状态下用同一说法指明操作，例如**点击**或**截图**。图标把操作分为几类：光标表示对屏幕上已有内容的操作，键盘表示输入内容，取景框表示截图，窗口表示查找、打开或读取应用。失败或被停止的调用会附带结果，例如**点击 · 失败：…**。标签后附带操作所用的内容。输入、粘贴、选中、搜索或设为值的文本放在引号内，只保留首行且最多 200 个字符，被截断时以省略号结尾；其他值以 JSON 显示，应用选择器按原样显示。触发元素的默认操作和执行指定操作都显示为**执行操作**，不附带操作名称。按键使用被控电脑的键盘写法，字母一律大写：macOS 上为 `⇧⌘S`，Windows 上为 `Ctrl+Shift+S`。只有一种系统接受的修饰键名称决定写法；否则由已启用的原生 provider 决定，两者都未知时使用 Windows 的按键名称。滚动显示方向和行数，例如**滚动 · 向下 3 行**。点击、拖动和鼠标按键操作在标签中指明右键或中键，点击和拖动还把按住的修饰键放在标签前，例如 **⌘ 中键点击**。`holdMs` 大于 0 的点击在标签中注明按住，例如**点击并按住**。查询为空的搜索显示为**列出所有应用**。读取无障碍树时，标签指明读取范围以及是否只读取变化，例如**读取应用内容**或**读取窗口变化**。把光标放到文本前后的选择操作显示为**将光标移到文本前**或**将光标移到文本后**，并附带引号内的文本。没有对应标签的方法显示**电脑操作**和方法名。展开一行可查看记录的参数和结果。成功的截图改为显示所截取的图片，点击图片可查看原图。已存储的图片无法加载时，以及未加载[附件展示插件](../../client/ui-attachment/README.zh.md)的组合中，该行仍显示记录的参数，以及列出图片名称和尺寸的结果；每次展开时会再次尝试加载图片。

<a id="permission-controls"></a>
### 权限控件

应用授权卡片包含**风险提示**标签。悬停、通过键盘聚焦或轻触该标签，可阅读保留格式的卡片，了解对已授权应用的后台访问、各应用的自动化规则和可能的账号限制，以及通过 DeepSeek Harness 停止操作的方法。指针移入卡片后，可以继续阅读和选择文字。

Computer Use 详情页的权限与偏好卡片使用共享设置卡片材质（`--dsw-radius-lg`、`--dsw-alias-settings-card-fill` 与 `--dsw-alias-settings-card-stroke`），组件列表和来源信息保留 l3 边框，区块间距为 32px。应用名称徽标保留 l1 边框。

在 macOS 或 Windows 的“插件”页打开“内置插件配置”中的“自动电脑操作”。16:9 预览图位于插件简介右侧，详情区较窄时移到简介下方。介绍区的**启用插件**或**停用插件**按钮将选择保存到当前 profile 的 `ui-cua.enabled`。启停失败时，临时提示只显示“启用失败”或“停用失败”。启用时加载平台驱动和投屏，关闭时撤回工具并保留应用授权。在 macOS 上，“系统权限”先说明运行所需权限，再将辅助功能和屏幕录制放在同一个边框内。每条权限要求显示责任应用的名称和图标。“申请权限”将所选权限和当前界面语言交给 provider；原生拖动引导由 [macOS provider](../cua-macos/README.zh.md)负责。“已允许”描边按钮打开设置以撤销权限；未知状态使用“未确认”。应用访问授权保持独立分组。

macOS 上在“系统权限”下方、Windows 上在平台说明下方展示独立的**偏好设置**分区，按顺序排列**显示实时预览**、**显示操作动画**和**允许请求使用系统鼠标和键盘**。已加载显示窗口预览的插件（如[应用投屏](../app-cast/README.zh.md)）时，**显示实时预览**默认开启，并将开关取反写入当前 profile 的 `ui-cua.blockPreview`（`cuaPreviewPreference.register()` / `previewAvailable()`）。预览依赖桌面端的帧转发，因此只有桌面端显示这项设置。已加载显示操作动画的插件（如[自动电脑操作动画](../cua-animations/README.zh.md)）时，**显示操作动画**默认开启，并将开关取反写入 `ui-cua.blockAnimations`（`cuaAnimationPreference.register()` / `animationsAvailable()`）。切换这两项显示偏好不会更新模型工具，也不影响系统输入授权和已取得的应用句柄。

macOS 和 Windows 的**允许请求使用系统鼠标和键盘**开关都默认开启。除非原生提供方设置了 `requireSystemInputApproval: false`，否则每次会话首次请求系统输入时都需要用户授权。一级打扰的说明会告诉模型当前能否申请系统输入。关闭时，模型看到的接口说明和工具参数会隐藏 `useSystemInput`。显式传入该参数会在询问用户和发送输入前报错，之前获准使用系统输入的会话也受此限制。开关写入当前 profile 的 `ui-cua.blockSystemInput`。签名和辅助程序配置保存在原生提供方。原生提供方显式设置的 `blockSystemInput` 优先，开关会显示为只读。如需在面板中管理已有策略，将该字段移至 `ui-cua`。切换开关会更新模型工具，清除会话中的系统输入授权，之前取得的应用句柄也会失效。切换期间，权限页面仍可读取系统权限和应用授权。

启用自动电脑操作后，设置页顶部先介绍后台自动化能力和使用注意事项，再建议用户在需要配合其他工具操作已授权的应用时选择智能体模式，并提示可在**设置 → 会话模式**中将其设为默认。macOS 在“系统权限”下提供辅助功能和屏幕录制授权操作；Windows 不展示系统权限分区，改为在顶部说明上方展示当前异常警告（辅助程序连接失败、桌面锁定或不可用、窗口截图不可用），并在顶部说明与智能体模式建议之间说明保持桌面解锁与普通用户权限限制。

进入页面、返回窗口和操作结束后会刷新状态。系统权限检查失败直接显示在分组标题下方，附带排查建议与“重试”，同时将上次观测标为未确认。打开设置或申请权限不代表授权完成。原生引导、配置和本地化恢复提示由 provider 负责。

系统权限操作作用于运行 DSH 的电脑。远程访问时，请在该电脑上完成授权。

会话面板通过 `sessionPanelActivities` 新增「自动电脑操作」活动分栏（`id: 'computer-use-apps'`、`order: 400`，在 `conversation.session.panel.activity.icon` 注册光标图标并在会话岛上显示运行中的应用数），列出当前运行中的会话（含其子智能体）通过自动电脑操作访问过的应用。即使中间创建者已离线，托管 subagent 的操作也会汇总到所属树的根会话面板中。列表来自 `cua-session-apps` [客户端资源](../../client/resources/README.zh.md)，由指定了窗口或调用 `launchApp` 的实时 `cua/operation-submit` 事件流式推送（因此应用在首次有效操作、权限已确认后出现），按应用去重并按最近操作倒序排列，在 Agent 销毁时清空，因此恢复会话后重新开始。每行显示应用名（`appName`）。当存在句柄尚未关闭且最近 60 秒内操作过该应用的会话当前处于运行中（60 秒窗口内可跨回合启停）时，行状态为 `running` 并在行尾与悬停卡显示**操作中**；当前会话（当其作为 subagent 树根时还包括树中任一存活托管后代）仍持有有效句柄但不满足运行中条件时为 `done`（仅选择了应用的 subagent 也计入），传入最近有效操作时间戳（展示相对时间）并在悬停卡显示**空闲**；不再持有有效句柄时为 `inactive` 并在行尾与悬停卡显示**已结束**，由[会话面板](../../client/ui-session-panel/README.zh.md)统一渲染悬停详情、数量徽章与折叠。每行通过 `cua-app-icon` 客户端资源按会话和应用 ID 读取图标；Host 在当前会话及其根会话面板的活动行里保留最近一次操作所用的原生图标路径，客户端仅在成功获得原生 PNG 图标时设置条目的 `icon`，加载中或无图标时留空以使用会话面板默认状态图标。该活动依赖资源服务与 `sessionPanelActivities`，在会话产生首次有效操作前不显示。

从插件列表或详情页启用后，系统权限尚未就绪时会显示设置引导，提供“稍后”和“前往设置”。新会话的默认模式可在全局设置的“会话模式”页面选择。

“已保存的应用权限”分区展示“始终允许”和“始终拒绝”的应用（勾选“记住对此应用的选择”后保存的决定）。未勾选“记住对此应用的选择”时的拒绝仅对本次请求生效，后续请求仍会弹出确认框，不会写入此页面。会话授权在其对话及其委派子智能体中生效，详情页不展示这类应用。对已允许应用点击“再次询问”仅移除其已保存的始终允许决定，不打断已获得该应用权限的运行中会话；其他会话及后续新会话再次请求该应用时会重新询问。对已拒绝应用点击“再次询问”会清除该应用的持久拒绝记录与各会话的拒绝记录，使后续请求重新询问且不直接授予权限。

平台提供方可以随每次选择报告权限属性。同名属性存在相同值时，选择即匹配已保存的决定，匹配后该选择的属性值会加入这项决定，因此后续选择可以通过中间选择补充的值匹配。不提供属性的提供方（包括 macOS）只按授权 ID 匹配。匹配不会把会话授权变为始终允许。通过共同属性关联的决定在页面中显示为一项，“再次询问”作用于其中全部记录。属性不在界面中展示。

`ui-cua` 保存总开关 `enabled`（默认开启）和权限页设置 `blockSystemInput`、`blockPreview`、`blockAnimations`。平台驱动管理原生配置。

<a id="simulate-user-input"></a>
### 模拟用户输入

要测试智能体受到打扰时的反应，请为模拟用户和被测智能体分别启动一个 Harness 进程。只在模拟用户的原生 CUA 提供方设置 `simulateUserInput: true`。提供方启动时会记录警告，该设置对使用它的所有会话生效。默认值为 `false`。已有提供方时，在它的 `config` 下添加此项即可。以下示例通过启动补丁为模拟用户的 `sdk` 配置添加 CUA。Windows 上将插件名换成 `@deepseek-ai/dsh-cua-windows`。

```yaml
- insert:
    - id: cua-provider-registry
      name: '@deepseek-ai/dsh-computer-use'
    - id: cua
      name: '@deepseek-ai/dsh-cua-macos'
      config:
        agentPreset: false
        simulateUserInput: true
```

两个进程必须共用同一个 helper。请使用同一份安装包，或让两个进程的 `helperPath` 指向同一份支持模拟输入的可执行文件。不同 helper 之间不共享模拟输入记录。两个进程都需要获得目标应用的访问授权。使用 SDK 时，如果没有可复用的授权，请配置用户问答处理函数。

先让被测智能体读取目标窗口的辅助功能树或截图，再让模拟用户在 `recentActivityWindowMs` 到期前点击该窗口，默认监视时长为 30 秒。下次请求模型时，窗口活动提醒会将这次操作归为外部输入（`external-input`）。提醒不区分模拟输入和其他外部输入。采集评测数据时，请标明参与模拟的双方。

模拟操作会重置其他连接的 `all` 空闲时间。键盘事件和粘贴还会重置 `keyboard` 空闲时间。读取操作不计入输入。关闭窗口监视后，空闲检查仍然生效。每条连接只忽略自身的模拟输入。新连接和重连后的连接都会计入上一条连接的近期输入。真实用户输入、授权、输入方式和工具日志保持原有行为。

<a id="computer-use-skill-switch"></a>
### computer-use skill 开关

挂载了 skill（技能）注册表时，原生提供方默认注册 [`computer-use` skill](#model-experience)。要关闭它，请在 `$DSH_HOME/cordis.patch.yml` 中将提供方的 `offerSkill` 设为 `false`。以下示例适用于 macOS，Windows 上请将 `cua-macos` 换成 `cua-windows`。补丁会替换整个条目的配置，因此示例重复了 Web 和 Desktop 配置自带的设置；条目中已有的其他设置也请保留。

```yaml
- id: cua-macos
  config:
    agentPreset: ptc
    offerSkill: false
```

默认情况下 `progressiveDisclosure` 为 `true`：当挂载了 skill 注册表（`skills`）、Agent 可见 `skill` 工具（直接调用或在 `run_code` 内通过 `tools.skill` 调用），且 `computer-use` 解析为本提供方的模型可调用 skill 时，系统提示词仅保留简短的加载指引，提示先调用 `skill({ name: "computer-use" })` 按需获取完整 API 参考、bridge 初始化与平台规则（其中 `offerSkill` 独立控制是否将行为规范一并纳入该 skill）。在提供方配置中将 `progressiveDisclosure` 设为 `false` 即可恢复在系统提示词中全量内联。

-----

<a id="understand-the-implementation"></a>
## 理解实现

声明 `systemInput: true` 的提供方必须支持上述六个方法的显式系统输入，包括系统点击和拖动期间的键盘修饰键。共通层使用 `requireSystemInputApproval` 控制会话授权，校验参数并拒绝子任务请求系统输入，再调用提供方。授权通过后，先尝试隐式激活目标应用再派发操作，若自动激活失败，则保留会话授权并以包含激活失败详情的 `SYSTEM_INPUT_APPROVED` 结束该次调用而不发送输入，让 Agent 先排查失败原因并复核窗口状态后再重试。未声明此能力的提供方拒绝该选项，不接收新增原生参数。

权限响应标识所属平台，并且只报告该平台能够观察到的状态。共享页面显示这些观察结果支持的控件。平台尚未确认时显示通用观察和输入项，不提供系统操作。原生提供方使用预先构建的辅助程序。如果[源码构建](../../../docs/development.zh.md#cua-helper-build)显式跳过了辅助程序且未设置 `helperPath`，提供方会发出警告，不注册服务和工具。

<details>
<summary>共享执行与平台职责</summary>

实现 `CuaBackend.heldInputState` 的提供方通过 `getHeldInputs({})` 返回当前连接的持有记录，通过 `releaseHeldInputs({})` 释放这些输入并返回结果。原生记录负责保存实际按键或按钮、目标、进程身份和输入方式。成功结束的 `run_code` 和 `cua_run_code` 查询这些记录，仍有输入按住时添加 system reminder；DSH 和 MCP 的正常程序结束和回合结束均保持输入。DSH 通过已记录的额外上下文传递提醒，MCP 通过工具响应传递。macOS 和 Windows 都实现了这套协议。能力方法列表保持静态。

每个 Agent 使用独立的原生输入连接，多个程序和回合可以复用这条连接。DSH 收到停止请求或模型报错时启动清理。原生释放尚未确认时，Agent 可以结束回合，`whenIdle()` 也可以返回。后续 CUA 调用等待清理结果。程序执行成功后，如果最终工具结果失败，CUA 立即清理这次调用所属的输入。原工具错误可以先返回，清理失败会另行报告。确认释放后，DSH 为模型记录释放提醒，并撤销仍在队列中的旧持有提醒。清理失败会通过 `agent/error` 单独报告，并禁用该任务后续的 CUA 操作。程序失败或取消、执行中的 MCP 请求收到取消、环境重置、连接关闭和提供方卸载，各自等待清理完成。

[授权存储](src/permission-store.ts)复用 `storageDomain` 和配置的后端。默认 JSON 后端写入 `$DSH_HOME/storages/cua_permissions_<sha256>.json`，摘要对应 profile 的真实目录。每次授权检查在 profile 文件锁内打开并读取最新状态，随后关闭存储域；原生操作使用单独的应用锁。不同电脑或 PID 命名空间不能共享这把锁。

Host 插件可通过 `emit` 事件 `cua/operation-submit` 观察 CUA 的操作。CUA 每向原生客户端提交一次由 Agent 发起的操作请求就发出一次，轮次内外都发；参数带应用句柄的操作在应用授权放行之后发出。内部准备请求不触发该事件，包括系统输入授权通过后恢复目标焦点的隐式 `activate`；若隐式激活失败，监听器既看不到激活尝试也看不到后续输入。`sessionId` 和 `method` 标识会话和操作。参数不带应用句柄时省略 `target`；否则 `appId` 和 `appName` 标识放行该操作的授权决定所对应的应用，参数指定窗口时 `windowId` 是提供方签发的窗口标识。`useSystemInput` 只出现在 `mouseMove`、`toggleMouse`、`click`、`drag`、`pressKey` 和 `sendKeyEvent` 上：true 表示系统键鼠输入，false 表示提供方默认方式；松开鼠标按键时省略该字段，因为松开沿用按下时的方式。该字段表示请求的方式，不表示实际效果：`mouseMove` 的回复报告实际路线和系统指针是否移动。`finished` 在这次原生请求结束时兑现，无论成功、失败还是取消。成功的 `activate` 或 `show` 报告了它带到前台或恢复的窗口时，兑现的值带有 `windowId`，监听器因此能跟上参数里没有指明窗口的操作；其他请求兑现的值为空。监听器失败只记录日志，不影响操作。

第二个事件 `cua/operation-prepare` 在原生 helper 做完所有能在执行前拒绝请求的检查之后触发；操作此后仍可能失败。只有提交请求时该事件有监听器，CUA 才向 helper 要这一帧，因此没有监听器的 Host 与 helper 之间的帧和以前相同，任何操作都不会被推迟。被 helper 拒绝的请求不触发事件。它是 `parallel` 事件：`sessionId` 和 `method` 标识会话和操作，参数指定了窗口时 `windowId` 是该窗口。`input` 描述操作即将发送的输入。`mouseMove`、`click`、`drag`、`scroll`、`setValue`、`performAction` 和 `invoke` 指定窗口时，它是 `{ type: 'pointer', x, y, gesture }`：落点和手势（`move`、`click` 或 `drag`），坐标系与该操作自身的 `x`、`y` 参数相同。按元素的操作报告元素的中心点。没有指定窗口，或落点在窗口之外的操作不带指针输入。`pressKey` 和 `sendKeyEvent` 的 `input` 是 `{ type: 'key', key, modifiers, direction }`，只有 `sendKeyEvent` 带 `direction`；`typeText` 和 `paste` 的是 `{ type: 'text', text }`。其他操作不带 `input`。只有带指针输入的操作会等待：helper 等所有监听器结束后才执行，最多等两秒；请求截止前一秒再减去点击或拖拽自身所需的时间早于这个时刻时，等到那时为止；剩余时间不足时仍触发事件，但不等待。等待期间请求不占用 helper 的桌面队列，其他连接的请求照常执行。等待结束后它重新排队，helper 把所有检查再做一遍：窗口移动或改变大小的操作以 `WINDOW_CHANGED` 失败；被某项检查拒绝的操作（例如用户重新开始操作，或窗口不再位于前台）以该检查的错误失败。两种情况都不发送任何输入。其他操作，包括按键和鼠标按键的释放，都立即执行，与监听器是否结束无关。`typeText` 和 `paste` 的文本按 Agent 提交的原样交给每个监听器，其中可能包含密码等机密；只装载可以接触这些内容的监听器。监听器失败只记录日志，不影响操作。

旧 `allowedApps` 只在首次访问存储时导入，迁移后不再应用。确认权限页显示正确后，可以删除旧配置。持久授权、记住的拒绝和允许再次询问均持久化，页面仍不显示仅对某个会话生效的许可和单次拒绝。只有 profile 的权限存储支持持久化时，Host 才提供并接受记住允许或拒绝的选择。没有 profile 的独立组合只保留进程内决定；有 profile 但缺少域存储的组合会拒绝授权操作。

授权记录中的可执行路径是可选的展示信息。缺少可执行路径时不显示路径提示；图标查询优先使用 `iconPath`，否则使用可执行路径。两者都缺少时显示不可用图标，应用名称和再次询问操作仍然可用。已有存储记录保持有效，缺少路径的新记录需要支持可选字段的读取方。存储失败仍会拒绝授权和操作，不会改用临时许可。

每条记录保留原授权键，并可保存 `attributes`：从带提供方前缀的属性名到值列表的映射，其中包含保留的 `cua.id` 列表，记录已匹配的授权 ID；原生结果不能提供 `cua.id`。[application-identity.ts](src/application-identity.ts) 计算关联分组。句柄绑定到选择时确定的记录，依次优先已保存拒绝、已保存授权，然后是决定所属会话的拒绝、最后是该会话的授权。清除已保存决定会在同一次存储事务中更新组内全部成员。同一 Agent 属性重叠的并发选择会等待先前的决定。同一对话的多个 Agent 同时首次选择已设为“始终允许”的应用时，共用一条会话授权。

权限 Remote 还通过 `ptcConfiguration()` 和 `enablePersistentPtc()` 提供共享 PTC 运行时的持久化状态查询。查询读取 `ptcRuntime?.retainsState` 并返回 `{ persistent }`；`enablePersistentPtc()` 在共享运行时已持久化时直接成功，否则拒绝，不支持动态开启持久化。此设置独立于系统权限和应用授权。

提供方将准备好的 helper、连接工厂、指引回调和启动能力传给 [installCua](src/index.ts)。[NativeClient](src/native-client.ts) 负责请求关联、字节上限、取消确认和失败处理。平台连接器负责启动和连接清理。其带类型的启动失败在请求写入和连接关闭时保留错误码及诊断。共享执行器为每个 Agent 保留一个连接，并在销毁时等待进行中的图像写入。提供方可通过 `windowRead` 获取窗口读取所用的授权连接，并在读取成功后接收原生回复。平台读取 helper 缓存的窗口活动时，会在查询前后核对应用授权，无须等待正在执行的桌面操作。

共享执行器将当前生效的 `systemInput` 值传给 `CuaBackend.getGuidance(kind, systemInput)`。其中 `kind: 'raw' | 'standalone'`，分别返回原始 `cua` 调用和 `cua_run_code` 程序的操作指引；两种形态可以返回相同文本。共享 CUA 为两份结果统一补充对应能力的权限指引、配置的 AX 读取默认值和最大点击按住时长。

提供方通过 `NativeClient.registerCleanup(cleanup)` 注册归连接所有的资源清理；返回的 disposer 用于注销回调。连接仍可发送请求时，回调收到 `canRequest: true`，通过 `requestCleanup()` 执行原生清理，并等待确认后返回。连接被强制关闭后，`canRequest: false` 只允许清理本地状态。程序结束和连接关闭都触发清理时，每项资源复用同一个已缓存的清理 Promise。

原生清理期间到达的请求等待清理确认后再发送。等待期间取消的请求不会发给 helper。正常关闭连接会等待已注册的清理结束。原生清理被拒绝或超时会使连接及其句柄失效；连接释放仍会继续，清理失败也会被报告。普通原生请求超时仍然请求取消，并在 `graceMs` 内等待确认。提供方卸载会等待自己持有的 CUA 程序结束；使用原始 `cua` 的 PTC 程序可在释放其持有的输入后继续其他工作。

`agentPreset` 默认为 `ptc`。提供方为使用匹配预设的 Agent 注册原始 `cua` 和 PTC 指引，为其他 Agent 注册 `cua_run_code` 及其指引，包括 SDK、headless 和 ACP 等没有预设注册表的 profile 中的 Agent。每个 Agent 的根注册表决定模型可以调用哪些工具。基础注册的所有者使用 `agent/created`、`agent-preset/selected` 事件、可选 preset 注册表的加载与卸载和 Agent 自有作用域，也处理提供方加载前已存在的 Agent。它按身份同步替换每组工具及提示词：注册原始定义，或引入私有程序注册表；程序服务不可用时只撤回程序注册表，保留原始工具的注册。preset 选择或注册表变化后，某个 Agent 的更新失败时只记录警告，不影响其他 Agent 的更新。Agent 销毁会移除其注册并释放保留环境，提供方卸载还会释放专用 CUA 运行时。设置 `agentPreset: false` 可改为全局注册原始 `cua` 工具；没有 preset 的 Host 挂载 PTC 根注册表时，需要这项设置才能提供 `tools.cua`。Host 负责权限、本机连接和取消；preset 定义保持不变。

`cua_run_code` 是一个私有 [PTC 工具注册表](../../core/tool-registry-ptc/README.zh.md)的条目，每个程序模式 Agent 的作用域都引入该注册表，注册表使用 CUA 提供方持有的一个隔离 Node 运行时。每个 Agent 通过自己的 `stateOwner` 选择独立的保留进程。CUA 在该运行时注册环境初始化程序，为每个新进程安装一次 `cua`（包括临时提权执行），并附加 `cuaPrograms.registerExtension` 注册的工具绑定与初始化语句；扩展变化时重建运行时栈。初始化程序的所属作用域只依赖运行时，程序工具的依赖重载时仍保留这项注册。先销毁程序工具并等待其执行结束，再注销初始化程序并关闭运行时。该注册表绑定私有 `cua` 操作工具及已注册的扩展，并保留嵌套策略检查、guard、日志、取消和截图交付。私有工具不会出现在模型可直接调用的工具列表中。程序模式启用期间，提供方发布 `ctx.cuaPrograms`：`release(agent)` 就是运行时对该 Agent 的 owner release，因此其程序进程退出，仍在运行的程序以中止失败，下一次程序在新进程中由初始化程序重新创建 `cua`，应用授权和本机连接则保留；释放结算之前运行时会拒绝该 Agent 的程序，因此由调用方把它们挡在后面；`screenshotRequestTarget(image)` 返回已配置的 `screenshotTarget` 为某张已存储截图选定的请求图片目标，使在模型请求之外转发截图的宿主交付程序观察到的那一版；`registerExtension(extension)` 注册私有工具绑定与初始化语句直至释放。

每个注销函数只移除本次扩展注册，重复调用无效。同一扩展对象的多次注册共用一个工具和初始化器。首次注册和最后一次注销时，运行时会重载。扩展变更时，程序模式的 Agent 会等最新运行时就绪后再完成创建。重载失败时，提供方记录错误，创建该模式的 Agent 和调用 `release(agent)` 都会报错。重载或卸载沙箱时，若移除初始化器失败，恢复沙箱后程序工具仍不可用。程序模式的 Agent 创建和 `release(agent)` 都会报告该错误，直到下一次扩展变更或提供方卸载时重试清理成功。提供方开始卸载后停止重载。`workingDirectory` 不可用期间，`release(agent)` 仍能重置持久进程。卸载沙箱或 CUA 提供方期间，已取得 `cuaPrograms` 的调用方仍可调用 `release(agent)`，并等待该 Agent 的进程退出。

[操作 schema](src/protocol.ts) 定义模型参数，以及 Host 补充的请求字段。[原生观察](src/native-observation.ts) 解析窗口回复的私有字段，更新坐标记录后返回公开结果。原生实现在执行时检查目标身份、窗口几何、资源上限和操作系统访问条件。授权存储独立于原生协议保存持久许可。

对象门面（[src/api.ts](src/api.ts)）构建共享的 `CuaSurface`，并从它派生 `CuaApp` 和 `CuaWindow`。派生工厂注入作用域参数以及该作用域的辅助功能和键盘检查；共享基类不为仅属于应用的能力分支。在单个 API 实例内，门面按 `appHandle` 保存一份当前辅助功能快照，该句柄的所有应用对象和窗口对象共享它。选择对象不改变当前辅助功能快照。每次显式调用 `getAccessibilityTree()` 在分派前使上一份快照失效，元素操作使用最新快照 ID。只有 `CuaWindow` 可以截图或发送指针输入。

提供方启动能力在安装时固定：平台、方法、应用级辅助功能、键盘作用域、浏览器支持和坐标空间。原生 `getCapabilities` RPC 只报告运行时权限和会话锁定状态；`installCua` 为模型可见结果合并两层。原生 RPC 仍是通用操作表示，而不是能力清单，因此 provider 指引说明其平台支持的动作。

通过 `await cua.getCapabilities()` 返回的 `methods` 和 `keyboard` 确认支持的操作和输入范围。`pressKey(key, modifiers?)` 在按住所列修饰键时按下并释放一个键；`sendKeyEvent(key, direction)` 只发送一次按下或抬起。`typeText` 和 `paste` 在 provider 声明的键盘作用域内传送字面文本。键盘修饰键名称是 provider 解释的普通字符串。


平台提供方从 `@deepseek-ai/dsh-cua/config` 导入 `CuaConfigFields` 来扩展共享配置。根 Host 入口导出 `installCua`、`CuaConfig` 和供 Typert 发现的 `CuaAccess` 服务，`apply()` 提供 `ui-cua` 的系统输入偏好和预览偏好。`/client` 通过现有模块加载器加载权限界面。Host 和 Client 使用独立编译项目，headless 导入不会加载 React、CSS 或浏览器注册。`/api` 提供应用、窗口 API 及其类型；`/bridge`、`/native-client` 和 `/protocol` 保留运行时和平台消费者。`/types` 仅导出生成 Remote 声明所需的命名类型，Client 使用包内类型。`/typert` 提供 Host 反射，`/remote` 提供浏览器描述和编解码，权限判断仍由 Host 执行。

可选浏览器插件挂载原生 provider 的权限 Remote，注册内置插件配置项和权限引导。系统权限始终可见，未加载的字段保留占位；平台确认后按平台展示对应说明。系统权限、应用列表和应用图标分别查询，结果返回后各自显示。应用名称和操作按钮不等待图标，图标位置保留空位。用户操作按顺序执行，不等待尚未完成的查询；卸载时等待操作和查询全部结束，再释放独立持有的 Remote 挂载。已知查询错误在管理操作或重试期间保持可见，操作按钮禁用。查询错误只显示在对应部分，启用引导只等待系统权限结果。注入层独立于页面观察插件管理操作。组合包和组件行变更会暂停权限查询，并使进行中的结果失效；操作结束后即使页面已关闭，也会重新查询。已知错误保留至读取成功；卸载后的迟到结果会被丢弃。首次读取系统权限失败时，控制器会查询主机插件清单以识别已启用的 Windows 提供方，使启动失败仍按 Windows 警告布局展示。该查询也失败时，页面以查询失败原因替代原生查询错误，并提供重试。重新连接后会刷新状态。进入页面、窗口聚焦或操作完成后读取当前授权存储。操作提示挂载到 shell overlay，关闭页面后仍可显示。provider 负责权限检查、持久授权和取消；浏览器不保存授权决定。
</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [macOS 提供方](../cua-macos/README.zh.md)
- [对象接口](src/types.ts)
- [授权存储迁移](../../../docs/upgrade-guide/v0.2.1-rc.2/cua-consent-storage/guide.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

### 已授权的应用操作

#### 模型可见内容

默认配置下，智能体模式在 `run_code` 内提供 `tools.cua`。聊天模式不提供任何 CUA 工具。传统模式、极简模式以及未组合预设的 Agent 使用 `cua_run_code`。工具描述包含“The global cua object is ready to use; retain application and window objects across calls.” 模型指引介绍对象 API。Agent 带历史启动时，提醒会点名受影响的程序工具，并要求模型重新创建对象句柄。运行时关闭已有的持久环境后，该 Agent 下次能直接或通过 PTC SDK 调用该程序时会收到同一条提醒。PTC 指引包含桥接初始化模板：持久模式初始化一次，非持久模式在每次程序开始时初始化。程序绑定 `tools.cua` 用于分派；普通工具在 `cua_run_code` 外调用。调用和观察使用同一套应用与窗口接口，进入正常 Session 历史。Web 卡片显示程序、嵌套调用和截图。平台指引见 [macOS 提供方](../cua-macos/README.zh.md#model-experience)。

#### Token 影响

相应工具的参数定义和 CUA 使用说明会进入模型输入。直接调用原生 `cua` 工具时，结果文本和通过检查的截图会进入模型输入。在 TypeScript PTC 和 `cua_run_code` 中，程序用 `inspect` 选择要展示的文本和图片。在程序中保留应用或窗口对象不会增加提示词内容。

#### KV Cache 影响

结果追加到历史。保留对象不重写已有消息；更改挂载的工具或指引可能改变请求前缀。

### computer-use skill

#### 模型可见内容

原生提供方的 `offerSkill` 为 `true` 且已挂载 skill 注册表时，[`dsh-tool-skill`](../../skill/tool-skill/README.zh.md) 会在会话的 skill 目录中列出 `computer-use`。简介要求模型在调用任何 CUA 工具前读完整份规则，包括查询可用能力之前。无法读取时，模型应停止使用 CUA。调用 `skill(computer-use)` 会返回[随包提供的规则](assets/computer-use.md)，用户自己的消息中出现 `/computer-use` 时会注入同一份规则。规则说明如何在后台操作、何时切换焦点或申请系统输入、如何处理失败、何时请求确认，以及如何保护隐私和汇报结果。当 `progressiveDisclosure` 为 `true`（默认）且当前作用域可用 `skill` 工具时，提供方会按 Agent 作用域（或 `agentPreset: false` 时在全局）通过 `computer-use` 动态披露完整 API 参考、PTC bridge 初始化代码与平台规则，不再内联到系统提示词——当 `offerSkill` 为 `true` 时与行为规范拼接，当 `offerSkill` 为 `false` 时则以仅含 API 的模型可调用 skill（`userInvocable: false`）形式提供。若 `progressiveDisclosure` 为 `false`、未挂载 `skills`、当前作用域缺少 `skill` 工具，或同名 skill 覆盖 `computer-use` / 禁用模型调用，系统提示词会自动回退为全量内联 CUA 指引。

##### 目录描述（原文）

```markdown
MUST read and follow this entire skill before any cua tool call, including capability queries, accessibility reads, screenshots, app/window operations, and input actions. Defines rules for minimizing disruption, handling failures, obtaining user approval, and protecting privacy. If this skill cannot be read, stop before using cua.
```

#### Token 影响

每条目录简介有 332 个字符。每次加载会以工具结果或注入消息的形式追加 18,167 个字符的正文。按 `ceil(字符数 / 4)` 估算，简介约占 83 个 token，正文约占 4,542 个 token。估算不含 `dsh-tool-skill` 提供的目录和正文包装，也不含工具声明。实际用量取决于模型的分词器。

#### KV Cache 影响

目录条目是会话目录消息的一部分；会话运行期间修改 `offerSkill`，或者加载、卸载原生提供方，都会改变目录，后续步骤会将其作为目录更新发布。已加载的正文追加到历史，不重写更早的消息。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 在会话中切换系统输入开关后，即使模型尚未查询能力或尝试输入，下一次模型请求也可能收到更新后的 CUA 指引和一条替换提示。
- 会话决定没有自动保留期限，也不会随对话删除而自动清理。撤销会移除许可，但保留撤销代次，用于拒绝旧句柄和先前尚未完成的审批。
- 原生行为和桌面验证由各平台负责；支持的应用、输入限制和实测覆盖范围见对应提供方文档。
- `computer-use` skill 只在原生提供方的 `offerSkill` 为 `true` 且挂载了 skill 注册表时到达模型。CUA 工具不会检查模型是否按简介要求加载了该 skill。该 skill 是运行时注册：同一注册表层的同名 skill 中，项目 skill 会替换它，它会替换自定义目录和用户目录中的 skill；注册在某个 Agent preset 自己那一层的同名 skill，会对该 preset 的 Agent 替换它。
- `agentPreset` 选择一个 preset ID，不检测根注册表。ID 不匹配的自定义 PTC preset 会在外层 `run_code` 中获得 `tools.cua_run_code`。嵌套程序使用独立的 CUA 环境和 `standaloneRunCode` 上限，同时仍受外层程序的截止时间和取消约束。将 `agentPreset` 设为该自定义 ID，可在其中使用原始 `tools.cua`；只有匹配的 ID 获得原始形态。没有 preset 的 Host 挂载 PTC 根注册表时会得到同样的嵌套形态，在其中设置 `agentPreset: false`。
- `cua_run_code` 状态仅保存在内存中，且独立于 PTC 状态。进程丢失、Agent 销毁或提供方卸载都会丢弃它；应用授权仍独立保存。
- 持久变量不会在一组连续操作期间独占应用。其他 Agent 和用户可能改变其状态。指针移动和观察不恢复先前的鼠标位置；连续交互不分配跨调用所有权。
- 元素 ID 是应用当前辅助功能快照中的不透明字符串。之后读取同一应用的任一窗口会替换当前快照，因此调用方必须使用最新树中的 ID；旧字符串可能被复用于另一个控件。截图或指针输入要求显式选择窗口。

-----

<a id="dev-note"></a>
### 开发备注

无。
