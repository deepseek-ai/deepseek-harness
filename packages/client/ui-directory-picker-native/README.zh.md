---
description: "原生目录选择表面：directory.browser.native Component Factory 的提供者，即工作区目录流程中驱动本地 Desktop 或 Host 操作系统选择器的无渲染组件。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-directory-picker-native

[English](README.md) | 中文

## 概述

本包以可复用的 Component Factory `directory.browser.native` 形式提供原生目录拾取表面。它的无渲染定义在每次工作区目录请求时打开本地机器上操作系统自带的选择器，并回报唯一结果：拾取的路径、取消或失败。web-app 名册在每个浏览器里注册它；当 Host 提供原生拾取时，[`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.zh.md) 的浏览器半部选中它并填充 `ui-workspace` 声明的三个目录流程 slot。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

只组合 web-app bundle。它的名册已经包含本 Factory；bundle 里的自适应 `directory-picker` 行负责挂载后端，[`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.zh.md) 的浏览器半部在解析为 `native` 的 Host 上选中本 Factory。在自适应行旁边再加一个具体后端行会立刻报错（`directoryPicker` 服务重复）。当工作区添加或选择器流程发起目录请求时，用户看到操作系统的文件夹对话框；拾取的路径被工作区流程采纳，取消则关闭对话框。

在本地 Electron 应用中，此流程使用 preload 提供的窄目录选择接口。取消和失败都不会改用 Host 选择器重试。普通 Web 使用 Host 调用；独立的浏览组合始终列出 Host 目录。

### 何时选择

当浏览器与 Host 运行在同一台机器上、操作系统对话框可以在那里打开时，选择此表面。当浏览器为远程或进程内、没有本地选择器时，选择 [`-browse`](../ui-directory-picker-browse/README.zh.md) 表面。两个 provider Factory 永远都注册，由自适应选择器的浏览器半部在启动时依据 Host 事实二选一；切换交互方式不是组合改动。

访问控制：该 Factory 定义只在当前 Peer 可以调用 `directoryPicker/pick` 时注册。owner 始终有权限。本包自身不占用任何 slot；没有诸如自适应目录选择浏览器半部这样的选择器时，该定义只是没有调用方。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`ctx.slots.registerFactory()` 在 `remoteAccess.whenAccess('directoryPicker/pick', …)` 授权内安装该定义；授权撤回即注销，下次授权再次注册。该定义以 `DirectoryFlowOwnerProps` 为入参 props、`NativeFlowInjected` 为注入面，存在本地 Desktop preload 桥时使用它，否则调用 Host。它在每个上升沿 `open` 时只武装一次，因此重渲染永远不会再拉起一个选择器；结算结果挂在 ref 上，让答复到达持有方最新的处理器。HMR（热模块替换）导致定义被替换时，卸载会整体丢弃结算：wire 没有按请求中止的机制，因此 Host 侧选择器会一直存活到被答复，而它的答复无处落地。node 半部是一个空 `apply`，让插件留在 Host 名单上。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当拾取面不够用时阅读以下页面。它们从浏览器半部进入 Host 后端与它所填充的 slot。

- [dsh-host-directory-picker-native](../../host/directory-picker-native/README.zh.md)——本表面驱动的操作系统选择器后端。
- [ui-workspace](../ui-workspace/README.zh.md)——声明目录流程 slot 并拥有拾取对话。
- [ui-directory-picker-browse](../ui-directory-picker-browse/README.zh.md)——面向远程与进程内部署的应用内浏览替代方案。
- [Web 客户端架构](../../../docs/subsystems/web-client.zh.md)——浏览器插件行如何加载并注册 slot。

-----

<a id="model-experience"></a>
## 模型体验

无，因为目录选择器属于浏览器界面；本包中的任何内容都不会进入模型请求。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制界定了原生选择器的适用时机。它们是当前包约束，不是通用选择器对比或任务积压。

- **无法取消已打开的选择器**——wire 没有按请求中止的机制，因此已显示在本地的选择器无法从浏览器关闭；被丢弃的结算会被忽略。
- **仅限本地承载**——Electron 对话框选择本地路径；普通 Web 打开 Host 选择器。远程浏览器与进程内部署使用 `-browse` 组合。平台失败经由持有方的可重试文件夹对话框呈现。
- **Linux 自动选择**——缺少 zenity 或 kdialog 时，Host 即使在 Desktop 中也选择浏览模式，不使用 Electron 对话框。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
