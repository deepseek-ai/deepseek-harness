# Agent Note: DeepSeek Search API 作为默认搜索提供方，以及通过 `web_search` 搜索图片

Status: implemented

[English](2026-12-26-search-api-default-and-web-search-image-search.md) | 中文

## 问题

DeepSeek Search API 新增了图片搜索：`text_to_image` 按文本查询查找图片，`image_to_image` 查找与查询图片匹配的图片，可以裁剪到一个区域，也可以用文本收窄。DSH 在同一个 `web_search` 工具背后有两个 DeepSeek 搜索提供方，而默认运行的那个无法提供图片搜索。没有配置提供方时，[提供方选择](../../archived/architecture/2026-10-29-web-provider-selection.md)为使用 DeepSeek 模型的会话运行 Messages 搜索，因为该搜索不按次收费。2026-12-26 在 `api.deepseek.com` 上用账号登录凭据实测，该提供方声明的 `web_search_20250305` 服务端工具只执行文本搜索：在 `deepseek-v4-flash` 与 `deepseek-flash` 上，用文本输入以及在用户消息中带图片的 6 次请求，6 次都没有返回图片结果。

因此，面向模型的图片搜索需要一个具备该能力的提供方、一种服务与所有提供方共用的请求类型，以及一种让模型指代查询图片的方式，因为模型无法复现图片的字节。

## 决策

### 未配置的搜索运行 Search API

没有配置搜索提供方时，只要 `deepseek-search-api` 已注册且可用，`dsh-web` 就在所有模型路由上以及模型请求之外运行它；之后才是「恰好一个可用」规则。路由不参与选择，因此 `WebSearchRequest` 没有 `llmProvider`，而 `searchReady(llmProvider)` 把路由传给选中提供方的 `ready()`。Messages 搜索（`deepseek-official`）只在 `searchProvider` 或 `DSH_WEB_SEARCH_PROVIDER` 选中它时运行，这样网关提供 Messages 搜索却不提供 `/v1/tools/search` 的部署仍可使用它。

这取代了已归档的提供方选择 Note 中记录的默认搜索提供方。该 Note 中独立的搜索与抓取下拉框、凭据解析和不回退规则仍然与代码一致。搜索为自动选择时，设置页显示 Search API 的结果数与计费方式，因为下拉框下方的说明提到了该计费方式。

### 图片搜索是搜索提供方的可选操作

`ctx.web.searchImages(request)` 在 `search()` 会选中的提供方上运行。提供方通过实现可选的 `WebSearchProvider.searchImages` 来提供它；选中的提供方没有它时，服务以 `WEB_IMAGE_SEARCH_UNSUPPORTED` 失败，不会改用其他提供方。`WebImageSearchRequest` 要求给出 `query`、`image`，或两者。查询图片是 `{ kind: 'url' }` 或 `{ kind: 'bytes' }`，可带一个以左上角为原点、按比例表示的区域。结果复用 `WebSearchSource`，每个来源都带有 `image`：图片的加载地址，以及可选的缩略图、原站地址与替代文本。

Search API 提供方把请求映射为 `text_to_image` 或 `image_to_image`，并使用文本搜索的端点、凭据、计费方式和请求速率窗口。Search 服务无法下载的查询图片地址以 `WEB_SEARCH_IMAGE_UNREACHABLE` 失败，工具随后要求模型改传会话图片。Search API 没有给这种失败单独的错误码，因此请求在解析 HTTP 响应的位置，依据 HTTP 400 状态码加 JSON 响应体中的错误文本来识别它。Messages 提供方实现 `searchImages` 只是为了拒绝调用，这样它的消息可以点名设置页和应当选择的提供方。

### `web_search` 接受 `type` 与 `image`

一个工具返回两种结果。`type` 是默认的 `web`，或 `image`。`image` 包含 `source` 与可选的 `region`，意味着返回图片，使 `queries` 变为可选，并且最多允许一条查询，因此以图搜图是只携带一次图片的一个请求。`source` 是 http(s) URL，或会话中的一张图片：Session 当前消息中包含的图片，例如用户附加的图片或 `read_image` 返回的图片。模型用请求中随图片显示的 sha256 标识或只读路径指代它，只接收文字的模型用请求中代替图片显示的 8 位标识指代它；工具把这个名字与会话中的图片比对，从 `ctx.attachments` 读取已存储的字节，拒绝超过 32 MiB 的图片，再把字节交给服务。工具不按路径读取任何文件。所有提供方使用同一份 schema。模型以文本形式收到每个来源的一个图片地址，搜索卡片显示缩略图。

