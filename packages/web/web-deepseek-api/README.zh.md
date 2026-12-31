---
description: "DeepSeek Search 与 Fetch API 提供者、共享的鉴权与传输层、端点配置及标准化结果。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-deepseek-api

[English](README.md) | 中文

## 概述

通过 DeepSeek Search 与 Fetch API 搜索和抓取网页：每次操作只发起一次直接请求，无需辅助模型请求。插件注册 `deepseek-search-api` 和 `deepseek-fetch-api`；每个能力的计费方式决定它的 DeepSeek 凭据：默认在 DeepSeek 模型提供方上沿用会话的账号或 API 密钥，否则先用 API 密钥，再用已登录的账号；也可以固定为其中一种。也可以在 YAML 中为任一能力单独配置基础地址与密钥。Search 返回标题、URL、snippet、summary 与发布时间，图片搜索另有图片地址；Fetch 返回页面 Markdown。面向模型的工具由 `dsh-tool-web` 提供；[旧版 Messages 搜索](../web-search-deepseek/README.zh.md)仍是独立提供方。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将插件与 `dsh-web` 以及为它释放凭据的 [`dsh-deepseek-auth`](../../account/deepseek-auth/README.zh.md) 一起挂载，并选择它的提供方。内置配置挂载此插件，不配置搜索提供方，并为抓取选择本地 HTTP 抓取；未配置时，所有模型路由上的搜索都使用它的 Search API（`deepseek-search-api`）（[提供方选择](../web/README.zh.md#provider-selection)）。在**插件 > 内置插件配置 > 网页搜索与获取**中，在**搜索**下拉框选择 **DeepSeek Search API** 会选中 `deepseek-search-api`，在**获取**下拉框选择 **DeepSeek Fetch API** 会选中 `deepseek-fetch-api`；两个下拉框分别保存，选择其他条目即改用其他提供方。下拉框选中这两个提供方之一，或**搜索**下拉框选中**自动选择**时，其下方的**计费方式**下拉框写入 `searchBilling` 或 `fetchBilling`：**自动**、**已登录的 DeepSeek 账号**或 **DeepSeek API Key**。保存的选择从下一次操作开始生效。

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: deepseek-search-api
    fetchProvider: deepseek-fetch-api
- name: '@deepseek-ai/dsh-deepseek-auth'
- name: '@deepseek-ai/dsh-web-deepseek-api'
  config:
    searchBaseURL: https://search.example.test/api/v1/tools
    searchApiKeyEnv: DEEPSEEK_SEARCH_API_KEY
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `count` | `10` | Search API 每次搜索的结果数，为 1 至 50 的整数；请求中更小的 `maxResults` 优先 |
| `searchRequestsPerSecond` | `5` | 本插件实例在任意一秒窗口内最多发送的 Search 请求数，与服务的账号级 5 QPS 限制一致；后续搜索排队等待，等待时间计入调用方的超时 |
| `sendOriginalQuestion` | `true` | 将触发搜索的用户提示截取至 128 个字符，作为 Search API 的 `ori_question` 发送 |
| `searchBilling` | `auto` | 没有单独配置时 Search 发送的凭据：`auto`、`account` 或 `api-key`（[鉴权](#authentication)） |
| `fetchBilling` | `auto` | 没有单独配置时 Fetch 发送的凭据，取值相同 |
| `searchBaseURL` | 省略 | Search API 基础地址，包含路径前缀；追加 `/search`。只设置此项时，`searchApiKeyEnv` 默认为 `DEEPSEEK_API_KEY`（[鉴权](#authentication)） |
| `searchApiKeyEnv` | 省略 | Search 凭据引用。只设置此项时，`searchBaseURL` 默认为 `https://api.deepseek.com/v1/tools` |
| `fetchBaseURL` | 省略 | Fetch API 基础地址，包含路径前缀；追加 `/fetch`，默认值规则相同 |
| `fetchApiKeyEnv` | 省略 | Fetch 凭据引用，默认值规则相同 |

两个字段都未设置的能力按其计费方式，请求所选 DeepSeek 模型路由解析后的 Messages 基础地址的 origin 下的 `/v1/tools/search` 与 `/v1/tools/fetch`，因此官方 `https://api.deepseek.com/anthropic` 或 `DEEPSEEK_BASE_URL` 覆盖值分别得到 `https://api.deepseek.com/v1/tools`，或覆盖值的 origin 加 `/v1/tools`。`dsh` 启动器从启动环境或 `$DSH_HOME/.env` 接受 `DEEPSEEK_BASE_URL`，绝不从项目 `.env` 接受（[app-boot](../../boot/app-boot/README.zh.md)）。单独配置的基础地址填写完整的 API 基础地址，包含路径前缀，但不包含操作名；使用其他前缀（例如 `/api/v1/tools`）的部署需要填写其完整基础地址。空字段视为未设置。这些单独配置的字段只能在 YAML 中设置，优先于计费方式；设置页只为这两个提供方显示计费方式下拉框。早期设置中保存的 `baseURL`、`apiKeyEnv` 与 `apiKey` 字段可以正常加载，但不再生效。

真实 API 测试要求同时设置 `DEEPSEEK_API_KEY` 和 `DEEPSEEK_SEARCH_API_TEST_BASE_URL`，后者包含 API 路径前缀。

<a id="authentication"></a>
### 鉴权

Search 与 Fetch 每次操作各自从同一份设置快照解析端点和凭据，因此保存的设置、模型提供方变更、登录或存入的密钥从下一次操作开始生效。会话的路由是发起会话最近一次请求上下文的 `provider`；`ready()` 使用调用方指明的路由，`dsh-tool-web` 从该 Agent 当前的模型选择中取得这一路由。

- **单独配置。** 设置了非空 `*BaseURL` 或 `*ApiKeyEnv` 的能力在任何路由上都只以 `Authorization: Bearer` 把其 `*ApiKeyEnv`（未设置时为 `DEEPSEEK_API_KEY`）下的密钥发往其 `*BaseURL`（未设置时为 `https://api.deepseek.com/v1/tools`），从不发送账号令牌。没有该密钥时，操作失败，诊断信息点名该引用和 `*ApiKeyEnv` 字段。
- **账号凭据。** 操作通过 `x-dsh-auth-token` 发送 `ctx.deepseekAccount` 为请求端点释放的凭据；2026-10-16 公网 Search 与 Fetch 路由已接受该凭据。挂载了 `deepseek-account` 模型路由时，端点位于该路由基础地址的 origin 下；没有该路由时，位于 `DEEPSEEK_BASE_URL` 所指 origin 下，默认 `https://api.deepseek.com`。没有登录或没有账号服务都算没有凭据。凭据读取失败时操作失败，不再尝试其他凭据。已挂载路由的设置无法解析，或 `DEEPSEEK_BASE_URL` 不是不含凭据的 HTTP(S) URL 时，操作在轮到该来源时于读取凭据前失败。
- **API 密钥。** 挂载了 `deepseek-official` 模型路由时，操作以 `Authorization: Bearer` 把该路由的密钥（按路由的 `apiKeyEnv` 读取，默认 `DEEPSEEK_API_KEY`）发往该路由基础地址的 origin。没有该路由时，把 `DEEPSEEK_API_KEY` 发往 `https://api.deepseek.com/v1/tools`。已挂载路由的设置无法解析时，每个需要该密钥的操作都在读取密钥前失败，绝不改用官方端点或 `DEEPSEEK_API_KEY`。
- **`auto` 计费**跟随会话。在已挂载的 `deepseek-account` 路由上先发送账号凭据，没有凭据时发送 API 密钥。在已挂载的 `deepseek-official` 路由上只发送 API 密钥。在其他路由上、在这两个路由 id 之一而其插件未挂载时，或在会话之外，先发送 API 密钥，没有密钥时发送账号凭据；没有密钥且已挂载的账号路由设置无法解析时，操作失败。
- **`account` 计费**在任何路由上只发送账号凭据，**`api-key` 计费**只发送 API 密钥；两者都不回退到另一种凭据。

没有凭据时，操作失败，诊断信息按计费方式点名缺少的登录或模型页面与密钥引用，以及网页搜索与获取设置页上的 `*Billing` 字段。

`ctx.deepseekAuth` 读取每一把密钥——API 密钥路由的密钥、没有该路由时的 `DEEPSEEK_API_KEY` 和单独配置的 `*ApiKeyEnv`——都通过 [`dsh-credentials`](../../credentials/credentials/README.zh.md) 的凭据引用函数：`ctx.credentials` 具有权威性，仅在该服务缺席时读取启动环境。每把密钥均接受与模型请求相同的首尾空白规范化和格式校验；格式错误在发送请求前失败。

每个提供者的 `ready()` 按其计费方式的解析顺序回答其在该路由上的下一次操作是否有凭据：账号服务为该端点释放的账号凭据，或 `ctx.credentials.describe` 报告已配置的密钥（没有该服务时，启动环境必须包含它）。凭据或凭据存储读取失败，或所需路由的设置无法解析时，回答 false。这两个提供者被选中时，[`dsh-tool-web`](../tool-web/README.zh.md#search-readiness) 会从它们回答 false 的每个请求中撤下 `web_search` 与 `web_fetch` 及其提示词指引。只检查是否存在：错误的密钥仍算就绪，并使每次调用失败。

### 结果与失败

Search API 接收 `query`、`count`（配置的结果数，或请求中更小的 `maxResults`）、`need_content: false`，以及在 `sendOriginalQuestion` 未关闭时的 `ori_question`：发起会话中最近一条用户提示的文本，空白折叠后截取至 128 个字符。在会话之外或没有此类提示的搜索不发送该字段。提供者将 `results[].snippet` 映射为展示用摘录，将 `results[].summary` 映射为面向模型的摘录，并将可为 null 的 `date` 映射为可选的 `publishedAt`；`dsh-tool-web` 限制每条摘要的长度。空结果数组表示成功。

`searchImages()` 在请求不带图片时发送 `type: "text_to_image"` 与 `query`，带图片时发送 `type: "image_to_image"`：地址用 `image.url`，字节由本提供者编码后放入 `image.base64`，可选的 `image.region` 写作 `x_min`、`y_min`、`x_max` 与 `y_max`，另有可选的 `query`。两者都像文本搜索一样发送 `count`、`need_content: false` 与 `ori_question`，使用文本搜索的端点、凭据与计费方式，并共用它的请求速率窗口。每条结果按文本结果映射，并增加 `image`：`url` 是托管的 `image.url`，服务未返回托管副本时为 `image.originurl`；`thumbnailUrl` 是 `image.thumbnail_url`；`originUrl` 是与 `url` 不同时的 `image.originurl`；`alt` 是 `image.image_alt`。两个图片地址都没有的结果会被丢弃。托管地址是临时的：按 [Search 指南](https://api-docs.deepseek.com/guides/search)，它们 7 天内有效，之后返回 HTTP 410。服务无法下载查询图片地址时返回 HTTP 400，搜索以 `WEB_SEARCH_IMAGE_UNREACHABLE` 失败并带上服务的消息，不附端点指引。API 没有给这种失败单独的错误码，因此请求依据 HTTP 400 状态码加 JSON 响应体中的错误文本来识别它；其他状态码即使带有相同文本仍是 `WEB_PROVIDER_ERROR`，被网关替换了文本的响应也是如此。

Fetch 发送 `url`，以文本正文返回原始 Markdown，并报告 HTTP 状态 200，因为目标没有可用内容时 API 会返回错误状态。返回 URL 为请求 URL：API 不报告重定向后的最终 URL。

单独配置的基础地址无法解析或内嵌凭据时，该能力的提供者不可用；`count` 不在 1 至 50 之间时，Search 不可用。凭据缺失以 `WEB_PROVIDER_CREDENTIAL_MISSING` 失败；所需模型路由的设置无法解析时以 `WEB_PROVIDER_MISCONFIGURED` 失败，并点名解析器的失败原因、模型页面以及该能力的 `*BaseURL` 与 `*ApiKeyEnv`；取消使用 `WEB_ABORTED`；传输、HTTP 和响应格式错误使用 `WEB_PROVIDER_ERROR`。请求携带的凭据被撤回时（例如账号退登通过授权的 `revoked` 信号撤回），请求随即结束：以 `WEB_PROVIDER_ERROR` 失败并提供重新登录的指引，其他种类的凭据则指引用户在模型页面检查该凭据；调用方同时取消时仍为 `WEB_ABORTED`。重定向在联系目标前即被拒绝。Fetch API 的非成功状态表示抓取失败，不代表目标页面的状态。账号鉴权的 HTTP 401 响应只作废该请求实际发送的 token，并提供重新登录指引；更新的登录不受影响，凭据删除失败不会替换原 HTTP 错误。API 密钥失败与 HTTP 403 从不作废账号 token；其他请求失败指出端点及其来源：路由端点指导用户在模型页面检查该提供方的基础地址，或设置该能力的 `*BaseURL` 与 `*ApiKeyEnv`；单独配置指导用户修改或删除这两个字段。不会自动重试或回退至其他提供者。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

[插件](src/index.ts)在每次操作时读取一次设置，注册两个提供者，并带着一个能力的设置快照和会话的路由向 [`ctx.deepseekAuth`](../../account/deepseek-auth/README.zh.md) 索取该操作的有序凭据，每个凭据都绑定其发往的端点。缺少凭据和设置无法解析这两类失败的措辞由插件负责。[Search 提供者](src/search.ts)在返回服务结果前校验响应 JSON；[Fetch 提供者](src/fetch.ts)校验 Markdown 正文。[传输层](src/transport.ts)按顺序读取这些凭据，用第一个存在的凭据的请求头发送一次请求，并负责取消、重定向拒绝和失败指引；记录钩子在发送前运行，抛出异常即阻止发送。Search 与 Fetch API 调用不产生辅助请求事件。[Messages 搜索提供方](../web-search-deepseek/README.zh.md)负责声明和记录自身的 `web/deepseek-search-llm-request` 会话事件。工具调用和结果仍按常规记录到会话。

服务类型见 [Web 子系统](../../../docs/subsystems/web.zh.md)，受限的模型输出见 [tool-web](../tool-web/README.zh.md)。

</details>

-----

<a id="model-experience"></a>
## 模型体验

### 会话工具结果

#### 模型看到什么

`web_search` 和 `web_fetch` 工具在外部内容提示下呈现搜索来源或 Markdown。Fetch 结果包含请求 URL 和 HTTP 200。错误保留可操作的凭据或端点指引；被账号退登结束的请求报告 `The DeepSeek account signed out before this web request finished. Guide the user to sign in to DeepSeek again; the endpoint does not need changing.`Search 将查询连同触发问题直接发送给 Search API。图片搜索为每个来源增加图片地址与替代文本，并把查询图片的地址或字节发送给 Search API。

#### Token 影响

不消耗辅助模型 token。会话结果 token 随返回的 summary、snippet 或 Markdown 增长，并受消费方限制。API 抓取计费独立于模型 token。

#### KV Cache 影响

工具结果追加在已有会话前缀之后。提供者注册不增加模型上下文。

### 会话工具列表（间接）

#### 模型看到什么

这两个提供者被选中时，其中一个未就绪的会话请求既不包含对应工具（`web_search` 或 `web_fetch`）的 schema，也不包含该工具的提示词指引；该效果由 [`dsh-tool-web`](../tool-web/README.zh.md#search-readiness) 负责。

#### Token 影响

撤下时，请求中不再包含该工具的 schema 及其提示词指引。

#### KV Cache 影响

重新提供或移除 Web 工具会按 [`dsh-tool-web`](../tool-web/README.zh.md#search-readiness) 所述改变声明的工具。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- 共享搜索请求不暴露 `localization`；提供者不请求搜索全文，也不消费 `site_name`、`site_icon`、`rerank_score` 或 `authority`。2026-10-16 实测返回的 `summary` 长度为 1,000–2,300 个字符，超过消费方的默认上限。
- 图片搜索返回的是地址，不是图片字节。托管的 `image.url` 与 `image.thumbnail_url` 在搜索 7 天后失效，`image.originurl` 可能无法访问。查询图片地址由 Search API 自行下载；传入图片字节可以避免这次下载。
- 2026-12-26 在 `api.deepseek.com` 上用账号登录凭据实测：`text_to_image`，以及按地址、按 Base64、带区域加查询的 `image_to_image` 都返回 HTTP 200；区域以左上角为原点；服务无法下载的图片地址在约 10 秒后返回 HTTP 400 `unable to fetch image from 'image.url'`。
- 2026-10-16 的探测中，不同的 `ori_question` 未改变结果顺序、评分或摘要；由于指南将其列为意图信号，提供者仍会发送。
- 查询和 URL 约束由远端服务执行。2026-10-16 抓取无法解析的目标域名时返回 HTTP 500，而非文档所述的 404，其失败信息与端点失败附带相同的端点指引。Fetch 既不暴露目标状态，也不暴露最终重定向 URL，因此结果报告 HTTP 200 和请求 URL；提供者丢弃 API 返回的页面标题。
- `available()` 无法查询异步凭据存储；`ready()` 可以，因此凭据存储缺少密钥时，模型步骤会撤下这两个工具。直接调用 `ctx.web.search()` 或 `ctx.web.fetch()` 仍可能因凭据缺失失败。
- Search 限速只约束单个插件实例内的发送时间。同一账号下的其他进程和客户端共享账号级 5 QPS 限制，彼此不协调，网络抖动也可能使请求集中到达；HTTP 429 会使该次搜索失败，随后 `dsh-tool-web` 会使整个多查询调用失败。Fetch 不限速，因此并行的 `web_fetch` 调用可能超过 Fetch 限制。
- 路由端点、凭据与 `auto` 顺序只认 `llm-deepseek-api-key` 和 `llm-deepseek-account` 插件登记到 `ctx.deepseekAuth` 的内容。以 `deepseek-official` 或 `deepseek-account` 注册的其他适配器（例如测试回放适配器）不算 DeepSeek 路由：在 `auto` 计费下，其会话把 `DEEPSEEK_API_KEY` 发往官方基础地址，没有密钥时发送账号凭据；`account` 计费则像没有账号路由时一样询问账号服务。

<a id="dev-note"></a>
### 开发备注

无。
