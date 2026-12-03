---
description: "自适应目录选择器：在 Host 面激活时采样 Web GUI Host 的处境，挂载匹配的 native 或 browse 后端，并把这一选择通告给它的浏览器半部，由后者用匹配的 surface Factory 填充工作区目录流程。"
kind: "package-reference"
---

# @deepseek-ai/dsh-host-directory-picker-auto

[English](README.md) | 中文

## 概述

`dsh-host-directory-picker-auto` 每次 Host 面激活时选择一种目录拾取交互（正常启动只激活一次）。在该次激活中，Host 面采样 Host 处境，并把匹配的 native 或 browse 后端作为内存 Loader 条目挂载。它把这一选择以一个结构化全局量的形式通告给每个渲染出的页面。随后它的浏览器面在两个常驻注册的 surface Factory 之间做出选择，并通过统一的 `directory.browser` 填充 `ui-workspace` 的三个 directory-flow slot。不新增任何目录选择请求。该选择在本次激活内固定；Host 面之后再次激活会重新采样，而已打开的页面保留自己收到的通告。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与推迟的工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当同一份 web-app 组合要服务不同 Host 时组合这一行：本地工作站会话可以使用原生 chooser，远程或无头会话只能使用应用内浏览器。Host 面在激活时采样 Host 并挂载匹配的后端；浏览器面无需请求即可读到这一决定。

### 如何做出选择

`native` 要求所有表明操作者能看到 Host 显示器且 native 后端能为其服务的信号：没有远程 authority 信任（`allowsRemoteAuthorities` 为 false）、仅回环绑定（读自注入的 `webServer`）、非 SSH 启动（共享的 [launch-environment](../../util/launch-environment/README.zh.md) 谓词只检查继承来的非空 `SSH_CONNECTION`/`SSH_TTY`），以及可服务的显示会话——在 darwin 与 win32 上默认成立；在 linux 上需要 `DISPLAY`/`WAYLAND_DISPLAY` 且 `PATH` 中有 zenity 或 kdialog；其他平台永不成立。任何含糊情况都归为 `browse`，它在哪里都能工作。每次 Host 面激活恰好采样一次。

### 没有运行期覆盖

交互方式是依据 Host 事实采样的启动期决策，没有用于选择它的 Config 字段或其他运行期开关。需要特定交互的测试或部署通过安排相应的 Host 事实来选中它。直接组合具体后端行仍受支持，面向只使用 `ctx.directoryPicker` 的 Host-only 消费者；它不带来浏览器面，因为拾取 surface 只由静态 web-app 名册注册。同时组合自适应行与后端行会立刻报错（`directoryPicker` 服务重复）。

### 浏览器如何使用这一决定

`ui-directory-picker-browse` 与 `ui-directory-picker-native` 都是 web-app 浏览器名册里的行，因此无论存在哪个后端，两者都会在每个浏览器里注册自己的 Factory。随后本包的浏览器面会：

- 在激活时同步读取通告；
- 注册统一 Factory `directory.browser`，其定义把每个 occurrence 转发给 `directory.browser.web` 或 `directory.browser.native`；
- 向 `conversation.hero.workspace.directoryFlow`、`sidebar.workspaces.directoryFlow`、`workspace.picker.directoryFlow` 各注册一个普通占用组件，使 `ui-workspace` 恰在流程可用时显示添加工作区的入口。

没有通告或未知 kind 时所有 slot 保持为空，而两个 provider Factory 仍然注册。访问行为按 provider 各自保持不变：browse 对所有 Peer 占 slot；native 只在当前 Peer 可以调用 `directoryPicker/pick` 时占 slot。

### 可观察的失败

错误的 `native` 选择会退化为后端既有的可重试失败对话框，而不是损坏的组合。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计理念

本包把过去被揉进一次运行时挂载的三件事分开：浏览器里注册哪几种交互代码（永远两种）、本次启动 Host 服务哪一种交互（只有一种，在 Host 上决定）、谁来填工作区 slot（一个同时知道前两个答案的选择器）。Host 面是纯决策加一次后端挂载；Client 面对已注册的 Factory 做同步选择。`workspace-controller`、`ui-workspace`、`ui-renderer`、`ui-slots` 都不参与这一决策。

### 启动期通告契约

`src/advertisement.ts` 由两个面共享，拥有完整的 wire 契约：

```ts
export const DIRECTORY_PICKER_BACKEND_KEY = '__DSH_DIRECTORY_PICKER_BACKEND__'
export interface DirectoryPickerAdvertisement { readonly kind: 'native' | 'browse' }
```

Host 面通过 `webserver/index-inject` 监听器追加 `{ kind: 'global', name: DIRECTORY_PICKER_BACKEND_KEY, value: { kind } }`，因此该值像 `__DSH_BOOT__` 一样，在后续脚本行之前随每个渲染出的 index 页面一起到达。它可 JSON 序列化，并在 Host 面的单次激活内固定。`__DSH_DIRECTORY_PICKER__` 是桌面 preload 的桥对象，绝不能复用于此处。

### 浏览器选择生命周期

