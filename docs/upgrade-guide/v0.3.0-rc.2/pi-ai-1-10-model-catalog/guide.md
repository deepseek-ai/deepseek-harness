---
kind: upgrade-guide
description: "The pi-ai 1.10.0 catalog removes 39 chat model entries, lowers six OpenRouter output limits and drops reasoning levels on three models."
---

# pi-ai 1.10.0 model catalog changes

English | [中文](guide.zh.md)

## Change

Upgrading pi-ai from 1.9.0 to 1.10.0 removes the following entries from the built-in chat catalog. DSH reports missing entries in stored `modelOverrides` and rejects new overrides for these IDs.

| Provider | Removed model IDs |
|---|---|
| `github-copilot` | `claude-fable-5`, `gemini-3.8-flash`, `gemini-4-argon`, `kimi-k3`, `grok-4.6` |
| `huggingface` | `deepseek-ai/DeepSeek-R1-0528`, `deepseek-ai/DeepSeek-V3-0324`, `google/gemma-3-4b-it`, `meta-llama/Llama-3.2-3B-Instruct`, `meta-llama/Llama-4-Scout-17B-16E-Instruct`, `Qwen/Qwen2.5-Coder-32B-Instruct`, `Qwen/Qwen2.5-VL-72B-Instruct` |
| `opencode` | `flint-40b-free`, `tinsel-alpha-free` |
| `openrouter` | `openai/gpt-5-mini:batch`, `openai/gpt-5-nano:batch`, `openai/gpt-5-pro`, `openai/gpt-5-pro:batch`, `openai/gpt-5:batch`, `openai/o3`, `openai/o3-pro`, `openai/o3:batch`, `particle-ai/particle-1:free`, `tencent/hy3` |
| `radius` | `balanced`, `cheap`, `claude-opus-4-5`, `gemini-4-argon`, `precise` |
| `vercel-ai-gateway` | `openai/gpt-5-batch`, `openai/gpt-5-fast`, `openai/gpt-5-mini-batch`, `openai/gpt-5-mini-fast`, `openai/gpt-5-nano-batch`, `openai/gpt-5-pro`, `openai/gpt-5-pro-batch`, `openai/o3`, `openai/o3-fast`, `openai/o3-pro` |

An explicit `models` entry containing only a removed ID loses its catalog defaults. Without route overrides, DSH cannot infer the protocol on `github-copilot`, `opencode` or `openrouter`, and lacks a `baseURL` on `radius`. On `huggingface` and `vercel-ai-gateway`, the entry still resolves with route defaults and no declared reasoning support. Catalog removal alone does not establish whether the endpoint still serves the model.

On `openrouter`, `maxTokens` decreases for `google/gemini-4-argon:batch`, `stepfun/step-5`, `tencent/hy4`, `z-ai/glm-5.3-flash`, `qwen/qwen3-next-80b-a3b-instruct`, `qwen/qwen3.5-397b-a17b`. The `contextWindow` of `stepfun/step-5` also decreases from 1,048,576 to 1,000,000 tokens.

On `baseten`, `deepseek-ai/DeepSeek-V4.1-Flash-1017` and `deepseek-ai/DeepSeek-V4.1-Flash-1017-Fast` lose `xhigh`. On `opencode-go`, `step-5` loses `off` and `minimal`. Requests specifying an unsupported level fail before dispatch.

## Migration

1. In Settings → Models, check each affected provider. Replace removed IDs in your default model, presets and affected Sessions. DSH does not substitute another model automatically.
2. In `cordis.patch.yml` and other profile patches, remove stale `providers.<provider>.modelOverrides.<id>` entries and update `providers.<provider>.models`. To keep a model the endpoint still serves, confirm its protocol and capabilities and [configure a custom route](../../../../packages/llm/llm-pi-ai/README.md) if necessary.
3. Check explicit `maxTokens`, `contextWindow` and `reasoning` settings against the selected model. Restart the profile, check for model diagnostics and send a short prompt on each affected route.
