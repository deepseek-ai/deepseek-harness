---
kind: upgrade-guide
description: "pi-ai 1.10.0 目录移除了 39 个聊天模型条目，降低了 6 个 OpenRouter 模型的输出上限，并取消了 3 个模型的部分推理档位。"
---

# pi-ai 1.10.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 从 1.9.0 升级到 1.10.0 后，内置聊天模型目录移除了下列条目。已保存的 `modelOverrides` 引用这些 ID 时，DSH 会报告目录条目缺失，并拒绝为这些 ID 新增覆盖配置。

| 提供商 | 已移除的模型 ID |
|---|---|
| `github-copilot` | `claude-fable-5`、`gemini-3.8-flash`、`gemini-4-argon`、`kimi-k3`、`grok-4.6` |
| `huggingface` | `deepseek-ai/DeepSeek-R1-0528`、`deepseek-ai/DeepSeek-V3-0324`、`google/gemma-3-4b-it`、`meta-llama/Llama-3.2-3B-Instruct`、`meta-llama/Llama-4-Scout-17B-16E-Instruct`、`Qwen/Qwen2.5-Coder-32B-Instruct`、`Qwen/Qwen2.5-VL-72B-Instruct` |
| `opencode` | `flint-40b-free`、`tinsel-alpha-free` |
| `openrouter` | `openai/gpt-5-mini:batch`、`openai/gpt-5-nano:batch`、`openai/gpt-5-pro`、`openai/gpt-5-pro:batch`、`openai/gpt-5:batch`、`openai/o3`、`openai/o3-pro`、`openai/o3:batch`、`particle-ai/particle-1:free`、`tencent/hy3` |
| `radius` | `balanced`、`cheap`、`claude-opus-4-5`、`gemini-4-argon`、`precise` |
| `vercel-ai-gateway` | `openai/gpt-5-batch`、`openai/gpt-5-fast`、`openai/gpt-5-mini-batch`、`openai/gpt-5-mini-fast`、`openai/gpt-5-nano-batch`、`openai/gpt-5-pro`、`openai/gpt-5-pro-batch`、`openai/o3`、`openai/o3-fast`、`openai/o3-pro` |

如果显式配置的 `models` 条目只填写了已移除的 ID，该条目会失去目录默认值。没有路由级覆盖配置时，DSH 在 `github-copilot`、`opencode` 和 `openrouter` 上无法推断协议，在 `radius` 上缺少 `baseURL`。在 `huggingface` 和 `vercel-ai-gateway` 上，条目仍可解析，但会采用路由默认值，且不再声明推理能力。仅凭目录移除无法判断端点是否仍提供该模型。

`openrouter` 上，`google/gemini-4-argon:batch`、`stepfun/step-5`、`tencent/hy4`、`z-ai/glm-5.3-flash`、`qwen/qwen3-next-80b-a3b-instruct`、`qwen/qwen3.5-397b-a17b` 的 `maxTokens` 均已降低。其中 `stepfun/step-5` 的 `contextWindow` 也从 1,048,576 降至 1,000,000 个 token。

`baseten` 上的 `deepseek-ai/DeepSeek-V4.1-Flash-1017` 和 `deepseek-ai/DeepSeek-V4.1-Flash-1017-Fast` 取消了 `xhigh` 档位。`opencode-go` 上的 `step-5` 取消了 `off` 和 `minimal` 档位。指定了不支持的档位时，请求会在发送前失败。

## 迁移

1. 在设置 → 模型中检查受影响的提供商。替换默认模型、预设和受影响 Session 中已移除的 ID。DSH 不会自动替换模型。
2. 在 `cordis.patch.yml` 和其他 profile 补丁中删除失效的 `providers.<provider>.modelOverrides.<id>` 条目，并更新 `providers.<provider>.models`。若要保留端点仍提供的模型，请确认其协议和能力，必要时[配置自定义路由](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. 对照所选模型检查显式配置的 `maxTokens`、`contextWindow` 和 `reasoning`。重新启动 profile，检查有无模型配置诊断，并通过每条受影响的路由发送一条简短提示词。
