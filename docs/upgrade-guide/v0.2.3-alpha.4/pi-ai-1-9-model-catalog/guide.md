---
kind: upgrade-guide
description: "The pi-ai 1.9.0 catalog removes 22 chat model IDs, including three on each Qwen Token Plan standard route, and lowers some OpenRouter model capacities."
---

# pi-ai 1.9.0 model catalog changes

English | [中文](guide.zh.md)

## Change

The pi-ai dependency changes from 1.8.0 to 1.9.0. Its catalog removes 22 chat model IDs and adds 55 on the providers DSH lists. Stored `modelOverrides` for a removed ID report missing-catalog diagnostics; new overrides are rejected. Explicit `models` entries lose their catalog defaults.

| Provider | Removed model IDs |
|---|---|
| `qwen-token-plan`, `qwen-token-plan-cn` | `glm-5`, `kimi-k2.5`, `MiniMax-M2.5` |
| `openrouter` | `amazon/nova-premier-v1`, `baidu/ernie-5.5-flash-preview:free`, `mistralai/devstral-2512`, `mistralai/mistral-large`, `mistralai/mistral-large-2407`, `mistralai/mistral-saba`, `mistralai/mixtral-8x22b-instruct`, `openai/gpt-3.5-turbo-0613`, `openai/gpt-3.5-turbo-16k`, `openai/gpt-4`, `ricursiveai/ripple-65b-preview`, `tencent/hy4-preview` |
| `opencode-go` | `hy3`, `hy4-preview` |
| `opencode` | `claude-sonnet-4-5` |
| `together` | `reflection/Beam-1.0-501B-A23B` |

Catalog `contextWindow` or `maxTokens` decreases for 8 `openrouter` models: `deepseek/deepseek-v3.2`, `deepseek/deepseek-v4-flash-0731`, `deepseek/deepseek-v4.1-flash`, `google/gemma-3-27b-it`, `meta/muse-glimmer-30b`, `moonshotai/kimi-k3.1-pro`, `nvidia/nemotron-3.5-lightning`, and `qwen/qwen3-235b-a22b-2507`. The reasoning levels of 13 `huggingface` models change, and `mistral/zai-glm-5-4` accepts image input. Explicit overrides still take precedence.

The catalog also lists `google-ai-ultra`, which needs a Google client that the application registers. DSH does not offer that provider.

## Migration

1. Start the profile and open Settings → Models. Replace each removed ID with a model the provider lists. Check endpoints, capabilities, and prices; IDs have no automatic replacement.
2. Update selections in `cordis.patch.yml`, preset patches, and affected Sessions. Remove obsolete `providers.<provider>.modelOverrides.<id>` entries and replace removed IDs in `providers.<provider>.models` lists. See the [configuration reference](../../../../packages/llm/llm-pi-ai/README.md).
3. Review capacity and reasoning overrides for the models listed above against the endpoint's supported values.
4. Start the profile again, confirm the model has no configuration diagnostic, and send a short prompt.
