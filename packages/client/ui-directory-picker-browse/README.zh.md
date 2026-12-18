---
description: "应用内目录浏览表面：directory.browser.web Component Factory 的提供者，即工作区目录流程使用的 Miller 分栏「选择工作区目录」对话框。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-directory-picker-browse

[English](README.md) | 中文

## 概述

本包以可复用的 Component Factory `directory.browser.web` 形式提供 Web GUI 的应用内目录浏览表面：一个「选择工作区目录」对话框，通过 Host 列出、导航并创建文件夹，不涉及任何操作系统选择框。web-app 名册在每个浏览器里注册该 Factory，与 Host 挂载了哪个后端无关；由 [`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.zh.md) 的浏览器半部选中它并填充 `ui-workspace` 声明的三个目录流程 slot。当浏览器为远程或进程内、没有本地操作系统选择器时选择 browse 交互；本地部署可优先选择 [`-native`](../ui-directory-picker-native/README.zh.md)。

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

只组合 web-app bundle。它的名册已经包含本 Factory；bundle 里的自适应 `directory-picker` 行负责挂载后端，[`dsh-host-directory-picker-auto`](../../host/directory-picker-auto/README.zh.md) 的浏览器半部在解析为 `browse` 的 Host 上选中本 Factory。在自适应行旁边再加一个具体后端行会立刻报错（`directoryPicker` 服务重复）。同一个对话框还注册为可复用的 `directory.browser.dialog` Factory，供拥有自己目录来源的所有者使用：所有者通过 slot 渲染器传入列目录调用、可选创建、状态与回调，Factory 负责注入本包翻译好的 label。当工作区流程发起目录请求时，用户看到应用内对话框：头部承载路径面包屑与可编辑路径区，未选中行时是一整栏层级，选中后该行分为层级与子项两栏。

### 导航与创建

逐级进入文件夹、直接编辑路径，或用前缀过滤最后一栏；宿主标记的隐藏条目默认不显示，直到页脚开关揭开。**新建文件夹**打开一个嵌套创建对话框，目标为选中的文件夹，并选中它创建出来的那个；**打开**采纳选中的文件夹，没有选中时回落到当前层级。确认一个目录即为选中的路径；关闭对话框即为取消。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

对话框是本包的 `DirectoryBrowser.tsx`，一个由 ui-primitives 原子组件构成的 680×500 Miller 分栏视图（在较矮或较窄的视口中限制尺寸）；所有者提供列目录调用并可选提供子目录创建，工作区拾取经 `ctx.uiWorkspace` 到达 Host 的 `listDirectory` 与 `createDirectory` 原语。它的文案住在自己包内的 `directory-browser` locale 命名空间下，`locales.ts` 中带类型的字典通过一次调用注册。`ctx.slots.registerFactory()` 安装两个定义：`directory.browser.web` 以 `DirectoryFlowOwnerProps` 为入参 props、`BrowseFlowInjected`（列目录/创建回调与翻译文案）为注入面；`directory.browser.dialog` 接受任意所有者的目录来源与可选的创建调用，并注入本包翻译好的 label。如果对话框自身的标题不能说明所有者的目录来源（例如另一台机器），所有者传入本地化的 `title`，它会替换对话框的标题和无障碍名称。两者都不依赖父声明，随本插件的 fiber 存活。浏览类失败留在对话框自己的提示区内，因此两个定义都不驱动所有者的 `onError` 分支。node 半部是一个空 `apply`，让插件留在宿主名单上。

New folder 和 Cancel 操作使用共享 [Button](../ui-primitives/README.zh.md) 的内侧细描边，保留布局边框，并使小数宽度的按钮保持完整描边。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当拾取面不够用时阅读以下页面。它们从浏览器半部进入宿主后端与它所填充的槽位。

- [dsh-host-directory-picker-browse](../../host/directory-picker-browse/README.zh.md)——本表面驱动的目录列出后端。
- [ui-workspace](../ui-workspace/README.zh.md)——声明目录流程槽位并拥有拾取对话。
- [ui-directory-picker-native](../ui-directory-picker-native/README.zh.md)——面向本地部署的原生操作系统选择器替代方案。
- [Web 客户端架构](../../../docs/subsystems/web-client.zh.md)——浏览器插件行如何加载并注册槽位。

-----

<a id="model-experience"></a>
## 模型体验

无，因为目录浏览器属于浏览器界面；本包中的任何内容都不会进入模型请求。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制界定了当前浏览表面。它们是当前包约束，不是通用文件浏览器对比或任务积压。

- **无搜索、无多选、无重命名或删除**——对话框只负责列出与创建目录；到达目标靠导航、编辑路径，或用前缀过滤最后一栏。
- **隐藏条目的过滤在客户端**——宿主始终列出隐藏条目并加标记，因此开关只改变对话框渲染什么。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