`image` 的描述写明：按文字描述找图时不填它，改把 `type` 设为 `image`。2026-12-26 在 `api.deepseek.com` 上用 `deepseek-flash` 重放 Web 应用聊天预设实际发出的请求：描述里没有这句话时，12 次以文搜图调用中有 11 次模型往 `image.source` 里填了编造的地址或查询文本；有这句话时，十类提示词共 120 次调用中有 118 次选对了参数。一条查询的上限写在 `queries` 的描述里，措辞是 "A search by an existing image takes at most one query"。2026-12-27 在聊天预设带一张上传图片时实际发出的请求上实测：措辞为 "with image, at most one query" 时，24 次以文搜图调用中有 8 次模型多填了 `image`；采用的这句话下是 36 次中的 1 次。在采用的描述下，模型有 15 次调用用只读路径指代上传的图片，7 次用不带前缀的 sha256 摘要，因此工具同时接受带或不带 `sha256:` 的标识。`image.source` 失败时，错误同时给出两种做法：改传会话图片，或去掉 `image` 并设置 `type`。

## 考虑过的替代方案

**在 DeepSeek 路由上保留 Messages 搜索为默认，只把图片搜索交给 Search API。** 这样同一个**自动选择**条目要遵循两套计费规则，而默认的文本搜索仍停留在 DeepSeek 不再推荐用于搜索的提供方上。

**在 Messages 提供方上用 `deepseek_web_search` 服务端工具提供以图搜图。** 在 2026-12-26 的实测中（官方端点与网关），它只在用户消息带图片时执行图片搜索，返回的是原站地址而没有托管缩略图，也不接受区域或结果数。辅助消息用一种措辞时 7 次全部返回零条结果，用另一种措辞时 11 次全部返回 6 条。DeepSeek 联网工具指南要求 Agent 改用 Search API。

**单独的 `image_search` 工具。** 它会重复 `web_search` 的查询扇出、就绪检查和结果卡片，每个请求也要声明两个搜索工具。

**把文件路径作为 `image.source`。** 工具会读取模型指定的文件并发送给搜索服务。聊天预设只允许 `web_search` 与 `web_fetch`，并承诺不读取工作区文件；LiveShare 把 `web_search` 作为没有文件影响的工具交给观看者的轮次；工具声明的是 `host: 'independent'`。因此路径会在 Host 所在机器上、在所有文件访问检查之外被读取，搜索返回的文本还可以引导模型发送本机图片。工作区文件经由 `read_image` 进入搜索，该工具适用这次调用的文件访问规则和执行主机。

**查询图片旁允许多条查询。** 每条查询是一个单独的请求，都要重新编码并上传图片：3 MiB 的图片配 10 条查询，在第一个请求发出前就占用 40 MiB 的 Base64，而且每个请求都计费。

**`base64` 工具参数。** 模型并不持有它所看到图片的字节。它只能从 shell 命令的输出中抄写，一张 37,010 字节的缩略图就是 49,348 个字符，而且这个参数会留在会话日志和之后的每个请求里。

**选中的提供方没有图片搜索时隐藏 `type` 与 `image`。** 声明的 schema 会随设置修改而变化，使已缓存的请求前缀无法复用；绕过 schema 的调用方仍会到达提供方。因此改由选中的提供方拒绝调用并给出指引。

**图片搜索回退到其他提供方。** 现有的不回退规则同样适用：回退会把查询或用户的图片发往用户没有选择的端点，并改变费用。

**向模型暴露 `count`、`need_content` 与 `localization`。** 结果上限仍是部署设置，页面正文由 `web_fetch` 返回，而 `localization` 是模型无从得知的 IP 地址。

**把缩略图作为图片内容发给模型，或存为附件。** 每次搜索要下载至多 `searchMaxResults` 张图片，并把它们的 token 加入会话，或把字节加入附件存储。两者都等到有消费方需要模型查看结果时再做；在此之前，卡片加载提供方的托管地址，这些地址 7 天后失效。

## 后果

- 默认配置下的每次搜索按成功的 Search API 请求计费，而不是按辅助模型请求的 token 计费，也不再追加 `web/deepseek-search-llm-request` 事件。[升级指南](../../../../docs/upgrade-guide/v0.4.1-alpha.1/web-search-default-search-api/guide.zh.md)列出了继续使用 Messages 搜索，或网关不提供 `/v1/tools/search` 时的步骤。
- 图片搜索在默认组合下可用；用户选择 DeepSeek 服务端搜索时，它会失败并给出指引。
- 用作查询图片的会话图片会离开本机：它已存储的字节发送给选中的搜索提供方。工具不发送其他本机数据。
- 用工作区文件搜索需要两次调用：先 `read_image`，再用返回的图片调用 `web_search`。
- 超过 7 天的 Session 中，搜索卡片在缩略图失效的位置显示文字占位。
- DeepSeek Search 指南把 DSH 的**自动选择**列为不收搜索费的搜索；该页面在本仓库之外，需要做相应修改。
