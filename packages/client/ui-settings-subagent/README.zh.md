---
description: "dsh Web 客户端插件页上的子智能体设置页：subagent 命名空间的委派深度与并行容量，以及 subagent-model-selection 里的子智能体默认模型和 Agent 可选的模型，同一页一次保存。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-subagent

[English](README.md) | 中文

## 概述

在侧栏打开**插件**，在官方分组里选择**子智能体**，即可设置委派可以多深、多宽，子智能体默认使用哪个模型，以及 Agent 可以为子智能体选择哪些模型。页面把 Host 的两个命名空间 `subagent` 与 `subagent-model-selection` 收在一次保存之下；Host 服务其中任一命名空间时页面就存在，并只显示被服务的部分。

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

**运行限制**把**最大递归深度**和**子智能体并行数量上限**并排放置，窄屏时上下堆叠；每个标签旁的信息按钮展开它的规则——深度是一张两行示例表，容量是计数口径——填了不在范围内的整数会阻止保存并在字段下说明。深度让位于工具自己的上限；容量统计同一主 Agent 下所有层级存活的子智能体，主 Agent 不计入。

**模型选择**的第一行是**允许 Agent 为子智能体选择模型**。开启后显示授权列表。关闭后列表隐藏，已勾选的模型会保留。已开启模型选择的旧配置可直接点击一次**保存**，让默认模型的授权生效。打开页面不会写入设置。

**子智能体默认模型**始终显示在第二行。Agent 没有指定模型且委派工具没有自带模型时，子智能体使用此项。选择**与父 Agent 相同**可清除默认模型覆盖。

列表首行的**与父 Agent 相同**独立于所有提供方，跟随调用时父 Agent 当前使用的模型。默认项始终勾选且不可取消，包括默认跟随父 Agent 的情况。只保留默认项也可以保存。改选其他默认模型后，原默认项恢复之前的手动勾选状态，保存并重新打开页面后也一样。

每个提供方默认展开。点击名称或箭头可单独收起或展开该组。多个提供方同名时，分组标题和默认模型菜单会在名称后用括号标出提供方 ID。每行先显示模型 ID，显示名与 ID 不同时跟在其后。收起后仍可点击**全选**或**全不选**。这两个操作只影响该提供方当前可用且未锁定的模型，不影响父模型选项和其他提供方。

授权列表的**已保存但当前不可用**分组保留提供方不再公布的已保存模型。非默认项可直接取消勾选，当前默认项需先更换默认模型才能取消勾选。对于不可用的模型，默认模型菜单只保留已保存的默认项和当前草稿中的默认项。

个别提供方加载失败时，页面会提示失败并保留其他组。如果整个目录加载失败，无论开关状态如何，都可以在默认模型菜单里点击**重试**。菜单保持打开，重试按钮原位显示至少 800 毫秒的加载动画。

一次**保存**通过各自的命名空间写入两个部分，每次写入都以其草稿读取时的修订号作栅栏。两次写入相互独立：Host 拒绝的部分保留草稿并报告失败，另一部分照常落地；被更新的 Host 修订号超越的模型草稿会以冲突形式报告并要求放弃，而不是覆盖较新的路由。离开页面即丢弃所有草稿。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

宿主半侧是一个空的 `apply`，只为让本包占一条 Loader 行，客户端模块系统据此送出浏览器半侧。浏览器半侧通过 `ctx.configForms.get` 分别绑定两个命名空间：`SubagentLimitsCardController` 用 `ui-primitives` 的共享 `SettingsFormModel` 暂存运行限制，字段规格只接受不低于各自下限的安全整数；`SubagentModelSelectionCardController` 自己维护草稿，因为模型选择要作为一次带修订栅栏的 `mutate` 保存（清除默认路由即取消设置该字段），它在表单就绪后加载 `remote.models.catalog()` 并把已存储的路由与之合并，在 `llm/adapters-updated` 与 `settings/document-updated` 时重读目录，连接重置时丢弃草稿。`subagentCardFace` 把两者合成 `SubagentCard` 在共享 `SettingsForm` 里渲染的一个 face，保存时校验两部分并写入有改动的那些。页面通过 `ctx.configForms.whileServed` 监视两个命名空间，注册进插件页的 `plugins.item` slot。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-plugin-manager](../ui-plugin-manager/README.zh.md)——插件页以及本页注册进去的 `plugins.item` slot。
- [ui-settings](../ui-settings/README.zh.md)——本页依赖的设置 scope 与"命名空间被服务期间"的监视。
- [ui-primitives](../ui-primitives/README.zh.md)——运行限制部分渲染的设置表单模型与字段。
- [tool-subagent](../../subagent/tool-subagent/README.zh.md)——注册这两个命名空间的委派工具。

-----

<a id="model-experience"></a>
## 模型体验

无，本包是浏览器侧的设置界面，不注册任何模型面。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **清除默认值会恢复部署值**——**与父 Agent 相同**会移除用户覆盖值；自行设置了 `defaultModel` 的组合会回落到该路由，页面会将其报告为保存失败。
- **目录只在三种信号下重读**——适配器变化、文档提交和重连；在这三者之外开始公布模型的提供方，要等下一次信号或点击**重试**才会出现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
