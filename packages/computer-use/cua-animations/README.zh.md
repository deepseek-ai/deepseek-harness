---
description: "自动电脑操作在所操作窗口上绘制的边框和虚拟指针，供配置、关闭或排查该动画及其 animator 进程的用户和维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-animations

[English](README.md) | 中文

## 概述

`dsh-cua-animations` 用钴蓝色边框标出自动电脑操作的目标窗口，用虚拟指针指示操作位置。独立的原生进程 animator 绘制这两种覆盖层，鼠标点击可穿透。你可以在减少动态效果时保留提示，也可以关闭组件来隐藏两者。即使没有加载插件或构建 animator，自动电脑操作也能正常工作。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 macOS 和 Windows 上开启[自动电脑操作](../cua/README.zh.md)时，同时加载**自动电脑操作动画**。组件已启用且 animator 可执行文件存在时，插件向 CUA 的 `cuaAnimationPreference` 注册，**偏好设置**中会出现**显示操作动画**开关。

- 关闭**显示操作动画**（`ui-cua.blockAnimations: true`）可保留静态边框和指针。macOS 开启**减弱动态效果**或 Windows 关闭客户区动画时，也使用静态模式。即使重新打开插件开关，系统设置仍然生效。
- 开启自动电脑操作期间，边框和指针始终显示；插件页没有移除它们的开关。

Desktop 在打包时构建 animator。在源码检出中，如果 macOS 缺少 Swift 工具链或 Windows 缺少 .NET SDK，`pnpm run build` 会警告并跳过 animator。安装工具链后，可在仓库根目录运行 `pnpm --dir packages/computer-use/cua-animations run build:native`，或在已安装的包目录中运行 `pnpm run build:native`。

### 显示的内容

读取或操作选定窗口时，操作结束后该窗口的边框亮起。未指定窗口的 `app.activate()` 或 `app.show()` 会点亮本次操作带到前台或恢复的窗口。窗口移动或缩放时边框跟随，窗口关闭、最小化或离开屏幕时边框随即消失。

`mouseMove`、`click`、`drag`、`scroll`、`setValue`、`performAction` 和 `invoke` 的指针指向解析后的坐标或目标元素中心。元素中心在窗口外时不显示指针。鼠标点击可穿透两种覆盖层。

| 反馈 | 动画模式 | 静态模式 |
|---|---|---|
| 边框 | 轮廓从两侧中点向上下边中心延伸，光晕向外扩散，同时在底边上方浮现钴蓝色提示胶囊（逻辑宽度 ≥ 360 显示完整文案，220–359 显示精简文案如“DSH 操作中”，低于 220 至 80 回退为圆形纯图标徽章），入场持续 2 秒。 | 直接显示完整边框与提示胶囊。 |
| 暂停状态 | 当持有同一窗口的所有活跃 Session 都处于阻塞等待（`agent/paused`）时，边框在 250 毫秒内平滑过渡为冷雾灰，提示胶囊先淡出再切换为暂停图标与统一暂停文案（按应用语言本地化，如“DeepSeek Harness 已暂停”）后淡入；只要任一持有者恢复（`agent/resumed`），两者平滑过渡回钴蓝色。 | 两者立即原地更新，无过渡动画。 |
| 指针 | 移向目标。停留时光晕呈呼吸效果，投屏期间暂停呼吸。 | 直接定位到目标，保持静止。 |
| 点击 | 指针按下，波纹扩散。 | 指针缩小、变亮，显示固定波纹，持续 200 毫秒。 |
| 拖拽 | 指针沿拖拽路径移动。 | 在起点显示 200 毫秒的按压效果，然后跳到终点，显示 260 毫秒的虚线。 |
| 最后一个持有者释放覆盖层 | 用 1 秒淡出。 | 立即隐藏。 |

每个 Session 在窗口操作结束后保留边框 60 秒，在指针操作结束后保留指针约 30 秒。运行态提示胶囊在 10 秒后淡出隐藏而边框继续保留（仅在边框重新入场、从淡出恢复或从暂停恢复时再次出现）；暂停态提示胶囊始终保持显示，直到恢复运行或边框离开。Session 暂停期间，其剩余的 60 秒边框计时会冻结，恢复后继续消耗剩余时间。多个 Session 同时持有同一窗口时，各自的超时与暂停状态独立跟踪，仅当不再有运行中的持有者时窗口才显示为暂停态。轮次结束或 Agent 被释放时，该 Session 提前释放这两种覆盖层。淡出期间，新操作可以直接恢复边框而不重播入场动画，指针也可从当前位置继续移动。

在 macOS 上，animator 请求系统截屏工具在选窗时跳过提示面板。即使屏幕上仍显示边框和指针，你也可以选中下方的窗口，窗口截图中不含这两种提示。

