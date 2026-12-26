---
description: "Web 插件如何注册斜杠命令、装饰宿主命令和使用 CommandUi 服务定义。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-commands

[English](README.md) | 中文

## 概述

Web 插件可以添加斜杠命令来打开选择器或执行动作。对于已有的宿主命令，插件也可以在用户未提供参数时打开选择器或执行动作。带参数的宿主命令仍按原有方式执行。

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

标准 Web 组合包已包含两行命令配置。自定义组合除了挂载[输入框和输入触发器](../ui-commands/README.zh.md#use-this-package)，还需按以下顺序挂载这两个包：

```yaml
- id: client-commands
  name: '@deepseek-ai/dsh-client-commands'
- id: ui-commands
  name: '@deepseek-ai/dsh-client-ui-commands'
```

在插件中注入 `commandUi`。用 `ctx.commandUi.register` 注册新的客户端命令，或用 `ctx.commandUi.decorate` 装饰已有宿主命令。如果宿主命令不存在，装饰不会添加菜单项。两个方法都返回一个函数，调用它即可注销并释放名称。

从 `@deepseek-ai/dsh-client-commands/client` 导入贡献项、装饰和选项类型。`@deepseek-ai/dsh-client-ui-commands/client` 也转出这些类型。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

[客户端入口](src/client/index.ts) 导出 Cordis 抽象服务类 `CommandUi` 并声明 `ctx.commandUi`。该服务分别管理贡献项和装饰。在同一张注册表中重复注册同一名称会抛出异常。[服务提供方](../ui-commands/src/client/service.ts) 实现 `popupFor` 和 `dismiss`，前者获取会话的弹窗控制器，后者关闭指定命令的弹窗。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下包使用命令 API：

- [ui-commands](../ui-commands/README.zh.md)——命令派发与弹窗。
- [ui-conversation](../ui-conversation/README.zh.md)——输入框中的「文件」动作。
- [ui-permission-presets](../ui-permission-presets/README.zh.md)——不带参数的 `/permission` 命令打开的选择器。

-----

<a id="model-experience"></a>
## 模型体验

无，注册命令不会执行命令处理器。

#### KV Cache 影响

无。本包不组装模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

自定义组合需要服务提供方：

- `client-commands` 行只加载服务定义。没有 `ui-commands` 这样的服务提供方，插件就无法使用 `ctx.commandUi`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
