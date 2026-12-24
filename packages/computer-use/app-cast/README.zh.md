---
description: "通过 Desktop 共享纹理预览会话 Agent 选定的应用窗口。"
kind: "package-reference"
---

# @deepseek-ai/dsh-app-cast

[English](README.md) | 中文

## 概述

当前会话的 Agent 使用 CUA 访问窗口时，Desktop 自动在无标题栏浮窗中显示实时预览。每个独立工作窗口各占一个浮窗，可独立拖动、缩放和关闭。macOS 上，同级窗口分别显示预览。访问父窗口时，子窗口的预览隐藏。父窗口预览关闭后，仍在使用的子窗口会重新显示。Windows 上，菜单和附属面板复用所属文档的预览。在 macOS 上，无法确定所属文档的菜单、表单或浮层不会打开预览。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

[自动电脑操作](../cua/README.zh.md)里的「应用投屏」行默认开启。有窗口目标的已授权 CUA 操作会打开或再次访问所属文档的预览。预览浮在应用和右侧栏浮窗之上，位于对话框、菜单和提示之下。预览打开时按窗口宽高比显示，长边为 360 px；窗口尺寸到达前以 16:9 显示加载状态。失败的预览使用 16:9 的默认尺寸，保证说明和按钮可见。第一个预览放在默认位置，之后的预览放在某个已显示预览的旁边，完全位于窗口内且不与其他预览重叠。

拖动画面可移动预览。移到预览外再松手，预览仍会移到松手的位置。如果窗口失去焦点或系统取消拖动，预览会回到原位。拖出窗口边缘时有阻尼，松手后预览回弹到窗口内；系统要求减少动态效果时，预览停在边缘。拖动四角可围绕对角等比缩放，长边范围为 240–720 px，且每个方向不超过窗口的 60%。按下预览会将其置于最前。悬停在预览上或用键盘聚焦预览内的控件时，显示标题与关闭按钮；关闭预览后，该窗口在本会话中不再重新显示，直到插件或应用重启。达到上限时优先替换最久未访问的空闲窗口。文档关闭，或最后一次操作完成后空闲达到 `idleTimeoutMs` 时，预览收起。每轮结束时，本会话仍在显示的预览都按 `turnEndTimeoutMs` 重新倒计时。下一轮开始时倒计时继续。期间再次操作某份文档或其菜单，只有这份文档的预览恢复常规空闲时限。启用实时预览后，如果[操作动画插件](../cua-animations/README.zh.md)提供当前会话的虚拟指针，预览会显示指针位置和操作反馈。关闭操作动画后仍显示静态指针。未加载插件或指针数据不可用时，窗口预览照常显示。系统支持时，预览隐藏系统鼠标指针。要停止预览，在 Computer use 权限页面的**偏好设置**中关闭**显示实时预览**：已显示的预览会关闭，重新打开开关之前窗口操作不再打开预览。在插件详情里关闭该行同样会停止预览，并移除这个开关。两种做法都不影响 Computer use 本身。

两个平台上采集 helper 都是本包自己的进程。macOS 上 Computer use 的 helper 应用内置 app-cast 构建的可执行文件，并将它作为子进程启动：操作系统把子进程的屏幕采集归属于启动它的应用，因此 Computer use 已有的屏幕录制授权即可覆盖预览，DSH Desktop 自身不需要授权。缺少授权时，预览显示本地化说明、Computer use 权限页入口和重试按钮。空闲到期时保留失败提示，方便授权后返回重试。重试成功后，从画面就绪时重新计算空闲时限。Windows 没有按应用的授权，直接启动 helper。插件还需要已构建的 helper、Desktop GPU 帧转发和 CUA provider，缺少任一项时在预览中说明原因。单帧丢失记录在诊断中；终结性的显示失败会在预览中提示。

