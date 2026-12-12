---
description: "自动电脑操作在所操作窗口上绘制的边框和虚拟指针，供配置、关闭或排查该动画及其 animator 进程的用户和维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-animations

[English](README.md) | 中文

## 概述

`dsh-cua-animations` 显示自动电脑操作正在哪里工作：每个被操作的窗口周围有一圈鼠标穿透的钴蓝边框，每次鼠标、滚动和元素操作在输入发出前先由虚拟指针演示一遍。绘制在 animator 中进行，它是本插件启动的独立进程，可执行文件由本包的原生构建产出。一次指针动画最多把该操作的输入推迟 `timeoutMs`。未装载本插件或没有构建出 animator 时，自动电脑操作照常工作，不绘制任何内容。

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

[自动电脑操作 bundle](../cua-bundle/README.zh.md) 的 **自动电脑操作动画** 行在 macOS 和 Windows 上默认开启。插件加载且存在已构建的 animator 时向 [CUA](../cua/README.zh.md) 的 `cuaAnimationPreference` 声明自己，**偏好设置**分区因此提供**显示操作动画**开关（对应 `ui-cua.blockAnimations`）。关闭**显示操作动画**会将 animator 切换为静态减少动态效果模式：窗口边框与虚拟指针仍保持可见，但不播放入场、淡出与移动动画，指针操作也不再等待动画；在插件详情中关闭该组件行则会完全停用覆盖层并隐藏该开关。两种做法下自动电脑操作均继续工作。Desktop 在打包时构建 animator，源码检出里由 `pnpm run build` 构建。两者在 macOS 上都需要 Swift 工具链，在 Windows 上都需要 .NET SDK；机器上没有该工具链时，`pnpm run build` 打印一条警告并跳过 animator。已安装的包，或构建时跳过了 animator 的检出，里面没有 animator，要先运行 `pnpm --dir packages/experimental/cua-animations run build:native` 为 Host 所在平台构建；构建之前插件不绘制任何内容。

### 显示的内容

读取或操作明确选定的窗口时，操作结束后点亮该窗口的边框。`app.activate()` 和 `app.show()` 不指明窗口；它们点亮被带到前台或被恢复的那个窗口的边框，同样在操作结束后，因此窗口先出现，边框随后出现。边框出现时有 2 秒入场动画：描边从左右两边的中点画向上下两边的中点，光晕再从上下中点向外铺开；之后保持静态。每次操作结束都把边框保留 60 秒，各 Session 分别计时。最后一个 Session 的时间到期后，边框用 1 秒淡出；淡出期间又有操作结束时，边框恢复显示，不重播入场动画。窗口关闭、最小化或离开屏幕时，边框随之消失，不淡出。缩放时，九宫格的角保持原尺寸，边立即贴合窗口；连续缩放期间光照最多每 100 毫秒更新一次，尺寸稳定约 45 毫秒后按最终尺寸补绘。

针对窗口的 `mouseMove`、`click`、`drag`、`scroll`、`setValue`、`performAction` 和 `invoke` 用虚拟指针显示移动、按压和拖拽。指针到达按压点或拖拽终点时，操作的输入才发出，最晚不超过动画开始后两秒：更长的拖拽在输入发出时动画还没有播完。操作结束后指针保留约 30 秒，再用 1 秒淡出。淡出期间该窗口上又有指针操作时，指针保留，并从停留的位置继续。坐标操作使用实际解析的点；元素操作使用元素的中心点，中心点在窗口之外时不显示指针。原生 helper 在发送输入之前拒绝的操作不显示指针。指针播放期间窗口移动或改变大小时，操作以 `WINDOW_CHANGED` 失败，不发送任何输入。指针播放之后 helper 把其余检查再做一遍，因此这期间用户重新开始操作、目标被其他窗口遮挡等情况下，操作同样不发送任何输入。关闭**显示操作动画**、在 macOS 上开启减少动态效果，或在 Windows 上关闭客户区动画时，均跳过入场动画和两种淡出，指针直接定位，按压和拖拽以短暂的静态画面显示，不延迟输入。

