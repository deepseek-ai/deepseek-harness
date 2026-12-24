---
description: "配置共用的辅助模型，并为各项任务单独指定模型和推理等级。"
kind: "package-reference"
---

# @deepseek-ai/dsh-auxiliary-model

[English](README.md) | 中文

## 概述

在**设置 → 模型**中指定共用的默认模型和推理等级。在**插件**中打开对应页面，为各项任务单独设置。标题、翻译和时间线报告默认使用共用的辅助模型。自动审查默认使用主模型。任务之间不能互相引用。

辅助请求可能将用户内容发给其他提供方并产生费用。选择**使用主模型**可以让任务使用当前对话的提供方。必应和谷歌使用各自的翻译服务。这些设置不会改变主模型。详见[辅助模型与会话日志上传](../../../docs/user/guide/providers.zh.md#auxiliary-models)。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 `auxiliary-model` 行的[共用配置](../../../docs/config-catalog.zh.md#deepseek-aidsh-auxiliary-model)中直接设置 `model`、`reasoningEffort` 和 `candidates`。每次操作开始时读取一次生效配置。

基础组合包为每项内置任务保留独立的 `auxiliary-model-<任务名>` 偏好行，即使任务插件已停用也会保留。任务名为 `session-title`、`timeline-report`、`translation` 和 `auto-review`。后续补丁会替换目标行的整个 `config`。任务的 `model` 设为 `primary` 时跟随当前对话选用的主模型，设为 `auxiliary` 时跟随共用的辅助模型。要固定模型，请指定提供方和模型。省略时沿用任务声明的默认值。任务之间不能互相引用。

```yaml
- id: auxiliary-model
  config:
    model: automatic
    candidates:
      - { provider: deepseek-account, model: deepseek-flash }
      - { provider: deepseek-official, model: deepseek-flash }
- id: auxiliary-model-session-title
  config: { model: auxiliary, reasoningEffort: 'off' }
- id: auxiliary-model-timeline-report
  config: { model: primary }
- id: auxiliary-model-translation
  config:
    model: { provider: deepseek-official, model: deepseek-flash }
```

共用的 `model` 接受默认值 `automatic` 或一对提供方与模型。自动模式按顺序精确匹配 `candidates` 中的各项。示例展示了默认顺序。提供方不存在或未列出该模型时才继续查询。全部未命中时使用主模型。适配器返回错误或推理失败时停止本次操作。DeepSeek 适配器在远程查询失败时可使用缓存或内置目录。缺少必需的主模型时返回 `AUXILIARY_MODEL_UNAVAILABLE`。

任务行显式指定的 `reasoningEffort` 适用于任何模型来源。若模型不支持该等级，准备请求时会在发送前返回 `UNSUPPORTED_REASONING_EFFORT`。未指定时，标题和翻译默认使用模型支持的最低等级，忽略共用等级。时间线和自动审查仅在跟随辅助模型时继承共用等级。模型不支持继承的等级时，服务记录警告并沿用适配器默认值。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

插件在加载时用 `AuxiliaryModel.bindSlot(ctx, { id, label, defaultModel, defaultEffort })` 声明任务。`lowest` 使用所选模型支持的最低推理等级。`inherit` 允许继承共用等级。控件显示在声明方所在组合包的设置页签中。隐藏的组合包或独立加载的插件应将第三个参数设为 `'builtin'`。相同声明共用一个列表项，最后一个声明方卸载后才移除。互相冲突的声明会报错。

第三方组合包自行提供偏好行，将 `name` 设为 `@deepseek-ai/dsh-auxiliary-model/slot`。行 ID 必须以 `auxiliary-model-` 开头，后接声明的任务 ID。配置档的覆盖值仅在对应行启用时生效。由 Loader 加载的插件在解析任务时，如果对应偏好行缺失或已停用，服务会发出警告并使用任务声明的默认值。

调用方可直接提供主模型及其提供方，也可提供按需读取它们的函数。调用 `slot.resolve(primary, signal)`，再将返回的 `route` 和 `configure` 传给 `ctx.llm.prepareCall(route, signal, configure)`。已绑定的适配器提供可用推理等级。没有加载服务的组合使用主模型。取消会结束调用方的等待。相同提供方和模型的并发查询共用一次读取，直到适配器或目录变更。服务卸载时会等待已发起的查询结束。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [LLM 服务](../llm/README.zh.md) — 模型发现、准备与流式调用。
- [实时配置表单](../../../docs/cookbook/adding-a-settings-card.zh.md) — 持久化与实时配置更新。
- [LLM 能力家族](../README.zh.md) — 提供方适配器及相关服务。

<a id="model-experience"></a>
## 模型体验

通过选定的模型路由间接影响模型；调用方负责模型可见输入和请求控制。

#### KV 缓存影响

解析器不发送模型输入。选择变化可能改变后续辅助请求使用的提供方或模型；每个调用方负责其请求前缀。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **可用性由提供方负责** — 选定路由不会验证凭据、额度或精确模型支持情况；这些检查由请求准备及提供方负责。
- **回退需要调用方上下文** — 解析器不能从 Session 推断主模型。任务需要该路由时，调用方必须提供主模型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
