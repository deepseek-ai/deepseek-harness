---
kind: upgrade-guide
description: "pi-ai 1.8.0 改变了提供商请求的默认系统角色、空工具列表、Anthropic 消息线程和 HTTP 413 的分类。"
---

# pi-ai 1.8.0 请求默认值变更

[English](guide.md) | 中文

## 变更

pi-ai 从 1.3.0 升级到 1.8.0 后，以下默认值发生变化。配置中的显式覆盖仍然优先。

| 路由或行为 | 新行为 |
|---|---|
| `api.openai.com` 以外的 `openai-completions` 路由 | 推理模型的系统提示词使用 `system` 角色，不再使用 `developer` |
| 出现过工具调用、但不带工具的 `openai-completions` 请求 | 省略 `tools`，不再发送 `"tools": []`；要求该字段的代理（例如 Anthropic 前面的旧版 LiteLLM）会拒绝请求 |
| 位于 `api.anthropic.com` 的 `anthropic-messages` 路由 | 带 Session id 的请求在 `message-threads-2026-08-12` beta 下使用消息线程：请求是在端点最近一次应答的对话后面追加内容时，只发送新增的消息 |
| Anthropic 工具定义 | 非严格 schema 保留根部的 `additionalProperties`、`$schema`、`$defs` 和 `definitions`。升级前开始的 Session，其后续请求会省略此前记录的 Anthropic thinking |
| DeepSeek 系统提示词更新 | `deepseek-flash` 支持在历史中的原位置发送更新。已有历史中的后续系统消息在 `deepseek-v4-pro` 上以用户角色的系统提醒发送 |
| Groq 工具 | 内置模型默认关闭严格工具 schema，工具调用可以省略可选参数 |
| HTTP 413 响应 | 以 `CONTEXT_WINDOW_EXCEEDED` 失败，不再是 `INVALID_REQUEST` |
| `openai` 和 `opencode` 上的 `gpt-5.4`、`gpt-5.4-mini`、`gpt-5.4-pro`、`gpt-5.5` | 每个请求都声明当前工具，不再在历史中加载新增工具 |
| `openrouter/~anthropic/claude-*-latest` | 使用 `anthropic-messages`，不再使用 `openai-completions` |
| `google-generative-ai` 路由 | 接受 `xhigh` 推理等级 |

四个 `compat` 开关变为可配置：`requiresToolsWithToolHistory`、`requiresNonNullAssistantContent`、`promptCacheKeyMode` 和 `supportsMessageThreads`。`supportsStrictMode` 也适用于 `mistral-conversations`、`google-generative-ai` 和 `google-vertex`。已保存的历史会保留。凭据无需迁移。目录变化见[另一份指南](../pi-ai-model-catalog/guide.zh.md)。

## 迁移

1. 对于要求 `developer` 角色的网关，在 `cordis.patch.yml` 的路由或模型上设置 `compat.supportsDeveloperRole: true`。在 `openai-completions` 路由上，删除只是重复新默认值的 `supportsDeveloperRole: false`。
2. 对于在出现过工具调用后拒绝不带 `tools` 的请求的代理，设置 `compat.requiresToolsWithToolHistory: true`。
3. 要向 `api.anthropic.com` 发送完整请求，在路由上设置 `compat.supportsMessageThreads: false`。要通过会转发 `thread` 字段的网关使用线程，把它设为 `true`。
4. 用一条简短提示词、一次工具调用和同一 Session 中的第二条消息验证每条改动过的路由。参见[配置参考](../../../../packages/llm/llm-pi-ai/README.zh.md)。
