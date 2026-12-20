---
kind: upgrade-guide
description: "辅助模型设置取代了标题和时间线的模型配置以及两种付费翻译提供方。"
---

# 将辅助请求迁移到 `auxiliary-model`

[English](guide.md) | 中文

## 变更

会话标题、时间线报告和模型翻译优先使用登录账号的 DeepSeek Flash，其次使用 API 密钥的 Flash，最后使用对话模型。接收对话内容并计费的提供方可能因此改变。自动审查默认仍使用对话模型。两种标题策略共用一项设置。

辅助模型与对话模型来自不同提供商时，仍遵循现有的[会话日志上传设置](../../../../packages/session/session-log-deepseek/README.zh.md#configuration)。即使是发给 DeepSeek 的标题请求，也可能包含待上传的会话事件和环境信息。如需关闭额外的日志上传，请将 `session-log-deepseek` 条目的 `config.enabled` 设为 `false`。任务输入和模型选择保持不变。

## 迁移

1. 在每份受影响的 `cordis.patch.yml` 中，将标题提供方的 `provider` 和 `model` 一起移到 `auxiliary-model` 的 `config.slots.session-title.model` 下。将 `timeline-experimental` 的 `reportReasoningEffort` 移到 `config.slots.timeline-report.reasoningEffort`。要使用对话模型，请将对应任务的 `config.slots.<task>.model` 设为 `conversation`。共用的 `config.default.model` 只接受 `automatic` 或一对 `provider` 和 `model`。自定义 TypeScript 标题提供方在启动时调用 `bindSessionTitleModel(ctx)`，将返回值写入 `SessionTitleLlmPreparedRequest` 的 `slot` 字段并传给 `executeSessionTitleLlm`。
2. 将 `translator` 和 `cot-translation` 的 `provider` 中的 `deepseek-account` 或 `deepseek-official` 改为 `llm`。`bing` 和 `google` 保持不变。将 `translator` 的 `deepseekTimeoutMs` 和 `deepseekMaxOutputTokens` 改为 `llmTimeoutMs` 和 `llmMaxOutputTokens`。TypeScript 调用方用 `LlmTranslationSpec` 和字面量 `llm` 替代 `PaidTranslationSpec` 和 `PaidTranslationProvider`。
3. 要继续使用 API 密钥调用 Flash 翻译并关闭思考，请应用以下补丁。如需使用账号计费，请将提供方改为 `deepseek-account`。将此配置档的所有覆盖项写在同一份 `slots` 映射中。

   ```yaml
   - id: auxiliary-model
     config:
       slots:
         session-title: { model: conversation }
         timeline-report: { model: conversation, reasoningEffort: low }
         translation:
           model: { provider: deepseek-official, model: deepseek-flash }
           reasoningEffort: 'off'
   ```

4. 在发起下一次请求前，运行 `dsh web --dump-config`，核对 `auxiliary-model` 下 `config.slots` 中的模型和推理等级。如需使用模型翻译，将**翻译服务**设为**所选模型**并保存。