在静态模式下，animator 安排好反馈后就应答。输入仍可能等待这次应答，包括进程启动和进程间通信的时间。原生 helper 无需等静态反馈显示完毕，同一窗口的新指针操作会立即替换上一段反馈。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeoutMs` | `10000` | animator 处理指针手势的时限，也是停止进程时留给它退出的宽限期，单位为毫秒。 |

在动画模式下，animator 通常在移动到达时、点击按下时，或在拖拽握持 200 毫秒后开始滑动时应答。后续操作会在移动前等完剩余的按住或拖拽滑动时间再加 200 毫秒冷却，默认时限足以容纳 5000 毫秒按住或拖拽后的这段等待。原生 helper 等待派发的时间最多为 2 秒，还会在自身截止时间前为手势耗时和额外的 1 秒留出余量。因此较长的动画可能在输入发出后仍在播放。可接受的配置值见[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-cua-animations)。

### 失败

如果原生 helper 在发出指针目标之前拒绝操作，指针不会出现。等待派发后，helper 会重新检查目标。窗口移动或缩放可能导致 `WINDOW_CHANGED`，用户重新开始操作或目标被遮挡等情况也可能阻止输入。操作结束时边框仍可能亮起。

如果操作提示或窗口截屏出现问题，可在 Host 日志中查找 `CUA_ANIMATOR_DIAGNOSTIC`。Host 在 animator 运行期间实时读取标准错误输出，每个进程的每类已知警告只记录首次出现的一条。跟踪失败时，自动电脑操作继续执行，下一次窗口操作会重试跟踪。

| Host 日志中的警告 | 失败原因 | 影响 |
|---|---|---|
| `NATIVE_TRACKING_SYMBOLS` | macOS 上缺少必需的 SkyLight 函数。 | animator 关闭全部覆盖层。 |
| `NATIVE_TRACKING_SUBSCRIBE` | SkyLight 事件订阅失败，警告包含事件编号和状态码。 | animator 关闭全部覆盖层。 |
| `NATIVE_TRACKING_SELECT` | SkyLight 选择待跟踪窗口失败，警告包含状态码。 | animator 关闭全部覆盖层。 |
| `NATIVE_TRACKING_HOOK` | Windows 无法为日志中标明的事件范围安装 WinEvent 钩子。 | animator 撤销已成功的部分注册，跳过该目标的绘制。 |
| `NATIVE_FEEDBACK_CAPTURE`（macOS） | SkyLight 无法为提示面板设置 `IgnoreForScreencaptureWindowSelection`。 | 提示和自动电脑操作继续运行。系统截屏工具可能选中面板，导致窗口截屏失败。 |

GPU 光照不可用时，边框可能缺失，指针仍可显示。启动失败、指令被拒绝或进程异常退出时，Host 也会记录警告。拒绝单条指令后 animator 仍会运行。进程意外以非零状态退出或被信号终止时，`CUA_ANIMATOR_EXITED` 附带标准错误输出末尾最多 64 KiB 的内容。

如果应答无法解析，或发出 `point` 后经过两倍 `timeoutMs` 仍未收到应答，插件会停止 animator。下一条指令会按需启动新进程。卸载插件时会关闭标准输入、终止进程并等待它退出。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计思路

Host 插件将 [`cua/*` 事件](../../../docs/subsystems/computer-use.zh.md#cua-events)转换为 animator 指令，用 Session ID 标识 `owner`。

- 收到 `cua/operation-prepare` 时，插件仅为指明窗口的指针输入发送 `point`，监听器等待应答。若 helper 要求等待且请求仍有效，Host 在所有准备阶段的监听器完成后发送 `dispatch`。
- `cua/operation-submit` 对应的操作结束时，插件为指定的窗口发送 `settle`。如果未指定窗口，就使用 `activate` 或 `show` 返回的窗口。两者都没有窗口 ID 时不发送。
- 收到 `agent/paused` 和 `agent/resumed` 时，插件按 Session 跟踪生效中的阻塞等待，并在进入或离开暂停状态时向运行中的 animator 发送 `hint`（`paused: true` 与本地化统一暂停文案，或 `text: null` 与 `paused: false`）；当最后一个等待以 `cancelled: true` 结束时，保持暂停外观直到 `clear`（避免取消轮次淡出期间闪回钴蓝）或收到下一次操作；若暂停期间启动了新的 animator，也会先重放生效中的提示。
- `locale` 设置命名空间变化时（在 8 种基线语言间匹配，未设置时回退到系统语言与英文），插件向运行中的 animator 发送带 `defaultHint` 和 `defaultShortHint` 的 `configure` 并刷新所有暂停中的提示。
- 收到 `turn/end` 或 `agent/disposed` 时，插件清除该 Session 跟踪的暂停状态并向运行中的 animator 发送 `clear`。
- `cuaAnimationPreference` 变化时，插件向运行中的 animator 发送 `configure`。新启动的 animator 在收到首条指令前总会先收到携带当前减少动态效果状态与本地化默认文案的 `configure`；animator 自身不内置提示文案。

插件加载后或 animator 退出后，插件在收到下一条指令时通过 `ctx.subprocess` 启动 animator。可执行文件是 [`native/build.mjs`](native/build.mjs) 产出的 `native/bin/<platform>-<arch>/dsh-cua-animator`，Windows 上带 `.exe`；在打包后的 Desktop 中，它是解包在 `app.asar` 旁的那一份。该文件不存在时，插件不注册任何监听器。animator 自身不需要任何授权：它从系统窗口列表读取窗口位置，不使用辅助功能 API，也不采集屏幕。

### 窗口跟踪与到期

macOS 通过 SkyLight 通知、Windows 通过 WinEvent 钩子跟踪窗口变化。覆盖层显示期间，两端都会响应系统动态效果偏好的变化。覆盖层空闲时，两端都不会定期查询窗口位置和尺寸。移动或缩放时，macOS 会逐帧采样窗口位置和尺寸，直到最后一次变化后约 100 毫秒。边框的角保持原尺寸，边随窗口拉伸。入场完成后，连续缩放期间光照最多每 100 毫秒重绘一次，尺寸稳定约 45 毫秒后按最终尺寸补绘。

每个边框和指针都以最后一个运行中持有者的截止时间决定下一次到期唤醒（使混合窗口转为暂停态，或开始淡出），运行态提示胶囊另在 10 秒时安排一次唤醒；仅剩暂停中的持有者时不安排到期唤醒。animator 在所有窗口中选取最近的待处理时间，安排一次唤醒。macOS 由 Core Animation 执行淡出。Windows 在淡出期间约每 16 毫秒更新一次透明度，最后一次更新安排在淡出结束时。

### animator 协议

加载[应用投屏](../app-cast/README.zh.md)时，Host 通过 `ctx.appCastOverlays` 注册 `cua-pointer` 数据源。订阅不会启动 animator。进程启动时，Host 重新发送已有订阅。Swift 和 C# 各自计算并播放桌面动画。Host 转发动作快照，客户端在 `app-cast.overlay` 插槽内用 TypeScript 和 CSS 独立绘制预览。TypeScript 将快照中的坐标和手势时长传给 CSS，并计算挂载时相对动作起点和按压起点的时间偏移。CSS 编排按压、拖动和松开，负责曲线插值和播放，不受视频帧率限制。输入派发不等待预览绘制。

animator 通过 `cursor` 事件报告订阅编号、动作序号、开始时间和动作参数，隐藏时指针数据为 null。附属面板另带相对文档左上角的 `rect`。macOS 使用点，Windows 使用物理像素。移动或缩放窗口时，只有相对矩形改变才更新位置。动作序号不变，预览不会重新播放动画。

animator 从标准输入读取 UTF-8 JSON 行。对于每条带数字 `id` 的指令，animator 向标准输出写一行应答，成功时写 `{"id":1}`，拒绝时写 `{"id":1,"error":"…"}`。多条指令可以同时执行，通过 `id` 匹配应答。目标窗口不存在时，指令成功但不绘制任何内容。标准输入关闭后，animator 移除所有覆盖层并退出。

| 指令 | 效果 | 应答时机 |
|---|---|---|
| `{"id","method":"configure","reducedMotion","defaultHint","defaultShortHint"}` | 切换 animator 是否强制启用静态减少动态效果表现（与操作系统设置共同生效），设置本地化完整与精简默认自动化提示文案，并立即刷新当前覆盖层。 | 立即。 |
| `{"id","method":"point","owner","window","pointer":{"x","y","gesture"},"timeoutMs"}` | 把 `window` 的指针移到窗口坐标中的该位置并演示 `gesture`：`{"kind":"move"}`、`{"kind":"click","count","holdMs"}` 或 `{"kind":"drag","toX","toY","durationMs"}`。 | 静态模式在安排反馈后应答，动画模式在手势应派发时或达到时限时应答。 |
| `{"id","method":"settle","owner","window"}` | 开始该 owner 各指针的 30 秒停留，并把 `window` 的边框点亮 60 秒。 | 立即。 |
| `{"id","method":"hint","owner","text","shortText","paused"}` | 将 `owner` 标记为暂停（冻结其剩余边框计时）或运行（恢复计时）并设置本地化完整与精简暂停提示文案；仅当窗口的所有活跃持有者都处于暂停态时，边框与提示胶囊才平滑过渡为冷雾灰，任一持有者运行时平滑过渡回钴蓝色。 | 立即。 |
| `{"id","method":"clear","owner"}` | 结束该 owner 在所有边框和指针上的计时并清除其提示覆盖。其他 owner 的计时不受影响。 | 立即。 |
| `{"id","method":"watch","watch","owner","window"}` | 按会话和窗口订阅指针动作，附属面板另传所属窗口 `document`。 | 立即。 |
| `{"id","method":"unwatch","watch"}` | 取消订阅。 | 立即。 |

`window` 是 provider 签发的窗口标识。该协议为本包及其两个 animator 私有；animator 与 Host 插件在同一次构建中发布，因此协议不带版本。

### 源码地图

| 路径 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 事件监听器和配置。 |
| [`src/animator.ts`](src/animator.ts) | 管理进程生命周期、处理指令应答并向 Host 转发原生警告。 |
| [`native/macos`](native/macos) | macOS animator：指令循环、覆盖面板、Metal 边框、指针图层。 |
| [`native/windows`](native/windows) | Windows animator：指令循环、覆盖窗口、D3D12 边框、指针。 |
| [`native/window-border`](native/window-border) | Metal 与 HLSL 着色器共用的边框颜色公式。 |
| [`native/build.mjs`](native/build.mjs) | 为 Host 所在平台把 animator 构建到 `native/bin`，并写出 Desktop 打包时核对的构建记录。在 macOS 上还把 Metal 源码放在可执行文件旁。 |

两端的 animator 都在首次绘制时构建边框渲染管线。Windows 将编译好的着色器缓存在 `%LOCALAPPDATA%\DeepSeekHarness\cua\shaders`，重启后可复用。缓存键涵盖展开共用头文件后的 HLSL、入口函数、目标配置和编译选项。

在 macOS 上，Metal 将边缘图块直接光栅化到 sRGB `CAMetalLayer` 的可绘制对象并交由 Core Animation 合成，无须 CPU 回读，入场期间每秒最多重绘 60 次。在 Windows 上，D3D12 将其光栅化到预乘 BGRA8 DirectComposition 交换链；像素着色器与 Metal 使用同一份颜色公式，所有边框隐藏后 animator 释放 D3D12 设备。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [自动电脑操作子系统](../../../docs/subsystems/computer-use.zh.md)——本插件监听的事件。
- [macOS provider](../cua-macos/README.zh.md) 和 [Windows provider](../cua-windows/README.zh.md)——发出 `cua/operation-prepare` 背后那一帧 `prepare` 的 helper。

-----

<a id="model-experience"></a>
## 模型体验

无：动画画给观看桌面的人看，不增加模型上下文、工具或 Session 事件。

#### KV Cache effect

无。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 如果系统漏发窗口通知，覆盖层可能暂时错位，直到下一次事件、操作或到期时才更新。
- 只有窗口的宽和高都达到 80 点（macOS）或 80 个设备无关像素（Windows）时，才显示边框和指针。
- 每个覆盖层都是 animator 进程的窗口，紧贴在被操作窗口之上。枚举屏幕上窗口的 helper 代码必须跳过它；macOS helper 读取最前面的窗口时，按可执行文件名 `dsh-cua-animator` 识别 animator。
- 所有覆盖层消失后，animator 停止跟踪窗口，但进程继续运行，可能保留缓存的绘制资源。插件被释放或 Host 退出时它才退出。
- animator 运行在 Host 自己的平台上。在 WSL 中驱动 Windows helper 的 Host 没有 animator，不绘制任何内容。
- 本包发布 animator 的源码，不发布预先构建的可执行文件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文</summary>

macOS animator 是一个 Swift 包：`python3 packages/computer-use/cua-macos/native/tests/test_swift.py --package-path packages/computer-use/cua-animations/native --no-parallel` 运行其测试，这些测试把边框像素与 [`tests/fixtures/window-border-pixels.csv`](native/tests/fixtures/window-border-pixels.csv) 比较，把指针曲线与共用向量比较。Windows animator 的检查是独立的工程：先构建 [`native/windows/CuaAnimator.slnx`](native/windows/CuaAnimator.slnx)，再运行 `dotnet run --project packages/computer-use/cua-animations/native/windows/tests/CuaAnimator.Tests.csproj --configuration Release --no-build`；在交互会话中加 `--gpu-border <目录>` 检查边框像素，或加 `--overlays <animator 可执行文件>` 检查构建出的 animator 保留边框和指针窗口的时间，以及边框淡出时不透明度的逐步变化。`native/tests/benchmark/border_resize.py` 测量脚本化缩放期间的边框重绘。

</details>
