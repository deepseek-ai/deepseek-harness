---
description: "为各个 Agent 预设选择是否允许操作已授权的桌面应用，以及如何调用原生电脑操作工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-cua

[English](README.md) | 中文

## 概述

Host 启用原生提供方后，可以单独为每个 Agent 预设开启电脑操作。预设可以选择独立程序或供 PTC 调用的原始工具。其他预设的设置不变，应用授权仍由 Host 管理。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [相关文档](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在预设的 `config.plugins` 中加入以下条目。省略条目或在与 `name` 同级的位置设置 `disabled: true`，即可单独关闭该预设的工具、操作指引和技能。插件页的电脑操作总开关关闭时，所有预设都无法使用原生电脑操作。重新开启总开关会保留每个预设的选择。

```yaml
- id: tool-cua
  name: '@deepseek-ai/dsh-tool-cua'
  config:
    exposedTool: cua_run_code
```

传统模式和 MCP 服务器使用 [`config.exposedTool`](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-cua) 的默认值 `cua_run_code`。智能体模式设为 `cua`，在 `run_code` 中通过 `tools.cua` 调用。使用原生工具注册表的预设可设为 `cua` 来直接调用该工具。聊天和极简模式都省略该条目。聊天模式的[工具白名单](../../core/tool-registry-native/README.zh.md)只允许搜索和抓取网页。如果要在聊天模式的副本中启用电脑操作，还要把选定的工具名加入白名单。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

[插件](src/index.ts)在预设作用域内订阅 Host 的可选服务 `cuaTools`。卸载提供方时，所有预设都会移除相关工具、指引和技能。更新预设后，新建的 Agent 使用新配置，已有的 Agent 保留原来的版本。

</details>

<a id="further-exploration"></a>
## 相关文档

- [电脑操作](../cua/README.zh.md)介绍权限设置、运行要求和操作指引。
- [Agent 预设](../../preset/agent-preset/README.zh.md)介绍插件列表。

<a id="model-experience"></a>
## 模型体验

### 电脑操作

#### 模型可见内容

选定的工具、[操作指引](../cua/README.zh.md#model-experience)和可选的 `computer-use` 技能属于同一个作用域。

#### Token 影响

省略该插件后，预设不再提供工具定义、操作指引和随包附带的技能目录项。

#### KV Cache 影响

工具可用性变化可能改变请求前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- Host 必须启用原生电脑操作。提供方配置为 `agentPreset: false` 时只提供原始工具。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护说明</summary>

无。

</details>
