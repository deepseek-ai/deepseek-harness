---
description: "让 Agent 告诉用户刚发现或完成了什么，以及接下来要做什么。"
kind: "package-reference"
---

# @deepseek-ai/dsh-progress-updates

[English](README.md) | 中文

## 概述

让 Agent 告诉用户刚发现或完成了什么，以及接下来要做什么。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在预设或 profile 中挂载此条目。将条目的 `disabled` 字段设为 `true` 即可关闭进度提示。

```yaml
- id: progress-updates
  name: '@deepseek-ai/dsh-progress-updates'
```

<a id="understand-the-implementation"></a>
## 理解实现

插件在挂载作用域注册 `behavior:progress-updates` 系统提示词段落。卸载条目会移除该注册。

<a id="further-exploration"></a>
## 进一步探索

- [系统提示词组装](../../../docs/subsystems/system-prompt.zh.md)

<a id="model-experience"></a>
## 模型体验

### 进度更新

#### 模型看到什么

该段落位于人设前缀之后。

##### 进度更新指引

```markdown
Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next.
```

#### Token 影响

固定文本会增加作用域内请求的输入 token。

#### KV Cache 影响

各步骤的文本保持稳定，前缀可以复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 具体的汇报时机和措辞由模型决定。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