helper 使用 LibreOffice Kit 提供的原生生产端 SDK。Windows ARM64 将随包提供的 SDK 源码与 helper 一起编译，确保两者使用相同的 MSVC 标准库。其他目标链接预编译 SDK。在 Windows 上，`pnpm run dev:desktop` 会在目标架构的 MSVC 开发者环境中把它构建到 `native/bin/win32-<arch>/`。Desktop 和 npm 将它放在 `@deepseek-ai/dsh-cua-windows` 的 `native/bin/win-<arch>/` 目录中分发。npm 发布时使用 Authenticode 为 x64 helper 签名。本包自身不发布编译产物，macOS 上通过 npm 安装时不会下载 Windows helper。构建会写入一份记录，包含 helper 的目标平台、哈希和 SDK 版本；打包在用应用的身份签名 helper 之前，将该记录与 helper 以及随应用发布的 LibreOffice Kit 版本核对。在 macOS 上，Computer Use helper 应用的构建会编译它内置的那一份，Desktop 不另行构建或发布。手动构建时，从仓库根目录运行：

```sh
node packages/computer-use/app-cast/native/build.mjs
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `frameRate` | `15` | 可见时的采集帧率上限。 |
| `resizeSettleMs` | `120` | 应用采集尺寸变化前的等待时间。 |
| `maxWindowsPerSession` | `3` | 每个会话同时显示的窗口数量上限。 |
| `minWindowSize` | `80` | 窗口自行打开预览所需的最小宽和高（点）。系统附属窗口及其他小于该尺寸的窗口不显示预览。 |
| `idleTimeoutMs` | `60000` | 最后一次操作完成或重试成功后，实时预览的空闲保留时间（毫秒）。 |
| `turnEndTimeoutMs` | `10000` | 每轮结束到本会话已显示的预览收起的毫秒数。 |
| `helperTimeoutMs` | `10000` | helper 就绪、命令和关闭期限，也是查找被访问窗口所属文档的总时限。查找超时至多让对应的预览失败。就绪或其他命令超时会结束 helper，它服务的预览全部失败。 |
| `axTimeoutMs` | `350` | 文档查找期间单条 macOS 辅助功能消息的最长等待时间。 |
| `connectTimeoutMs` | `10000` | 单路生产端的建连时限。Host 额外等待 `helperTimeoutMs` 接收结果，建连超时只关闭该路预览通道。 |
| `reconnectDelayMs` | `1000` | 当前会话的预览订阅结束或中断后，Client 重新订阅前的等待时间。它是同步到 Client 的 volatile 字段，Client 在每次等待前读取。 |

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本插件监听 `cua/operation-submit`。CUA 每向原生客户端提交一次操作就发出该事件；本插件只跟随其中指定了窗口、且所属会话轮次进行中的操作。该会话的每个观看连接各自启动采集，独立持有生产端连接和接收通道。分配预览和 GPU 通道前，Host 让采集 helper 解析被访问的窗口。Windows 沿同进程内临时窗口的 owner 关系定位文档。macOS 上，每个观看连接使用独立的采集助手。窗口增减时，助手对全部有效窗口分别检查 WindowServer 和辅助功能的父子关系。只要一套关系表明当前窗口在同一进程内有仍在使用的祖先窗口，就隐藏当前窗口的预览。若两套关系给出的父子顺序相反，两个预览都会隐藏。隐藏的窗口保留各自的通道和到期时间，只有显示的预览计入数量上限。WindowServer 私有查询接口不可用时，只按辅助功能关系筛选。窗口被投屏期间，macOS 会向被采集的应用添加共享指示器；helper 识别该指示器，改为呈现它标记的窗口，而不是为指示器单独开预览。宽度或高度小于 `minWindowSize` 点的窗口不打开预览。这次查找的总时限为 `helperTimeoutMs`，在 macOS 上每条辅助功能消息的时限为 `axTimeoutMs`。消息未得到应答时视为没有取到值，查找继续进行。开始采集时，helper 从操作系统读取窗口所属进程，并把窗口标题和尺寸返回给 Host。预览使用事件中的应用名，即 CUA 授权决定显示的名称。窗口关闭或所属进程变化时停止采集。关闭预览、空闲到期、轮次结束后满 `turnEndTimeoutMs` 以及 Agent 销毁也会停止采集。关闭预览会在 Host 插件实例的内存中记录 `(windowId, sessionId)`，关闭该会话所有观看连接上该窗口的预览，并在插件或应用重启前忽略该会话对该窗口的后续访问。撤销应用的 CUA 授权只阻止模型的后续操作，预览仍按这些规则结束。本插件加载期间向 [CUA](../cua/README.zh.md) 的 `cuaPreviewPreference` 声明自己，权限页面因此提供**显示实时预览**开关。`ui-cua.blockPreview` 开启期间，Host 不为窗口访问启动采集，并关闭已有的采集。

直接访问正在投屏的文档会立即更新其活动状态，即使其他窗口仍在查找。Host 按访问顺序决定淘汰哪个预览。查找超过总时限至多让对应的预览失败。helper 继续服务其他预览，Host 丢弃迟到的应答。helper 退出或错过其他时限，会让它服务的预览全部失败。此后的重试或下一次窗口访问会启动新的 helper。

Host 插件通过 `ctx.appCastOverlays.register({ key, watch })` 为预览提供数据。在 `ctx.inject(['appCastOverlays'], …)` 内通过 `scope.effect` 注册。每个键只能注册一次。`watch(target, changed)` 接收会话、目标窗口和所属文档，返回取消订阅的函数。调用 `changed({ data, rect })` 发布最新快照，传入 `undefined` 隐藏。数据字段可用字符串、数值和布尔值。可选的 `rect` 相对文档左上角定位，省略时覆盖整个文档。多个窗口共用预览时，叠加层跟随最近访问的窗口。该窗口关闭或到期后，叠加层改为跟随剩余窗口中最近访问的一个。原生窗口标识留在 Host。

客户端为每个快照调用 `app-cast.overlay` 插槽中同键的绘制组件。组件通过父级参数接收 `data`、目标区域的 `width`、`height` 和预览帧率 `frameRate`，负责校验数据和绘制。各层按注册顺序叠在视频上，随预览缩放，不接收鼠标输入。组件卸载或数据源退出时，窗口视频和其他图层继续工作。

在 macOS 14.2 及以上版本，ScreenCaptureKit 默认合成子窗口。如果 WindowServer 确认采集目标本身是子窗口，助手会关闭这项合成。ScreenCaptureKit 把选中的窗口缩放成预览像素尺寸的帧（不超过窗口原生尺寸），因此 WindowServer 只合成预览尺寸的画面；Metal 把每一帧 blit 进 SDK 表面，只对更早配置下采集的帧做缩放。Apple GPU 使用共享纹理，Intel 和 AMD GPU 使用托管纹理，并在提交画面前同步输出。预览尺寸稳定后会重新配置正在运行的流，窗口共享指示器因此持续显示。预览可见期间，helper 保留最近一帧完整画面，以便在源窗口静止时调整预览。隐藏预览时停止采集，重新显示后恢复。Windows 11 24H2 及以上的 WGC 会在文档窗口范围内绘制符合条件的附属窗口，较早版本只采集文档。WGC 会话按窗口分辨率采集，Windows 11 24H2 及以后每秒至多采集 `frameRate` 帧，D3D11 直接把最新一帧采样到稳定后的输出尺寸；这一帧在下一帧到来前一直留在采集池外，因此调整预览尺寸时无需复制即可重绘。无论预览是否可见，helper 都会检查 HWND 是否仍属于开始采集时解析出的进程。稳定状态下，两个平台的 helper 都在系统单调时钟上帧间隔的整数倍时刻提交帧，因此 `frameRate` 相同的预览同时收到新帧，Chromium 一次合成即可呈现全部预览。预览尺寸与 DPR 决定转发帧尺寸，且不超过源分辨率。连续像素不进入 JSON 或 React 状态。每个预览都通过 video 元素显示接收到的帧。

每个观看连接就是一个 Client 在连接到 Host 期间为其当前会话保持的预览订阅。会话变化或与 Host 建立新连接时，Client 建立新的订阅。Host 结束订阅、订阅的载体丢失，或 Host 端点不可用（例如 Host 重新加载期间）时，Client 也会在等待 `reconnectDelayMs` 后重新订阅同一会话。重新订阅前 Client 先移除预览，Host 停止已结束连接的采集，未被关闭的窗口在下一次被访问时恢复预览；Host 重新加载时也会清空已关闭记录。其他订阅错误记录在诊断中，不再重试。

Client 注册一个 `shell.overlay` 条目，在 portal 到文档 body 的图层中渲染预览。ui-theme 没有 z-index 刻度，因此该图层自行声明层叠层级 65：高于右侧栏浮窗（60），低于窄窗口抽屉和 DockKit 菜单（70）。`CastFloats` 发布每个已显示采集的矩形、层叠顺序以及用户是否移动或缩放过该预览，并在采集离开时删除这一项。摆放时按其他预览的实际绘制尺寸计算。窗口变小时，预览在窗口内按适配后的尺寸绘制，不改写记录的矩形。窗口宽高比到达或变化时，用户未移动或缩放过的预览按新尺寸重新摆放，若新尺寸在原位置仍放得下则保持原位；移动或缩放过的预览保持左上角和长边不变。

移动或缩放投屏预览时，按下的画面或角柄用透明层盖住嵌入页面。即使提前失去指针捕获，在浏览器标签页或 HTML 预览上松手也能完成操作。手势结束或投屏预览关闭时，透明层随之移除。

在具有 D3D11 的 Windows 交互式桌面上构建 helper 和 Desktop 原生模块后，可从 MSVC 开发者终端在仓库根目录运行 `node --test packages/computer-use/app-cast/native/tests/windows-capture.test.mjs`。在 macOS 上，从具有屏幕录制权限的终端以同样方式运行 `node --test packages/computer-use/app-cast/native/tests/macos-capture.test.mjs`；缺少该权限时测试会跳过。

</details>

<a id="model-experience"></a>
## 模型体验

### 实时预览

#### 模型看到什么

预览不向模型上下文添加工具或图像；应用操作仍通过 `cua_run_code` 或 PTC 完成。CUA 保持既有的显式截图和操作记录行为。

#### Token 影响

预览帧不消耗模型 token。显式截图保持 CUA 原有的 token 开销。

#### KV Cache 影响

目标和 viewport 更新不修改模型请求或缓存前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 当前图像传输支持 macOS 和 Windows Desktop。

- 预览始终为浮窗，不能停靠到右侧栏。预览的位置和尺寸只在其采集显示期间保留，因此空闲收起、切换会话或重新加载后，窗口再次出现时回到默认摆放。

- 首次连接需要等待原生采集提供首帧，耗时很短的操作可能在首帧前完成。


- 正式签名的 macOS 构建尚未完成验收。验收要求同一团队的签名：带团队签名的 `DSH Computer Use.app` 只在内置采集 helper 带有该团队的签名时启动它。验收还要求在只有 Computer use 持有屏幕录制授权、DSH Desktop 没有该授权时，预览显示真实的窗口画面。「应用投屏」行默认开启，因此不满足任一要求的正式签名构建会在每个预览里显示失败原因，直到关闭**显示实时预览**。

- helper 只在开始采集时解析窗口所属进程。如果窗口在此之前关闭且操作系统复用了它的标识，预览会显示当前持有该标识的窗口，直到采集停止；预览不需要单独授权。

<a id="dev-note"></a>
### 开发备注

资源与视觉验收待完成；尚未作出零复制或与 Office 资源开销相当的结论。
