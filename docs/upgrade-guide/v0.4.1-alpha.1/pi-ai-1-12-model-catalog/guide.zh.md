---
kind: upgrade-guide
description: "pi-ai 1.12.0 目录移除了 22 个聊天模型条目，降低了 11 个模型的容量，并将一个 OpenCode 模型改为仅支持文本。"
---

# pi-ai 1.12.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 从 1.11.0 升级到 1.12.0 后，内置聊天模型目录移除了下列条目。已保存的 `modelOverrides` 引用这些 ID 时，DSH 会报告目录条目缺失，并拒绝为这些 ID 新增覆盖配置。

| 提供商 | 已移除的模型 ID |
|---|---|
| `amazon-bedrock` | `amazon.nova-2-lite-v1:0`、`anthropic.claude-fable-5-1`、`anthropic.claude-fable-5-2`、`anthropic.claude-haiku-4-5-20251001-v1:0`、`anthropic.claude-opus-4-1-20250805-v1:0`、`anthropic.claude-opus-4-5-20251101-v1:0`、`anthropic.claude-sonnet-4-5-20250929-v1:0`、`meta.llama4-maverick-17b-instruct-v1:0`、`meta.llama4-scout-17b-instruct-v1:0`、`mistral.pixtral-large-2502-v1:0`、`writer.palmyra-x4-v1:0`、`writer.palmyra-x5-v1:0` |
| `huggingface` | `nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16`、`thinkingmachines/Inkling-Small` |
| `opencode`、`opencode-go` | `subq-savant-1.4-free` |
| `openrouter` | `inclusionai/ling-3.0-flash`、`nvidia/nemotron-3-nano-30b-a3b`、`scaledown/toolcall-fast:free`、`thinkingmachines/inkling-small` |
| `vercel-ai-gateway` | `moonshotai/kimi-k2.7-code`、`moonshotai/kimi-k2.7-code-highspeed` |

`amazon-bedrock` 上每个被移除的模型都至少保留了一个带地理区域前缀的条目，例如 `us.anthropic.claude-sonnet-4-5-20250929-v1:0`。与被移除的免费变体最接近的条目是 `subq-savant-1.4` 和 `scaledown/toolcall-fast`，目录为它们标注了价格。

如果显式配置的 `models` 条目只填写了已移除的 ID，该条目会失去目录默认值。在 `amazon-bedrock` 上没有路由级 `baseURL` 时，或在 `opencode`、`opencode-go` 和 `openrouter` 上没有路由级 `api` 时，DSH 会对该条目报错。在 `huggingface` 和 `vercel-ai-gateway` 上，条目仍可解析，但会采用路由默认值，且不再声明推理能力。仅凭目录移除无法判断端点是否仍提供该模型。

以下容量降低：

| 提供商 | 模型 ID | `contextWindow` | `maxTokens` |
|---|---|---|---|
| `huggingface` | `Qwen/Qwen3.8-27B` | 1,000,000 → 262,144 | 不变 |
| `openrouter` | `~deepseek/deepseek-flash-latest:tee`、`deepseek/deepseek-v4.1-flash-1214:tee` | 不变 | 393,216 → 65,536 |
| `openrouter` | `deepseek/deepseek-v4.1-flash-1017:tee` | 不变 | 943,718 → 65,536 |
| `openrouter` | `meta-llama/llama-3.1-8b-instruct` | 不变 | 117,964 → 16,384 |
| `openrouter` | `meta/muse-spark-open` | 1,048,576 → 1,000,000 | 943,718 → 262,144 |
| `openrouter` | `minimax/minimax-m4` | 1,048,576 → 1,000,000 | 943,718 → 524,288 |
| `openrouter` | `qwen/qwen3-next-80b-a3b-instruct` | 不变 | 235,929 → 16,384 |
| `openrouter` | `qwen/qwen3.5-35b-a3b` | 不变 | 131,072 → 81,920 |
| `openrouter` | `tencent/hy4-flash` | 1,048,576 → 524,288 | 提高 |
| `vercel-ai-gateway` | `tencent/hy4-flash` | 1,024,000 → 262,144 | 不变 |

`opencode/nemotron-3.5-super-vl-free` 不再声明图片输入，因此 DSH 会拒绝新发送给它的图片，并将会话历史中已有的图片替换为一段占位文本。

## 迁移

1. 在设置 → 模型中检查受影响的提供商。替换默认模型、预设和受影响 Session 中已移除的 ID。DSH 不会自动替换模型。在 `amazon-bedrock` 上，选择你的 AWS 账户和区域可用的带前缀 ID。
2. 在 `cordis.patch.yml` 和其他 profile 补丁中删除失效的 `providers.<provider>.modelOverrides.<id>` 条目，并更新 `providers.<provider>.models`。若要保留端点仍提供的模型，请确认其协议和能力，必要时[配置自定义路由](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. 对照所选模型检查显式配置的 `maxTokens` 和 `contextWindow`。
4. 重新启动 profile，检查有无模型配置诊断，并通过每条受影响的路由发送一条简短提示词。
