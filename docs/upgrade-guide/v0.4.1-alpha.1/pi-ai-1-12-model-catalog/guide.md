---
kind: upgrade-guide
description: "The pi-ai 1.12.0 catalog removes 22 chat model entries, lowers the capacities of 11 models and makes one OpenCode model text-only."
---

# pi-ai 1.12.0 model catalog changes

English | [中文](guide.zh.md)

## Change

Upgrading pi-ai from 1.11.0 to 1.12.0 removes the following entries from the built-in chat catalog. DSH reports missing entries in stored `modelOverrides` and rejects new overrides for these IDs.

| Provider | Removed model IDs |
|---|---|
| `amazon-bedrock` | `amazon.nova-2-lite-v1:0`, `anthropic.claude-fable-5-1`, `anthropic.claude-fable-5-2`, `anthropic.claude-haiku-4-5-20251001-v1:0`, `anthropic.claude-opus-4-1-20250805-v1:0`, `anthropic.claude-opus-4-5-20251101-v1:0`, `anthropic.claude-sonnet-4-5-20250929-v1:0`, `meta.llama4-maverick-17b-instruct-v1:0`, `meta.llama4-scout-17b-instruct-v1:0`, `mistral.pixtral-large-2502-v1:0`, `writer.palmyra-x4-v1:0`, `writer.palmyra-x5-v1:0` |
| `huggingface` | `nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16`, `thinkingmachines/Inkling-Small` |
| `opencode`, `opencode-go` | `subq-savant-1.4-free` |
| `openrouter` | `inclusionai/ling-3.0-flash`, `nvidia/nemotron-3-nano-30b-a3b`, `scaledown/toolcall-fast:free`, `thinkingmachines/inkling-small` |
| `vercel-ai-gateway` | `moonshotai/kimi-k2.7-code`, `moonshotai/kimi-k2.7-code-highspeed` |

Every removed `amazon-bedrock` model keeps at least one entry with a geography prefix, such as `us.anthropic.claude-sonnet-4-5-20250929-v1:0`. The catalog lists prices for `subq-savant-1.4` and `scaledown/toolcall-fast`, the entries closest to the removed free variants.

An explicit `models` entry containing only a removed ID loses its catalog defaults. DSH reports an error for the entry on `amazon-bedrock` without a route-level `baseURL`, and on `opencode`, `opencode-go` and `openrouter` without a route-level `api`. On `huggingface` and `vercel-ai-gateway`, the entry still resolves with route defaults and no declared reasoning support. Catalog removal alone does not establish whether the endpoint still serves the model.

These limits decrease:

| Provider | Model ID | `contextWindow` | `maxTokens` |
|---|---|---|---|
| `huggingface` | `Qwen/Qwen3.8-27B` | 1,000,000 → 262,144 | unchanged |
| `openrouter` | `~deepseek/deepseek-flash-latest:tee`, `deepseek/deepseek-v4.1-flash-1214:tee` | unchanged | 393,216 → 65,536 |
| `openrouter` | `deepseek/deepseek-v4.1-flash-1017:tee` | unchanged | 943,718 → 65,536 |
| `openrouter` | `meta-llama/llama-3.1-8b-instruct` | unchanged | 117,964 → 16,384 |
| `openrouter` | `meta/muse-spark-open` | 1,048,576 → 1,000,000 | 943,718 → 262,144 |
| `openrouter` | `minimax/minimax-m4` | 1,048,576 → 1,000,000 | 943,718 → 524,288 |
| `openrouter` | `qwen/qwen3-next-80b-a3b-instruct` | unchanged | 235,929 → 16,384 |
| `openrouter` | `qwen/qwen3.5-35b-a3b` | unchanged | 131,072 → 81,920 |
| `openrouter` | `tencent/hy4-flash` | 1,048,576 → 524,288 | increased |
| `vercel-ai-gateway` | `tencent/hy4-flash` | 1,024,000 → 262,144 | unchanged |

`opencode/nemotron-3.5-super-vl-free` no longer declares image input, so DSH rejects new images sent to it and replaces images already in the Session history with a text placeholder.

## Migration

1. In Settings → Models, check each affected provider. Replace removed IDs in your default model, presets and affected Sessions. DSH does not substitute another model automatically. On `amazon-bedrock`, choose the prefixed ID that your AWS account and region can use.
2. In `cordis.patch.yml` and other profile patches, remove stale `providers.<provider>.modelOverrides.<id>` entries and update `providers.<provider>.models`. To keep a model the endpoint still serves, confirm its protocol and capabilities and [configure a custom route](../../../../packages/llm/llm-pi-ai/README.md) if necessary.
3. Check explicit `maxTokens` and `contextWindow` settings against the selected model.
4. Restart the profile, check for model diagnostics and send a short prompt on each affected route.
