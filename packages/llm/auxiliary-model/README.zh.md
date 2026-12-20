---
description: "配置共用的辅助模型，并为各项任务单独指定模型和推理等级。"
kind: "package-reference"
---

# @deepseek-ai/dsh-auxiliary-model

[English](README.md) | 中文

## 概述

在配置档的 `cordis.patch.yml` 中指定共用的默认模型和推理等级。会话标题、模型翻译和时间线报告默认使用共用的辅助模型。自动审查默认使用对话模型。每项任务都可以单独指定模型和推理等级。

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

基础组合包提供 `auxiliary-model`。在配置档的 `cordis.patch.yml` 中设置[模型偏好](../../../docs/config-catalog.zh.md#deepseek-aidsh-auxiliary-model)。每次操作开始时读取一次生效配置。

每项任务都有独立的 `auxiliary-model-<任务名>` 配置行。基础组合包为 `session-title`、`timeline-report`、`translation` 和 `auto-review` 提供这些行。只需修改目标行。同一行的后续补丁会替换该行的整个 `config`。省略 `model` 时沿用任务声明的默认模型。

```yaml
- id: auxiliary-model
  config:
    default: { model: automatic }
- id: auxiliary-model-session-title
  config: { model: auxiliary, reasoningEffort: 'off' }
- id: auxiliary-model-timeline-report
  config: { model: conversation }
- id: auxiliary-model-translation
  config:
    model: { provider: deepseek-official, model: deepseek-flash }
```

`automatic` 依次查询 `deepseek-account` 和 `deepseek-official` 是否提供 `deepseek-flash`。提供方不存在或未列出该标识时才继续查询。两者都没有时使用对话模型。适配器返回错误或推理失败时停止本次操作。DeepSeek 适配器在远程查询失败时仍可返回上次成功获取的目录或内置目录。缺少必需的对话模型时返回 `AUXILIARY_MODEL_UNAVAILABLE`。

任务指定的推理等级适用于任何模型选择。任务未指定等级时，仅跟随辅助模型的任务继承其等级。其他情况由调用方决定。继承的模型不支持指定等级时，服务记录警告并使用调用方的策略。任务明确指定的模型不支持指定等级时，请求失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

插件在加载时用 `AuxiliaryModel.bindSlot(ctx, { id, label, defaultModel })` 声明任务。通过返回的句柄调用 `resolve(conversation, signal)`。将返回的 `route` 传给 `llm.prepareCall`，在配置回调中调用 `effortFor(model)`，以实际发送请求的适配器支持的推理等级为准。插件停用时注销任务，保留已保存的配置。没有加载服务的组合使用对话模型。取消会立即结束当前等待。并发任务共享正在进行的 Flash 查询，直到适配器或目录变更。服务卸载时会等待已发起的查询结束，适配器一直不返回可能导致无法完成卸载。

要让新任务支持单独配置，在插件的组合包补丁中用 `insert` 添加一行。将 `name` 设为 `@deepseek-ai/dsh-auxiliary-model/slot`，将 `id` 设为 `auxiliary-model-` 加上声明的任务名。多个提供方共用同一项任务时，只挂载一行。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [LLM 服务](../llm/README.zh.md) — 模型发现、准备与流式调用。
- [模型配置](../../../docs/user/guide/providers.zh.md) — 提供商配置和模型选择。
- [LLM 能力家族](../README.zh.md) — 提供方适配器及相关服务。

<a id="model-experience"></a>
## 模型体验

通过选定的模型路由间接影响模型；调用方负责模型可见输入和请求控制。

#### KV 缓存影响

解析器不发送模型输入。选择变化可能改变后续辅助请求使用的提供方或模型；每个调用方负责其请求前缀。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **可用性由提供方负责** — 选定路由不会验证凭据、额度或精确模型支持情况；这些检查由请求准备及提供方负责。
- **回退需要调用方上下文** — 调用方未提供对话模型时，解析器不会推断 Session 或选择对话模型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
