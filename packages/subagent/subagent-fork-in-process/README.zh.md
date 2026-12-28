---
description: "如何向进程内子 agent（智能体）委派任务，让它继承父级对话中已完成的步骤。"
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-fork-in-process

[English](README.md) | 中文

## 概述

用 `fork` 提供方委派任务时，子 agent 会继承父级历史，包括本轮先前步骤的结果。子 agent 看不到正在执行的步骤，因此请在任务中写明该步骤新增的指令。任务无需对话历史时，选择 `spawn`。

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

当委派的工作必须建立在父级对话之上时，挂载此后端。常用路径与 spawn 相同：加载 subagent 服务与本后端，再把 `dsh-tool-subagent` 之类的委派工具指向 `fork` 提供方。

### 何时选择

后续分析、审查等工作需要对话上下文时，选择 fork。子 agent 有独立的工具作用域。如果子 agent 必须在本进程外运行，选择进程外后端。

<a id="seed-boundary"></a>
### 初始内容边界

一个步骤包含它的新输入、一次模型请求及该请求的工具调用。父级先查询文件，在下一步委派任务时，子 agent 能看到查询结果。子 agent 继承委派步骤开始前父级的全部事件，包括步骤之间完成的工作，例如上下文压缩（context compaction）。它看不到该步骤的新输入、父级的回复和其中的任何工具调用。在一轮的第一步委派时，子 agent 只能看到以往轮次的对话。

插件在步骤外调用 `startActivation()` 时，子 agent 继承父级截至调用时已记录的全部事件，包括空闲时的变更、首步开始前的事件和步骤之间的工作。父级日志为空时，子 agent 从空历史开始。

### 最小配置

先加载 subagent 服务与本后端，再配置一个委派工具。此组合暴露由 fork 支撑的 `subagent` 工具：

```yaml
- name: '@deepseek-ai/dsh-subagent'
- name: '@deepseek-ai/dsh-subagent-fork-in-process'
- name: '@deepseek-ai/dsh-tool-subagent'
  config:
    provider: fork
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `providerName` | `fork` | 注册到 `ctx.subagents` 的提供方名称 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-subagent-fork-in-process)是每个受支持字段及其 JSDoc 的穷尽式真源。

### 一次 fork 委派会做什么

一次工具调用创建后台子 agent 并立即返回其名称。子级在自己的会话中工作，父级通过完成通知收到其最终答案。子级也可以通过 `send_message` 发送消息。被拒绝的启动不会留下已发布的子 agent；工作流等程序调用方可以直接等待 activation 的结果。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释后端背后的设计决策，以及[使用本包](#use-this-package)中行为的来源。

### 设计理念

管理器在受理委派时同步读取 `turnBoundaryOf(parent.session)`。如果父级正在执行某个步骤，切点就在该步骤的 `step/start` 之前，否则就在日志末尾。两种情况都无需扫描日志。父级后续的事件不会改变切点。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 提供方注册：`Config` schema、能力与上下文声明 |

### 运行流程

管理器把 `parent.session.readonlyView().fork(childId, { at, meta, signal })` 的结果交给 `agents.createFromData(data, options)`。日志为空时，管理器调用 `agents.create`。Session Data 在继承的前缀之后以 `forked` 结束尚未闭合的轮次。子 agent 继承已记录预设下的 `turn/start` 时，该预设随之锁定，即使首步尚未开始。服务拒绝显式指定 `agentPreset`，允许覆盖模型和限制深度。

继承的日志中可能包含排队输入。`session/end-seed` 标记会丢弃父级已取走但尚未交给步骤的输入，初始化时再清空子级的队列副本。这些输入只由父级处理。

管理器在继承的事件之后写入委派时获取的权限设置，覆盖日志中对应的旧设置。

### 生命周期绑定

委派工具以后台 activation 创建子级，并返回子级名称。父级与子级共享相同的消息工具定义及顺序；身份运行时上下文中的父级名称和初始任务中的返回指导都位于继承历史之后。工作流以调用方收集模式等待结果，不向父级发送完成通知。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面；它们从共享 subagent 模型进入兄弟后端、委派工具与配置目录。

- [Subagent 子系统](../../../docs/subsystems/subagent.zh.md)——启动请求、结果、提供方约定与进程内深度和初始内容。
- [dsh-subagent-spawn-in-process](../subagent-spawn-in-process/README.zh.md)——全新子级的兄弟后端。
- [dsh-tool-subagent](../tool-subagent/README.zh.md)——指向该提供方的面向模型委派工具。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-subagent-fork-in-process)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 子 agent 历史与包络

#### 模型看到什么

子 agent 的模型先收到继承的历史，再收到 `Agent <parent name> sent a message: ` 和原样传递的任务内容。父级的预设版本提供角色设定和工具。父级 agent 的局部限制不会复制到子级。

#### Token 影响

只要父级已完成一个步骤，即使在首轮委派，子 agent 的请求也会包含保留的历史。此后子 agent 独立累积 token。

#### KV Cache 影响

在提供方与模型相同的前提下，子 agent 可以复用继承的逐字节相同前缀。生成的 SDK 差异、路由变化，或冷恢复时的历史 descriptor 覆盖，可能在继承历史之前使复用失效；后续子 agent 历史仅追加。可继续消息不会增加子级专属的系统提示词区段或工具 schema；父级 ID 与返回指导在初始委派任务中位于继承历史之后。

### 父级工具结果（间接）

#### 模型看到什么

父级通过 `dsh-tool-subagent` 先收到子级名称，随后收到包含最终答案的完成通知。子级自行编写的消息通过 `send_message` 到达；继承的前缀与内部工作保留在子会话中。

#### Token 影响

父级输入增加一个取决于数据的最终结果，并保留到上下文压缩（context compaction）为止。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明何时选择该后端是错误的；它们是当前包约束。

- **一次性快照**——父级后续的事件不会通过 fork 传给子 agent。
- **前缀复用取决于请求输入是否匹配**——父级与子级的消息定义都逐字节相同；生成的 SDK 差异、路由变化或恢复的历史覆盖仍可破坏相等性。
- **随附 fork 工具不公开子级 LLM（大语言模型）路由选择**——它们继承父级提供方与模型，使复制的历史仍有资格复用 KV Cache。在某项改动能保留复用或公开有界重算成本前，路由选择保持禁用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
