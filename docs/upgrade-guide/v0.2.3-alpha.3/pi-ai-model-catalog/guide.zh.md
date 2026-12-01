---
kind: upgrade-guide
description: "pi-ai 1.7.0 目录移除了 254 个模型 ID，降低了部分模型容量，并更换了 Qwen Token Plan 的端点。"
---

# pi-ai 1.7.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 依赖从 1.3.0 升级到 1.7.0。其目录移除了 254 个聊天模型 ID，新增 341 个。针对已移除 ID 保存的 `modelOverrides` 会报告目录条目缺失诊断；新的覆盖配置会被拒绝。显式 `models` 条目会失去目录默认值。

| 提供商 | 已移除的模型 ID |
|---|---|
| `openai`、`azure` | `gpt-4`, `gpt-4-turbo`, `gpt-4.1-nano`, `gpt-4o-2024-05-13`, `gpt-5-chat-latest`, `gpt-5.2-chat-latest`, `gpt-5.3-chat-latest`, `gpt-5.3-codex-spark`, `gpt-realtime-2.1`, `o1`, `o1-pro`, `o3-mini`, `o4-mini` |
| `openai-codex` | `gpt-5.3-codex-spark`, `gpt-5.5` |
| `google` | `gemini-2.5-computer-use-preview-10-2025`, `gemini-3.1-flash-lite-image`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-flash-live-preview` |
| `groq` | `llama-3.1-8b-instant`, `llama-3.3-70b-versatile`, `qwen/qwen3.6-27b` |
| `qwen-token-plan`、`qwen-token-plan-cn` | `deepseek-v3.2`, `deepseek-v4-flash` |
| `ant-ling` | `Ling-2.6-1T`, `Ling-2.6-flash`, `Ring-2.6-1T` |
| `xiaomi` 及其 token-plan 路由 | `mimo-v2.5`, `mimo-v2.5-pro`, `mimo-v2.5-pro-ultraspeed` |

以下提供商也移除了模型 ID：`openrouter`（47）、`vercel-ai-gateway`（33）、`mistral`（20）、`opencode`（16）、`github-copilot`（12）、`nvidia`（11）、`baseten`（10）、`opencode-go`（9）、`together`（9）、`amazon-bedrock`（8）、`cloudflare-ai-gateway`（8）、`cloudflare-workers-ai`（8）、`huggingface`（5）、`radius`（4）、`fireworks`（2）和 `google-vertex`（1）。

有 45 个模型的目录 `contextWindow` 或 `maxTokens` 降低：`openrouter` 18 个，`huggingface` 14 个，`vercel-ai-gateway` 4 个，`radius` 和 `together` 各 3 个，以及 `mistral/ministral-3b-2512`（`maxTokens` 131072）和两条 Qwen Token Plan 团队路由上的 `kimi-k2.7-code`（`maxTokens` 16384）。显式覆盖配置仍然优先。`radius/claude-haiku-5-5` 和 `radius/claude-opus-5` 不再提供推理等级 `off`。

Qwen Token Plan 路由使用 `https://token-plan.maas.qwencloudapi.com/compatible-mode/v1`，中国区路由使用 `https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1`。每条路由先读取自己的密钥变量，再读取共用变量：`QWEN_TOKEN_PLAN_TEAM_API_KEY`、`QWEN_TOKEN_PLAN_TEAM_CN_API_KEY`、`QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY` 或 `QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY`。请求默认值的变化见[另一份指南](../pi-ai-request-defaults/guide.zh.md)。

## 迁移

1. 启动配置并打开设置 → 模型。把每个已移除的 ID 换成该提供商列出的模型。检查端点、能力和价格；ID 没有自动替换。
2. 更新 `cordis.patch.yml`、预设补丁和受影响 Session 中的选择。删除过时的 `providers.<provider>.modelOverrides.<id>` 条目，并替换 `providers.<provider>.models` 列表中的已移除 ID。参见[配置参考](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. 对照端点支持的值检查容量和推理覆盖配置。对于 Qwen Token Plan 路由，删除只是重复旧默认值的 `baseURL` 覆盖配置。
4. 再次启动配置，确认模型没有配置诊断，并发送一条简短提示词。