`src/client/index.ts` 注入 `slots` 与 `remoteAccess`。它把通告的 kind 映射为 provider 名，注册 `directory.browser` Factory，并对每个 slot 调用 `ctx.slots.inject(hole, () => ctx.slots.register({ name: hole }, DirectoryFlowOutlet))` 控制器。browse 与它的 provider 一直以来的做法相同，无条件安装这些注册。native 通过 `ctx.remoteAccess.whenAccess('directoryPicker/pick', …)`——所有拾取动词共用的 owner-only 端点——安装，因此只在当前 Peer 可以拾取时占用 slot，与它的 provider 定义遵循同一闸门。所有安装都是该 fiber 的 effect：卸载插件会撤销统一定义与全部占用，而 provider 包保留各自的定义。provider 定义暂时缺席时，统一 occurrence 内部不渲染任何东西，等该包重新注册后自动恢复。

### 判定表

| 条件 | 后端 |
|---|---|
| 某个 `trustedHosts` 条目允许非回环 authority | `browse` |
| 绑定地址非回环（`isLoopbackHost`） | `browse` |
| 存在 `SSH_CONNECTION` 或 `SSH_TTY` | `browse` |
| darwin 或 win32 | `native` |
| linux 且有 chooser 二进制与显示会话 | `native` |
| 其他 | `browse` |

### 源码地图

| 文件 | 角色 |
|---|---|
| [`src/index.ts`](src/index.ts) | Host 插件入口：`BACKEND_PACKAGES`、通告监听器、后端挂载与卸载 |
| [`src/advertisement.ts`](src/advertisement.ts) | 两个面共享的页面全局键与通告值类型 |
| [`src/resolve.ts`](src/resolve.ts) | `resolveDirectoryPickerBackend`——纯启动期决策 |
| [`src/probe.ts`](src/probe.ts) | Host 探针：`hasLinuxChooserBinary`、`canExecute` |
| [`src/types.ts`](src/types.ts) | 两个面共享的 `DirectoryPickerKind` |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器插件入口：读取通告、选择 provider、注册统一 Factory 与占用组件 |
| [`src/client/flow.tsx`](src/client/flow.tsx) | `directory.browser` 定义：转发给被选中 provider 的无渲染路由器 |
| [`src/client/outlet.tsx`](src/client/outlet.tsx) | 注册进每个 directory-flow slot 的普通占用组件 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当选择器的契约不够用时先读 seam 定义，再读它在其间做选择的两类后端与 surface。

- [目录选择 seam](../directory-picker/README.zh.md)——Host 后端实现的能力契约。
- [目录选择能力 seam 决策](../../../.agents/notes/archived/architecture/2026-07-28-directory-picker-capability-seam.md)——为什么后端在交互形态上不同。
- [常驻注册的 surface 决策](../../../.agents/notes/implemented/architecture/2026-12-03-directory-picker-surfaces-and-boot-advertisement.zh.md)——为什么把浏览器注册、Host 解析与 slot 占用分开。
- [native 后端](../directory-picker-native/README.zh.md) 与 [browse 后端](../directory-picker-browse/README.zh.md)——本包挂载的两种能力。
- [ui-directory-picker-native](../../client/ui-directory-picker-native/README.zh.md) 与 [ui-directory-picker-browse](../../client/ui-directory-picker-browse/README.zh.md)——浏览器半部在其间做选择的 provider Factory。

-----

<a id="model-experience"></a>
## 模型体验

无。GUI Host 的目录选择插件只挂载一个后端行并发布一个页面启动事实，不注册任何面向模型的内容。

#### KV Cache 影响

无；本包既不组装也不发送任何 provider 请求。

## 已知限制与推迟的工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明启动期采样何时可能误判 Host，以及常驻注册两种 surface 的代价。它们是本包当前的约束，不是待办清单。

- **检测从启动上下文推断操作者位置，而没有任何启动侧信号能证明它**——脱离 SSH 启动的 tmux 会话会丢失 `SSH_*` 标记；Aqua 会话之外的 Darwin 进程仍被算作有显示；本地工作站启动后经 `ssh -L` 访问的请求来自 `127.0.0.1`，会解析为 `native` 并在无人值守的工作站上打开 chooser。错误的 `native` 选择会退化为后端既有的可重试失败对话框；这类部署应安排能解析为 `browse` 的 Host 事实，因为不存在运行期覆盖。
- **Linux chooser 探针只读 `PATH`**——通过其他方式可达的 zenity/kdialog 仍会解析为 `browse`；把其中任一装到 `PATH` 上，下次启动即恢复 `native` 资格。
- **仅启动期，无覆盖入口**——每次激活对启动事实采样一次，并把该决策服务给所有渲染出的页面；浏览器在激活时据此选择，之后不再重读。Host 面被 Loader 重启时会重新采样，已打开的页面保留自己启动时收到的通告。按连接自适应（同一服务器对本地浏览器用 native、对远程浏览器用 browse）需要在通告值中追加字段，并在客户端选择策略中加入浏览器本地事实，目前未实现。
- **把回环暴露给远程的反向代理会隐藏远程浏览器**——同时把请求 `Host` 与 `Origin` 改写为回环 authority 的反向代理能通过浏览器信任检查，于是远程浏览器仍解析为 `native`，在 Host 显示器上打开 chooser；能解析为 `browse` 的 Host 事实可以避免。
- **两种 surface 永远都加载**——每个 web-app 页面都会下载并注册 browse 对话框的 bundle、样式表和字典，以及 native 驱动器，无论挂载了哪个后端。这是无条件注册两种实现的代价。
- **名册漏掉某个 provider 包不会被检测到**——通告仍会选中它、slot 仍被占用，但统一 occurrence 不渲染任何东西。静态 web-app 名册永远包含两个 provider，其测试也固定了这一点；不改渲染器就没有公开的 SlotRegistry API 能查询定义是否存活。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
