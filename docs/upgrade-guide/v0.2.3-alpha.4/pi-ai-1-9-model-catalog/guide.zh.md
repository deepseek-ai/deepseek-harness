---
kind: upgrade-guide
description: "pi-ai 1.9.0 目录移除了 22 个聊天模型 ID，其中包括两条 Qwen Token Plan 普通路由各 3 个，并降低了部分 OpenRouter 模型的容量。"
---

# pi-ai 1.9.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 依赖从 1.8.0 升级到 1.9.0。在 DSH 列出的提供商中，其目录移除了 22 个聊天模型 ID，新增 55 个。针对已移除 ID 保存的 `modelOverrides` 会报告目录条目缺失诊断；新的覆盖配置会被拒绝。显式 `models` 条目会失去目录默认值。

| 提供商 | 已移除的模型 ID |
|---|---|
| `qwen-token-plan`、`qwen-token-plan-cn` | `glm-5`, `kimi-k2.5`, `MiniMax-M2.5` |
| `openrouter` | `amazon/nova-premier-v1`, `baidu/ernie-5.5-flash-preview:free`, `mistralai/devstral-2512`, `mistralai/mistral-large`, `mistralai/mistral-large-2407`, `mistralai/mistral-saba`, `mistralai/mixtral-8x22b-instruct`, `openai/gpt-3.5-turbo-0613`, `openai/gpt-3.5-turbo-16k`, `openai/gpt-4`, `ricursiveai/ripple-65b-preview`, `tencent/hy4-preview` |
| `opencode-go` | `hy3`, `hy4-preview` |
| `opencode` | `claude-sonnet-4-5` |
| `together` | `reflection/Beam-1.0-501B-A23B` |

`openrouter` 的 8 个模型的目录 `contextWindow` 或 `maxTokens` 降低：`deepseek/deepseek-v3.2`、`deepseek/deepseek-v4-flash-0731`、`deepseek/deepseek-v4.1-flash`、`google/gemma-3-27b-it`、`meta/muse-glimmer-30b`、`moonshotai/kimi-k3.1-pro`、`nvidia/nemotron-3.5-lightning` 和 `qwen/qwen3-235b-a22b-2507`。`huggingface` 的 13 个模型的推理档位有变化，`mistral/zai-glm-5-4` 开始接受图像输入。显式覆盖配置仍然优先。

目录还列出了 `google-ai-ultra`，它需要应用自行注册的 Google 客户端。DSH 不提供该提供商。

## 迁移

1. 启动配置并打开设置 → 模型。把每个已移除的 ID 换成该提供商列出的模型。检查端点、能力和价格；ID 没有自动替换。
2. 更新 `cordis.patch.yml`、预设补丁和受影响 Session 中的选择。删除过时的 `providers.<provider>.modelOverrides.<id>` 条目，并替换 `providers.<provider>.models` 列表中的已移除 ID。参见[配置参考](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. 对照端点支持的值，检查上面所列模型的容量和推理覆盖配置。
4. 再次启动配置，确认模型没有配置诊断，并发送一条简短提示词。
