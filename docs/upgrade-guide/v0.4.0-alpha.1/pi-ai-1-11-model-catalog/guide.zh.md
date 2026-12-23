---
kind: upgrade-guide
description: "pi-ai 1.11.0 目录移除了 57 个聊天模型条目，降低了 30 个模型的容量，并为 2 个模型各取消了一个推理档位。"
---

# pi-ai 1.11.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 从 1.10.0 升级到 1.11.0 后，内置聊天模型目录移除了下列条目。已保存的 `modelOverrides` 引用这些 ID 时，DSH 会报告目录条目缺失，并拒绝为这些 ID 新增覆盖配置。

| 提供商 | 已移除的模型 ID |
|---|---|
| `azure`、`openai` | `gpt-5`、`gpt-5-mini`、`gpt-5-nano`、`gpt-5-pro`、`o3`、`o3-pro` |
| `cloudflare-ai-gateway` | `claude-sonnet-4-5`、`gpt-4.1-nano`、`gpt-5`、`gpt-5-mini`、`gpt-5-nano`、`o3`、`o3-mini`、`o4-mini` |
| `github-copilot` | `mai-code-1.1-flash` |
| `huggingface` | `inclusionAI/Ling-3.0-flash`、`inclusionAI/Ling-3.0-flash-VL`、`Qwen/Qwen3.8-Flash-Next` |
| `meta` | `muse-spark-1.2-contributor`、`muse-spark-1.3-contributor` |
| `nvidia` | `mistralai/mistral-large-4-1t-a52b` |
| `opencode` | `seaglass-alpha-free`、`tidepool-alpha-free` |
| `opencode-go` | `muse-ember-1.1-free`、`muse-spark-1.2-contributor`、`muse-spark-1.3-contributor` |
| `openrouter` | `~google/gemini-hydrogen-latest`、`inclusionai/ling-3.0-flash-vl`、`meta/muse-ember-1.1:free`、`meta/muse-spark-1.2-contributor`、`meta/muse-spark-1.3-contributor`、`z-ai/glm-4.5`、`z-ai/glm-4.5v`、`z-ai/glm-5-turbo` |
| `together` | `Qwen/Qwen3.6-Plus`、`Qwen/Qwen3.7-Max`、`Qwen/Qwen3.7-Plus`、`Qwen/Qwen3.8-Flash`、`Qwen/Qwen4-Max` |
| `vercel-ai-gateway` | `meta/muse-spark-1.2-contributor`、`meta/muse-spark-1.3-contributor`、`minimax/minimax-m2.7`、`moonshotai/kimi-k2`、`openai/o1`、`openai/o4-mini`、`thinkingmachines/inkling` |
| `zai` | `glm-4.7`、`glm-5-turbo`、`glm-5.2`、`glm-5.2-highspeed`、`glm-5.3-highspeed` |

如果显式配置的 `models` 条目只填写了已移除的 ID，该条目会失去目录默认值。没有路由级 `api` 时，DSH 在 `azure`、`cloudflare-ai-gateway`、`github-copilot`、`opencode`、`opencode-go` 和 `openrouter` 上无法推断协议。在其他提供商上，条目仍可解析，但会采用路由默认值，且不再声明推理能力。仅凭目录移除无法判断端点是否仍提供该模型。

26 个模型的 `maxTokens` 和 8 个模型的 `contextWindow` 降低，主要集中在 `openrouter` 和 `baseten`。例如，`openrouter/~google/gemini-flash-latest` 的输出上限从 943,718 降至 65,536 个 token，`openrouter/qwen/qwen4-35b-a3b` 的上下文窗口从 1,048,576 降至 500,000 个 token。

`google/gemini-flash-latest` 取消了 `minimal` 档位，`radius/mistral-large-4` 取消了 `off` 档位。指定了不支持的档位时，请求会在发送前失败。

在 `google` 上，`gemini-pro-latest` 和 `gemini-robotics-er-2-preview` 改为接收思考等级而非 token 预算，因此 `thinkingBudgets` 对它们不再生效。后一个模型在 `google-vertex` 上有相同变化。

## 迁移

1. 在设置 → 模型中检查受影响的提供商。替换默认模型、预设和受影响 Session 中已移除的 ID。DSH 不会自动替换模型。
2. 在 `cordis.patch.yml` 和其他 profile 补丁中删除失效的 `providers.<provider>.modelOverrides.<id>` 条目，并更新 `providers.<provider>.models`。若要保留端点仍提供的模型，请确认其协议和能力，必要时[配置自定义路由](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. Session 或 profile 使用了已取消的推理档位时，改选其他档位。对照所选模型检查显式配置的 `maxTokens` 和 `contextWindow`。
4. 重新启动 profile，检查有无模型配置诊断，并通过每条受影响的路由发送一条简短提示词。
