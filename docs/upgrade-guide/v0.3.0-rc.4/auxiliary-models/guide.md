---
kind: upgrade-guide
description: "Auxiliary model settings replace title and Timeline overrides and the two paid translation providers."
---

# Move auxiliary requests to `auxiliary-model`

English | [中文](guide.zh.md)

## Change

Session titles, Timeline reports and model translation now prefer DeepSeek Flash through the signed-in account, then the API key, then the conversation model. This can change which provider receives conversation content and bills the request. Auto review keeps using the conversation model by default. Both title strategies share one setting.

The existing [session log upload setting](../../../../packages/session/session-log-deepseek/README.md#configuration) still applies when the auxiliary provider differs from the conversation provider. Even a title request to DeepSeek can include pending session events and environment details. To disable this extra upload, set `config.enabled` to `false` on the `session-log-deepseek` entry. This leaves the task input and model choice unchanged.

## Migration

1. In each affected `cordis.patch.yml`, move the title provider’s `provider` and `model` pair to `auxiliary-model` under `config.slots.session-title.model`. Move `timeline-experimental`’s `reportReasoningEffort` to `config.slots.timeline-report.reasoningEffort`. To use the conversation model, set `config.slots.<task>.model` to `conversation`. The shared `config.default.model` accepts only `automatic` or a provider and model pair. Custom TypeScript title providers call `bindSessionTitleModel(ctx)` at startup and pass its result as `slot` in `SessionTitleLlmPreparedRequest` to `executeSessionTitleLlm`.
2. Replace `deepseek-account` or `deepseek-official` with `llm` in the `provider` field of both `translator` and `cot-translation` where present. Leave `bing` and `google` unchanged. Rename `translator` fields `deepseekTimeoutMs` and `deepseekMaxOutputTokens` to `llmTimeoutMs` and `llmMaxOutputTokens`. TypeScript consumers use `LlmTranslationSpec` and the literal `llm` in place of `PaidTranslationSpec` and `PaidTranslationProvider`.
3. To keep API-key Flash translation with thinking off, apply the following patch. Substitute `deepseek-account` for account billing. Include all overrides for this profile in the same `slots` map.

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

4. Run `dsh web --dump-config` and check the model and reasoning effort under `auxiliary-model` → `config.slots` before the next request. For model translation, set **Translation service** to **Selected model** and save.
