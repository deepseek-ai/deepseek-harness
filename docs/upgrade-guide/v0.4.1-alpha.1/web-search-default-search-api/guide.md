---
kind: upgrade-guide
description: "With no search provider configured, web search runs the DeepSeek Search API on every model route, where conversations on a DeepSeek model ran legacy Messages search, and `WebSearchRequest` has no `llmProvider`."
---

# Unconfigured web search runs the DeepSeek Search API on every model route

English | [中文](guide.zh.md)

## Change

Previously, with no `web.searchProvider` configured, `dsh-web` ran the `deepseek-official` search provider (legacy Messages search) for a model request on the `deepseek-official` or `deepseek-account` model route, and `deepseek-search-api` on every other route. Now it runs `deepseek-search-api` on every route and outside a model request, whenever that provider is registered and usable. Shipped profiles configure no search provider, so every conversation on a DeepSeek model without a saved selection is affected.

A search in such a conversation is one DeepSeek Search API request. It is billed per successful search (5 CNY per 1,000 in the [Search guide](https://api-docs.deepseek.com/guides/search) on 2026-12-26) instead of as an auxiliary Messages model request billed by tokens, sends the credential that `web-deepseek-api.searchBilling` selects, and appends no `web/deepseek-search-llm-request` event to the Session log. Its endpoint is `/v1/tools/search` under the origin of the DeepSeek model provider's base URL, so a gateway deployment must serve that path.

On the Web search and fetch settings page, **Automatic** in the **Web search provider** menu shows the DeepSeek Search API result count and **Billing**. `web_search` image searches run only on the DeepSeek Search API; DeepSeek server-side search fails them with `WEB_IMAGE_SEARCH_UNSUPPORTED`. A saved `web.searchProvider`, a composition that sets it, and `DSH_WEB_SEARCH_PROVIDER` see no change.

`WebSearchRequest` of `@deepseek-ai/dsh-web` has no `llmProvider` field.

## Migration

1. To accept the default, change nothing. Confirm: the **Web search provider** menu shows **Automatic** with a **Billing** menu below it, and a search in a conversation on a DeepSeek model appends no `web/deepseek-search-llm-request` event.
2. To keep Messages search, select **DeepSeek server-side search** in that menu and save, set `searchProvider: deepseek-official` beside `fetchProvider: http` in the `config` of the `@deepseek-ai/dsh-web` row, or export `DSH_WEB_SEARCH_PROVIDER=deepseek-official`. Confirm: a search appends a `web/deepseek-search-llm-request` event.
3. Where the DeepSeek model provider's base URL names a gateway without `/v1/tools/search`, apply step 2, or set `web-deepseek-api.searchBaseURL` and `searchApiKeyEnv` to an endpoint that serves the Search API. Confirm: `web_search` returns sources.
4. In code that calls `ctx.web.search()`, delete `llmProvider` from the request object.
