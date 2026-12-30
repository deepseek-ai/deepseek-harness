# Agent Note: DeepSeek Search API as the default search provider, and image search through `web_search`

Status: implemented

English | [中文](2026-12-26-search-api-default-and-web-search-image-search.zh.md)

## Problem

The DeepSeek Search API gained image search: `text_to_image` finds images for a text query, and `image_to_image` finds images that match a query image, optionally cropped to a region and narrowed by text. DSH had two DeepSeek search providers behind one `web_search` tool, and the one it ran by default could not serve it. With no configured provider, [provider selection](../../archived/architecture/2026-10-29-web-provider-selection.md) ran Messages search for a conversation on a DeepSeek model, because that search has no per-search charge. Measured on 2026-12-26 against `api.deepseek.com` with an account sign-in, the `web_search_20250305` server tool that provider declares ran only text searches: 6 of 6 requests on `deepseek-v4-flash` and `deepseek-flash`, with text input and with an image in the user message, returned no image result.

A model-facing image search therefore needed a provider that has it, one request type that the service and every provider share, and a way for the model to name a query image whose bytes it cannot reproduce.

## Decision

### An unconfigured search runs the Search API

With no configured search provider, `dsh-web` runs `deepseek-search-api` on every model route and outside a model request, whenever that provider is registered and usable; the exactly-one-usable rule follows. The route does not enter selection, so `WebSearchRequest` has no `llmProvider`, while `searchReady(llmProvider)` passes the route to the selected provider's `ready()`. Messages search (`deepseek-official`) runs only when `searchProvider` or `DSH_WEB_SEARCH_PROVIDER` selects it, which keeps it for a deployment whose gateway serves Messages search and no `/v1/tools/search`.

This supersedes the default search provider recorded in the archived provider-selection note. That note's separate Search and Fetch menus, credential resolution, and no-fallback rule still describe the code. Under automatic Search selection the settings page shows the Search API's result count and billing, because the line under the menu names that billing.

### Image search is an optional operation of a search provider

`ctx.web.searchImages(request)` runs on the provider `search()` would select. A provider serves it by implementing the optional `WebSearchProvider.searchImages`; for a selected provider without it the service fails with `WEB_IMAGE_SEARCH_UNSUPPORTED` and tries no other provider. `WebImageSearchRequest` requires a `query`, an `image`, or both. The query image is `{ kind: 'url' }` or `{ kind: 'bytes' }`, with an optional region in fractions measured from the top-left corner. The result reuses `WebSearchSource`, and every source carries `image`: the address the image loads from, and an optional thumbnail, origin address, and alt text.

The Search API provider maps the request to `text_to_image` or `image_to_image` and uses the endpoint, credential, billing, and request-rate window of text search. A query image address that the Search service cannot download fails as `WEB_SEARCH_IMAGE_UNREACHABLE`, and the tool tells the model to pass a conversation image instead. The Search API gives that failure no error code, so the request names it where the HTTP response is parsed, from the HTTP 400 status together with the error text of the JSON body. The Messages provider implements `searchImages` only to reject, so that its message names the settings page and the provider to select.

### `web_search` takes `type` and `image`

One tool returns both result kinds. `type` is `web`, the default, or `image`. `image` holds `source` and an optional `region`, implies image results, makes `queries` optional, and allows at most one query, so a search by image is one request that carries the image once. `source` is an http(s) URL or an image in the conversation: one that the Session's current messages hold, such as a user attachment or an image `read_image` returned. The model names it by the sha256 id or the read-only path its request shows with the image, and a model that accepts text only names it by the eight digits its request shows in place of the image; the tool matches that name against the conversation's images, reads the stored bytes from `ctx.attachments`, refuses an image over 32 MiB, and passes the bytes to the service. It reads no file by path. Every provider gets the same schema. The model receives one image address per source as text, and the search card shows the thumbnails.

