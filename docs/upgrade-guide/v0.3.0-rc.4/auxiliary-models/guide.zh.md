---
kind: upgrade-guide
description: "辅助模型设置取代了标题和时间线的模型配置以及两种付费翻译提供方。"
---

# 将辅助请求迁移到 `auxiliary-model`

[English](guide.md) | 中文

## 变更

会话标题、时间线报告和模型翻译优先使用登录账号的 DeepSeek Flash，其次使用 API 密钥的 Flash，最后使用对话模型。接收对话内容并计费的提供方可能因此改变。自动审查默认仍使用对话模型。两种标题策略共用一项设置。

辅助模型与对话模型来自不同提供商时，仍遵循现有的[会话日志上传设置](../../../../packages/session/session-log-deepseek/README.zh.md#configuration)。即使是发给 DeepSeek 的标题请求，也可能包含待上传的会话事件和环境信息。如需关闭额外的日志上传，请将 `session-log-deepseek` 条目的 `config.enabled` 设为 `false`。任务输入和模型选择保持不变。

加载器在激活前验证各插件的配置。保留旧的时间线推理等级会导致整个时间线插件无法启动，迁移后即可恢复。直接忽略旧字段可能改变定时请求的推理等级和费用。旧翻译限制不等于默认值时，翻译插件也会停止加载，以免改变请求时限和输出上限。

## 迁移

1. 在 `cordis.patch.yml` 中，将标题提供方的 `provider` 和 `model` 一起移到 `auxiliary-model-session-title` 行的 `config.model` 下。将 `timeline-experimental` 的 `reportReasoningEffort` 移到 `auxiliary-model-timeline-report` 行的 `config.reasoningEffort`。任务行的 `config.model` 可设为 `conversation`、`auxiliary` 或一对 `provider` 和 `model`。共用的 `auxiliary-model` 行保留 `config.default.model`，只接受 `automatic` 或一对 `provider` 和 `model`。自定义 TypeScript 标题提供方在启动时调用 `bindSessionTitleModel(ctx)`，将返回值写入 `SessionTitleLlmPreparedRequest` 的 `slot` 字段并传给 `executeSessionTitleLlm`。
2. 将 `translator` 和 `cot-translation` 的 `provider` 中的 `deepseek-account` 或 `deepseek-official` 改为 `llm`。`bing` 和 `google` 保持不变。将 `translator` 的 `deepseekTimeoutMs` 和 `deepseekMaxOutputTokens` 改为 `llmTimeoutMs` 和 `llmMaxOutputTokens`。TypeScript 调用方用 `LlmTranslationSpec` 和字面量 `llm` 替代 `PaidTranslationSpec` 和 `PaidTranslationProvider`。
3. 以下示例继续使用 API 密钥调用 Flash 翻译并关闭思考。请将示例中的标题和时间线设置替换为原有的提供方、模型和推理等级。原先未指定时间线推理等级时请省略该字段。如需使用账号计费，请将提供方改为 `deepseek-account`。每项任务各占一行，后续补丁只替换目标行的配置。

   ```yaml
   - id: auxiliary-model-session-title
     config: { model: conversation }
   - id: auxiliary-model-timeline-report
     config: { model: conversation, reasoningEffort: low }
   - id: auxiliary-model-translation
     config:
       model: { provider: deepseek-official, model: deepseek-flash }
       reasoningEffort: 'off'
   ```

4. 运行 `dsh web --dump-config`，核对 `auxiliary-model` 下的 `config.default` 以及各项任务行的配置。自动模式在输出中显示为 `automatic`，实际提供方在请求时确定。如需使用模型翻译，将**翻译服务**设为**所选模型**并保存。复用原付费译文需要相同的提供方、模型、输出上限和显式指定的 `off` 推理等级。省略等级可能触发新的付费请求。
