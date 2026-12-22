---
description: "面向会话标题提供方的共享模型执行策略：路由、上限、取消、请求记录与流式组装。"
kind: "package-library"
---

# @deepseek-ai/dsh-session-title-llm

[English](README.md) | 中文

## 概述

`dsh-session-title-llm` 在一致且固定的执行控制下执行一次准备好的辅助标题请求。每个提供方提供自己的系统指令、用户输入、源消息归因与输出解释。本包负责解析路由、限制输入、输出与端到端时长，在整个流式处理期间保持调用方取消有效，记录模型可见的确切请求，并组装流。无效或迟到的操作结果在替换标题前被拒绝。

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

作为部署方，通过[首消息](../session-title-first-prompt-llm/README.zh.md)或[全消息](../../experimental/session-title-all-prompts-llm/README.zh.md)提供方插件配置此策略。作为提供方作者，构建自己的准备输入，并通过共享函数执行。

### 执行提供方请求

插件启动时向 `ctx.sessionTitle` 注册提供方，并调用一次 `bindSessionTitleModel(ctx, page)`。重复注册提供方会抛出错误。每次请求都将返回的 `slot` 与 `system`、`input` 和 `messageSeqs` 一同传给 `executeSessionTitleLlm`。

可选参数 `page` 指定客户端显示标题控件的位置。首消息提供方属于隐藏组合包，使用默认值 `'builtin'`。只有可见组合包中的行才能传入 `'bundle'`，例如全消息提供方所在的行。

每个请求都带有 `currentTitle`，即服务在调用时捕获的最新已接纳标题快照，包括已接纳的回退标题。提供方自行决定是否使用它：全消息提供方只锚定来源为提供方的标题（包括继承自不同提供方的标题），并把回退、用户与不存在的标题视为初始生成。首消息提供方忽略 `currentTitle`。

<a id="title-model"></a>
### 路由与失败约定

两种标题策略默认使用共享辅助模型，推理强度取模型支持的最低等级，不受共享推理强度设置影响。如需替换默认设置，请在 [`auxiliary-model-session-title` 配置项](../../llm/auxiliary-model/README.zh.md)中设置 `config.model` 和 `config.reasoningEffort`。若模型不支持标题任务明确指定的推理强度，请求会在发送前停止。

主模型路由来自已记录的 `request/header`。首次请求之前刷新标题时，需要选择无需主模型路由即可确定的模型。执行器在发送前检查完整输入、准备适配器调用，并将确切请求记录到 `session/title-llm-request`。超时限制包含选择模型的时间。取消、超时或运行错误会使调用失败，即使适配器随后返回结果也不会采纳。提供方收到组装后的内容、模型标识及结束原因 `stop`、`tool-calls` 或 `max-tokens`。

### 配置

<a id="configuration"></a>

每个提供方都需要配置以下执行控制和各自的标题长度目标。

| 键 | 默认值 | 含义 |
|---|---|---|
| `maxInputBytes` | 必填 | 准备好的用户输入的 UTF-8 字节上限 |
| `maxOutputTokens` | 必填 | 标题输出 token 上限，独立于对话请求 |
| `timeoutMs` | 必填 | 运行时定时器限制内的端到端时限 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释生成路径；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

两种提供方共用执行限制、模型与推理强度选择、取消、请求记录和流式组装逻辑。各提供方负责提示词措辞、标题长度目标和输出解释。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置 schema 与校验、路由解析、请求上限、分发、记录与流式组装 |

### 请求流程

执行器依据 `maxInputBytes` 检查完整输入，并将标题槽位的 `configure` 函数传给 `ctx.llm.prepareCall()`，根据已绑定适配器的能力选择推理强度。函数把确切输入、输出上限与解析后的强度记录到 `session/title-llm-request`，然后在共享截止时间内通过同一捕获的适配器代次分发。`purpose: 'session-title'` 仅提供归属标注。请求不带 agent loop 身份，也不进入对话历史。生成失败仍保留请求记录。 本包在 `LlmRequestPurposeMap` 中声明 `session-title`；导入其公开入口即可加载该声明。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当生成策略不够用时阅读以下页面。它们从它所插入的服务逐步进入消费它的提供方插件。

- [会话标题服务](../session-title/README.zh.md)——标题服务、回退行为与提供方注册约定。
- [会话标题子系统](../../../docs/subsystems/session-title.zh.md)——持久标题状态与辅助请求记录。
- [首消息标题提供方](../session-title-first-prompt-llm/README.zh.md)——根据第一条符合条件的用户消息生成标题。
- [全消息标题提供方](../../experimental/session-title-all-prompts-llm/README.zh.md)——根据所有符合条件的用户消息生成标题。
- [会话包映射](../README.zh.md)——相邻的持久化、投影、标题与遥测包。

-----

<a id="model-experience"></a>
## 模型体验

### 辅助标题请求

#### 模型看到什么

标题模型会收到由提供方拥有的系统指令，以及一条包含提供方所拥有输入的用户消息。执行器记录并分发这些确切取值，不做重建；封装方式与输出指令都归提供方所有，并由[首消息](../session-title-first-prompt-llm/README.zh.md)与[全消息](../../experimental/session-title-all-prompts-llm/README.zh.md) README 记录。

#### Token 影响

标题请求会为准备好的输入消耗 token，推理与输出合计最多使用 `maxOutputTokens`。主 agent 的历史、token 上限与推理强度保持不变。

#### KV Cache 影响

不会使主请求的 KV Cache 失效。辅助缓存复用由提供方决定：此执行器分发提供方确切的系统提示词与输入，因此复用取决于各提供方对各次修订的封装方式。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义被接受的生成形态。它们是当前包约束。

- **输出由提供方解释**——执行器返回组装后的内容块与终止结束原因，不决定接受或拒绝；各随附提供方的 README 记录其接纳策略。
- **整体输入字节上限**——它对超过 `maxInputBytes` 的准备输入直接拒绝，而不是将其截断。
- **推理预算**——按配置的强度推理可能在模型返回文本之前就耗尽标题输出上限。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
