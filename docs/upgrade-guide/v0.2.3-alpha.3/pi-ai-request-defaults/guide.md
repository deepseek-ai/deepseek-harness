---
kind: upgrade-guide
description: "pi-ai 1.8.0 changes the default system role, the empty tool list, Anthropic message threads, and HTTP 413 classification of provider requests."
---

# pi-ai 1.8.0 request default changes

English | [中文](guide.zh.md)

## Change

The pi-ai upgrade from 1.3.0 to 1.8.0 changes these defaults. Explicit profile overrides still win.

| Route or behavior | New behavior |
|---|---|
| `openai-completions` routes outside `api.openai.com` | A reasoning model's system prompt uses the `system` role instead of `developer` |
| `openai-completions` requests without tools after tool calls | Omit `tools` instead of sending `"tools": []`; proxies that require the field, such as older LiteLLM versions in front of Anthropic, reject the request |
| `anthropic-messages` routes on `api.anthropic.com` | A request with a Session id uses message threads under the `message-threads-2026-08-12` beta: when it extends the conversation the endpoint last answered, it sends only the newer messages |
| Anthropic tool definitions | Non-strict schemas keep root `additionalProperties`, `$schema`, `$defs`, and `definitions`. Later requests of a Session started before the upgrade omit the Anthropic thinking it recorded until then |
| DeepSeek system prompt updates | `deepseek-flash` supports updates in place. An existing later system message is replayed on `deepseek-v4-pro` as a user-role system reminder |
| Groq tools | Built-in models disable strict tool schemas by default, allowing calls to omit optional arguments |
| HTTP 413 responses | Fail with `CONTEXT_WINDOW_EXCEEDED` instead of `INVALID_REQUEST` |
| `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.4-pro`, `gpt-5.5` on `openai` and `opencode` | Declare the current tools in every request instead of loading additions in history |
| `openrouter/~anthropic/claude-*-latest` | Use `anthropic-messages` instead of `openai-completions` |
| `google-generative-ai` routes | Accept the `xhigh` reasoning level |

Four `compat` switches become configurable: `requiresToolsWithToolHistory`, `requiresNonNullAssistantContent`, `promptCacheKeyMode`, and `supportsMessageThreads`. `supportsStrictMode` also applies to `mistral-conversations`, `google-generative-ai`, and `google-vertex`. Stored history is retained. Credentials do not require migration. Catalog changes have a [separate guide](../pi-ai-model-catalog/guide.md).

## Migration

1. For a gateway that requires the `developer` role, set `compat.supportsDeveloperRole: true` on the route or model in `cordis.patch.yml`. Remove `supportsDeveloperRole: false` from `openai-completions` routes where it only restated the new default.
2. For a proxy that rejects a request without `tools` after tool calls, set `compat.requiresToolsWithToolHistory: true`.
3. To send whole requests to `api.anthropic.com`, set `compat.supportsMessageThreads: false` on the route. To use threads through a gateway that forwards the `thread` field, set it to `true`.
4. Verify each changed route with a short prompt, a tool call, and a second message in the same Session. See the [configuration reference](../../../../packages/llm/llm-pi-ai/README.md).