The description of `image` says to omit it for a search from a text description and to set `type` to `image`. On the request the Web app's Chat preset sends, measured 2026-12-26 with `deepseek-flash` on `api.deepseek.com`, a description without that sentence made the model fill `image.source` with an invented address or the query text in 11 of 12 text-to-image calls; with it, 118 of 120 calls across ten kinds of prompt chose the right arguments. The one-query limit is stated in the description of `queries` as "A search by an existing image takes at most one query". Measured 2026-12-27 on the request the Chat preset sends with an uploaded image, the wording "with image, at most one query" made the model add `image` to 8 of 24 text-to-image calls, and the adopted sentence to 1 of 36. With the adopted descriptions the model named the uploaded image by its read-only path in 15 calls and by the sha256 digest without its prefix in 7, so the tool accepts the id with or without `sha256:`. A failed `image.source` names both remedies: pass a conversation image, or omit `image` and set `type`.

## Alternatives considered

**Keep Messages search as the default on DeepSeek routes and send only image searches to the Search API.** One **Automatic** entry would then follow two billing rules, and the default text search would stay on a provider that DeepSeek no longer recommends for search.

**Serve search by image on the Messages provider with the `deepseek_web_search` server tool.** Across the 2026-12-26 probes, on the direct endpoint and through a gateway, it ran an image search only for an image in the user message, returned origin addresses without hosted thumbnails, and took no region or result count. It returned no results in 7 of 7 runs with one wording of the auxiliary message and six results in 11 of 11 runs with another. The DeepSeek web tools guide directs agents to the Search API.

**A separate `image_search` tool.** It would repeat the query fan-out, the readiness check, and the result card of `web_search`, and every request would declare two search tools.

**A file path as `image.source`.** The tool would read a file the model names and send it to the search service. The Chat preset allows only `web_search` and `web_fetch` and promises not to read workspace files, LiveShare passes `web_search` to a viewer's turn as a tool without file effect, and the tool declares `host: 'independent'`, so a path would be read on the Host machine outside every file-access check, and text returned by a search could direct the model to send a local image. A workspace file reaches a search through `read_image`, which applies the file access and the execution host of the call.

**Several queries beside a query image.** Each query was a separate request that encoded and uploaded the image again: ten queries with a 3 MiB image held 40 MiB of Base64 before the first request left, and each request is charged.

**A `base64` tool parameter.** A model does not hold the bytes of an image it sees. It could only copy them from a shell command, 49,348 characters for a 37,010-byte thumbnail, and the argument would stay in the Session log and in every later request.

**Hide `type` and `image` while the selected provider has no image search.** The declared schema would change with a settings edit and end reuse of the cached request prefix, and a caller that skips the schema would still reach the provider. The selected provider rejects the call with guidance instead.

**Fall back to another provider for an image search.** The existing no-fallback rule applies: a fallback sends the query, or the user's image, to an endpoint the user did not select, and changes the charge.

**Expose `count`, `need_content`, and `localization` to the model.** The result bound stays a deployment setting, `web_fetch` returns page content, and `localization` is an IP address the model does not know.

**Send thumbnails to the model as image content, or store them as attachments.** Each search would download up to `searchMaxResults` images and add their tokens to the conversation or their bytes to the attachment store. Both wait for a consumer that needs the model to inspect results; until then the card loads the provider's hosted addresses, which expire after 7 days.

## Consequences

- Every search under the default is billed per successful Search API request instead of by the tokens of an auxiliary model request, and appends no `web/deepseek-search-llm-request` event. The [upgrade guide](../../../../docs/upgrade-guide/v0.4.1-alpha.1/web-search-default-search-api/guide.md) lists the steps for a user who keeps Messages search or runs a gateway without `/v1/tools/search`.
- Image search works under the default composition and fails with guidance when the user selects DeepSeek server-side search.
- A conversation image used as the query image leaves the machine: its stored bytes go to the selected search provider. The tool sends no other local data.
- A search by a workspace file takes two calls, `read_image` and then `web_search` with the returned image.
- The search card of a Session older than 7 days shows a text placeholder in place of an expired thumbnail.
- The DeepSeek Search guide lists DSH's **Automatic** provider among the searches without a search fee; that page, outside this repository, needs the matching edit.