边框和指针让所有点击穿透到下方窗口。一轮对话结束或该 Session 的 Agent 被释放时，属于该 Session 的边框和指针立即开始淡出，其他 Session 仍保留的除外。GPU 光照不可用时，animator 不显示边框，指针继续工作。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeoutMs` | `10000` | 一次指针动画推迟其操作输入的最长时间，也是插件停止 animator 后留给它退出的时间，单位为毫秒。 |

默认值大于协议允许的最长动画，即指针移动之后再拖拽 5000 毫秒。原生 helper 另外最多等待两秒；操作自身截止时间前一秒再减去点击或拖拽自身所需的时间早于这个时刻时，到那时停止等待。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-cua-animations)完整列出所有可接受的字段。

### 失败

animator 无法启动、异常退出或拒绝某条指令时，Host 记录一条警告；该操作在没有这段动画的情况下继续，下一次操作会再启动一个 animator。animator 在两倍 `timeoutMs` 后仍未应答某条 `point` 指令，或者给出无法解析的应答时，插件将其停止。卸载插件时会关闭 animator 的标准输入、终止该进程并等待它退出。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计思路

Host 插件把 [`cua/*` 事件](../../../docs/subsystems/computer-use.zh.md#cua-events)翻译成给 animator 的指令，自身不做任何绘制。带指针输入且指明窗口的 `cua/operation-prepare` 变为 `point`，其监听器在 animator 应答时完成，此时原生 helper 才被告知执行。其他操作（例如按键或文本输入）的该事件，插件不发送任何指令。已结束的 `cua/operation-submit` 变为 `settle`，窗口取参数指明的那个，否则取已结束的 `activate` 或 `show` 报告的那个；两者都没有时不发送任何指令。animator 运行期间，`turn/end` 和 `agent/disposed` 变为 `clear`，结束该 Session 在所有边框和指针上的时间。`cuaAnimationPreference` 变化会向运行中的 animator 发送 `configure`，并在减少动态效果开启时于新启动 animator 的首条操作前发送。每条操作指令的 `owner` 都是 Session id。

插件在第一条指令时通过 `ctx.subprocess` 启动 animator，它退出后再次启动。可执行文件是 [`native/build.mjs`](native/build.mjs) 产出的 `native/bin/<platform>-<arch>/dsh-cua-animator`，Windows 上带 `.exe`；在打包后的 Desktop 中，它是解包在 `app.asar` 旁的那一份。该文件不存在时，插件不注册任何监听器。animator 自身不需要任何授权：它从系统窗口列表读取窗口位置，不使用辅助功能 API，也不采集屏幕。

### animator 协议

animator 从标准输入读取 UTF-8 JSON 行，并为每一行写出一行应答：`{"id":1}`，或对它拒绝的指令写出 `{"id":1,"error":"…"}`。指令可以交叠，应答带有对应指令的 `id`。窗口不存在时指令成功，但不绘制任何内容。标准输入关闭时，animator 退出并移除所有边框和指针。

| 指令 | 效果 | 应答时机 |
|---|---|---|
| `{"id","method":"configure","reducedMotion"}` | 切换 animator 是否强制启用静态减少动态效果表现（与操作系统设置共同生效），并立即刷新当前覆盖层。 | 立即。 |
| `{"id","method":"point","owner","window","pointer":{"x","y","gesture"},"timeoutMs"}` | 把 `window` 的指针移到窗口坐标中的该位置并演示 `gesture`：`{"kind":"move"}`、`{"kind":"click","count","holdMs"}` 或 `{"kind":"drag","toX","toY","durationMs"}`。 | 该手势所代表的输入应当发出之时，最迟在到达后 `timeoutMs`。 |
| `{"id","method":"settle","owner","window"}` | 开始该 owner 各指针的 30 秒停留，并把 `window` 的边框点亮 60 秒。时间到期后各用 1 秒淡出。 | 立即。 |
| `{"id","method":"clear","owner"}` | 结束该 owner 在所有边框和指针上的计时。没有其他 owner 保留的，各用 1 秒淡出。 | 立即。 |

`window` 是 provider 签发的窗口标识。该协议为本包及其两个 animator 私有；animator 与 Host 插件在同一次构建中发布，因此协议不带版本。

### 源码地图

| 路径 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 事件监听器和配置。 |
| [`src/animator.ts`](src/animator.ts) | animator 进程：启动与停止，以及经其标准流收发的指令应答。 |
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

- 一次指针动画把其操作的输入推迟动画自身的时长，最长为 `timeoutMs`。
- 操作结束时，即使原生 helper 拒绝了操作，也可能点亮目标窗口的边框。只有窗口的宽和高都达到 80 点（macOS）或 80 个设备无关像素（Windows）时，才显示边框和指针。
- 每个覆盖层都是 animator 进程的窗口，紧贴在被操作窗口之上。枚举屏幕上窗口的 helper 代码必须跳过它；macOS helper 读取最前面的窗口时，按可执行文件名 `dsh-cua-animator` 识别 animator。
- 最后一个边框和指针离开后，animator 继续运行，并保留绘制时分配的内存。插件被释放或 Host 退出时它才退出。
- animator 运行在 Host 自己的平台上。在 WSL 中驱动 Windows helper 的 Host 没有 animator，不绘制任何内容。
- 本包发布 animator 的源码，不发布预先构建的可执行文件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文</summary>

macOS animator 是一个 Swift 包：`python3 packages/experimental/cua-macos/native/tests/test_swift.py --package-path packages/experimental/cua-animations/native --no-parallel` 运行其测试，这些测试把边框像素与 [`tests/fixtures/window-border-pixels.csv`](native/tests/fixtures/window-border-pixels.csv) 比较，把指针曲线与共用向量比较。Windows animator 的检查是独立的工程：先构建 [`native/windows/CuaAnimator.slnx`](native/windows/CuaAnimator.slnx)，再运行 `dotnet run --project packages/experimental/cua-animations/native/windows/tests/CuaAnimator.Tests.csproj --configuration Release --no-build`；在交互会话中加 `--gpu-border <目录>` 检查边框像素，或加 `--overlays <animator 可执行文件>` 检查构建出的 animator 保留边框和指针窗口的时间，以及边框淡出时不透明度的逐步变化。`native/tests/benchmark/border_resize.py` 测量脚本化缩放期间的边框重绘。

</details>
