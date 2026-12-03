---
kind: upgrade-guide
description: "The pi-ai 1.7.0 catalog removes 254 model IDs, lowers some model capacities, and moves the Qwen Token Plan endpoints."
---

# pi-ai 1.7.0 model catalog changes

English | [中文](guide.zh.md)

## Change

The pi-ai dependency changes from 1.3.0 to 1.7.0. Its catalog removes 254 chat model IDs and adds 341. Stored `modelOverrides` for a removed ID report missing-catalog diagnostics; new overrides are rejected. Explicit `models` entries lose their catalog defaults.

| Provider | Removed model IDs |
|---|---|
| `openai`, `azure` | `gpt-4`, `gpt-4-turbo`, `gpt-4.1-nano`, `gpt-4o-2024-05-13`, `gpt-5-chat-latest`, `gpt-5.2-chat-latest`, `gpt-5.3-chat-latest`, `gpt-5.3-codex-spark`, `gpt-realtime-2.1`, `o1`, `o1-pro`, `o3-mini`, `o4-mini` |
| `openai-codex` | `gpt-5.3-codex-spark`, `gpt-5.5` |
| `google` | `gemini-2.5-computer-use-preview-10-2025`, `gemini-3.1-flash-lite-image`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-flash-live-preview` |
| `groq` | `llama-3.1-8b-instant`, `llama-3.3-70b-versatile`, `qwen/qwen3.6-27b` |
| `qwen-token-plan`, `qwen-token-plan-cn` | `deepseek-v3.2`, `deepseek-v4-flash` |
| `ant-ling` | `Ling-2.6-1T`, `Ling-2.6-flash`, `Ring-2.6-1T` |
| `xiaomi` and its token-plan routes | `mimo-v2.5`, `mimo-v2.5-pro`, `mimo-v2.5-pro-ultraspeed` |

These providers also remove IDs: `openrouter` (47), `vercel-ai-gateway` (33), `mistral` (20), `opencode` (16), `github-copilot` (12), `nvidia` (11), `baseten` (10), `opencode-go` (9), `together` (9), `amazon-bedrock` (8), `cloudflare-ai-gateway` (8), `cloudflare-workers-ai` (8), `huggingface` (5), `radius` (4), `fireworks` (2), and `google-vertex` (1).

Catalog `contextWindow` or `maxTokens` decreases for 45 models: 18 on `openrouter`, 14 on `huggingface`, 4 on `vercel-ai-gateway`, 3 each on `radius` and `together`, `mistral/ministral-3b-2512` (`maxTokens` 131072), and `kimi-k2.7-code` on both Qwen Token Plan team routes (`maxTokens` 16384). Explicit overrides still take precedence. `radius/claude-haiku-5-5` and `radius/claude-opus-5` no longer offer reasoning `off`.

The Qwen Token Plan routes use `https://token-plan.maas.qwencloudapi.com/compatible-mode/v1` and, for the China routes, `https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`. Each route reads its own key variable before the shared one: `QWEN_TOKEN_PLAN_TEAM_API_KEY`, `QWEN_TOKEN_PLAN_TEAM_CN_API_KEY`, `QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY`, or `QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY`. Request default changes have a [separate guide](../pi-ai-request-defaults/guide.md).

## Migration

1. Start the profile and open Settings → Models. Replace each removed ID with a model the provider lists. Check endpoints, capabilities, and prices; IDs have no automatic replacement.
2. Update selections in `cordis.patch.yml`, preset patches, and affected Sessions. Remove obsolete `providers.<provider>.modelOverrides.<id>` entries and replace removed IDs in `providers.<provider>.models` lists. See the [configuration reference](../../../../packages/llm/llm-pi-ai/README.md).
3. Review capacity and reasoning overrides against the endpoint's supported values. For a Qwen Token Plan route, remove a `baseURL` override that only repeated the earlier default.
4. Start the profile again, confirm the model has no configuration diagnostic, and send a short prompt.
