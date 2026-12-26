---
description: "客户端插件如何为输入框提供斜杠命令和引用，并处理选中的候选项。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-input-trigger

[English](README.md) | 中文

## 概述

客户端插件可在用户输入 `/` 后提供命令建议，在输入 `@` 后提供引用建议。用户选中候选项后，由提供候选项的来源处理。要在输入框中显示建议，还需挂载 [ui-input-trigger](../ui-input-trigger/README.zh.md)。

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

注入 `inputTriggers`，通过 `ctx.effect(() => ctx.inputTriggers.registerSource(source))` 注册[输入来源](src/types.ts)。触发字符和来源名称的组合必须唯一。注销来源会从已打开的菜单中移除它的候选项。

需要实时更新时，来源可以在查询候选项时调用 `request.refreshAfter(delayMs)`。本次请求完成后，控制器按指定延迟再次查询该来源。注销来源时，只取消该来源的查询和定时刷新。修改查询或关闭菜单时，所有来源的查询和定时刷新都会取消，包括因所有分组都没有候选项而自动关闭菜单的情况。候选项使用稳定的 `value`，排序变化时就能保持同一项高亮。高亮项位置不变时，刷新列表会保留用户的滚动位置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

[服务](src/client/service.ts) 为每个会话绑定解析一个[控制器](src/client/controller.ts)。控制器跟踪光标、取消已被取代的候选请求，并把选择交给对应来源。只有草稿仍匹配选中范围时，输入框才应用编辑。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下插件提供候选项或使用选择结果：

- [ui-commands](../ui-commands/README.zh.md)——斜杠命令。
- [ui-reference](../ui-reference/README.zh.md)——文件与会话引用。
- [ui-conversation](../ui-conversation/README.zh.md)——输入框与草稿编辑。

-----

<a id="model-experience"></a>
## 模型体验

无。命令行为和引用序列化由各注册来源负责。

#### KV Cache 影响

无。本包不组装模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

注册和菜单状态的生命周期不同：

- 来源在全局注册，不按会话注册。每个会话有独立的菜单状态。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
