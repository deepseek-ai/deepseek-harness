---
description: "用于原始 Session 日志、聊天节点检查与实时 Slot 树查看的可选 Web profile 层。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-inspector-profile

[English](README.md) | 中文

## 概述

启用这个可选组合包，即可在 Sidebar 检查 Session 数据、在底部面板打开 NodeJS 诊断和插槽检查页签，并增加「统计」会话页签。组合包启用两个 Inspector、「统计」视图和 Host fetch 采集；组合包自身在插件管理器中默认关闭。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

打开**插件**，点击**实验性插件**旁的**更多**并启用**开发者工具**；启用后它也会出现在主列表中。这会为当前 Web profile 选择 `@deepseek-ai/dsh-experimental-inspector-profile`。

「对话」和「轨迹」旁的**统计**页签展示每轮/每步的上下文、耗时、缓存和工具成本，详见[性能视图包](../client-ui-stats/README.zh.md)。从 Sidebar 的新建 tab 菜单或引导页打开**会话数据诊断**。[Session Inspector](../session-inspector/README.zh.md) 提供一个视图，可选择原始数据或对话分组展示形式，初始选中原始数据。

按 **Ctrl/Cmd+Shift+.** 可展开或收起底部面板中的 **NodeJS 诊断**，使用打包后的 DevTools 前端。面板的标签页栏首先显示内置的 NodeJS 诊断标签页，也显示其他插件贡献到 Inspector `devtools.bottom.tab` slot 的开发者工具标签页。启用组合包会启动本地调试后端和未经脱敏的 Host fetch 采集，不需要用户配置覆盖或调试参数。

点击面板标题旁的 **插槽**，无需 DevTools 前端即可检查实时 Slot 与 Factory 声明树：悬停或选择树行可预览或框出页面实例，使用检查模式从页面选取声明，并在属性面板查看声明、占用项和已渲染 DOM 实例；边界按钮绘制全部已渲染 Slot，树/属性分割宽度可调整。详见[插槽检查包](../client-ui-slot-inspector/README.zh.md)。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 启用会话数据诊断、插槽检查页签和 NodeJS 诊断后端，并设置 `captureFetch: true`，不依赖调试参数。调试与采集行为见 Inspector [README](../inspector/README.zh.md)。每个插件负责自身行为与生命周期。

</details>

-----

<a id="model-experience"></a>
## 模型体验

无，因为本组合包挂载开发者检查插件，不贡献模型上下文。

#### KV Cache 影响

无；本组合包不增加请求内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅支持 Web** — 检查视图依赖 Web 应用的 Session 服务。
- **内部诊断** — 组件开关保持可用，但没有专用 Web 调试按钮。显式启用后会进行未脱敏采集并允许执行本地代码，请参阅[安全限制](../inspector/README.zh.md#security)。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
