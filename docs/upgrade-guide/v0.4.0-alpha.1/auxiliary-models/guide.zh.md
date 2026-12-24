---
kind: upgrade-guide
description: "辅助模型设置取代了标题和时间线的模型配置以及两种付费翻译提供方。"
---

# 将辅助请求迁移到 `auxiliary-model`

[English](guide.md) | 中文

## 变更

会话标题、时间线报告和模型翻译优先使用登录账号的 DeepSeek Flash，其次使用 API 密钥的 Flash，最后使用主模型。接收对话内容并计费的提供方可能因此改变。自动审查默认仍使用主模型。两种标题策略共用一项设置。

辅助模型与主模型来自不同提供商时，仍遵循现有的[会话日志上传设置](../../../../packages/session/session-log-deepseek/README.zh.md#configuration)。即使是发给 DeepSeek 的标题请求，也可能包含待上传的会话事件和环境信息。如需关闭额外的日志上传，请将 `session-log-deepseek` 条目的 `config.enabled` 设为 `false`。任务输入和模型选择保持不变。

加载器在激活前验证各插件的配置。保留旧的时间线推理等级会导致整个时间线插件无法启动，迁移后即可恢复。直接忽略旧字段可能改变定时请求的推理等级和费用。旧翻译限制不等于默认值时，翻译插件也会停止加载，以免改变请求时限和输出上限。

## 迁移

1. 在 `cordis.patch.yml` 中，将标题提供方的 `provider` 和 `model` 一起移到 `auxiliary-model-session-title` 行的 `config.model` 下。将 `timeline-experimental` 的 `reportReasoningEffort` 移到 `auxiliary-model-timeline-report` 行的 `config.reasoningEffort`。将任务模型设为 `primary` 可跟随当前对话选用的主模型，设为 `auxiliary` 可使用共享辅助模型。要固定模型，请指定一对 `provider` 和 `model`。若模型不支持任务明确指定的推理等级，请求会在发送前失败。标题和翻译默认使用模型支持的最低推理等级。共用的 `auxiliary-model` 行在 `config` 下直接设置 `model`、`reasoningEffort` 和有序的 `candidates`。`model` 接受 `automatic` 或一对 `provider` 和 `model`。自定义 TypeScript 标题提供方在启动时调用 `bindSessionTitleModel(ctx)`，用返回的 `slot` 替换 `SessionTitleLlmPreparedRequest` 中的 `selectReasoningEffort`。
2. 将 `translator` 和 `cot-translation` 的 `provider` 中的 `deepseek-account` 或 `deepseek-official` 改为 `llm`。`bing` 和 `google` 保持不变。将 `translator` 的 `deepseekTimeoutMs` 和 `deepseekMaxOutputTokens` 改为 `llmTimeoutMs` 和 `llmMaxOutputTokens`。TypeScript 调用方用 `LlmTranslationSpec` 和字面量 `llm` 替代 `PaidTranslationSpec` 和 `PaidTranslationProvider`。
3. 以下示例继续使用 API 密钥调用 Flash 翻译并关闭思考。请替换为原有的标题模型和时间线推理等级。原先未指定等级时请省略该字段。要使用账号提供的 Flash，请将提供方改为 `deepseek-account`。每个补丁会替换目标行的整个配置。

   ```yaml
   - id: auxiliary-model-session-title
     config: { model: primary }
   - id: auxiliary-model-timeline-report
     config: { model: primary, reasoningEffort: low }
   - id: auxiliary-model-translation
     config:
       model: { provider: deepseek-official, model: deepseek-flash }
       reasoningEffort: 'off'
   ```

4. 运行 `dsh web --dump-config` 核对显式覆盖值。输出省略了配置模式的默认值。若 `auxiliary-model` 行没有 `config.model`，请求时使用 `automatic`。在**设置 → 模型**中核对默认值，在**插件**中核对各项任务。如需使用模型翻译，将**翻译服务**设为**所选模型**并保存。复用原付费译文需要相同的提供方、模型、输出上限和显式指定的 `off` 推理等级。省略等级可能触发新的付费请求。
