---
description: "DeepSeek 官网会话导入：在通用设置中从已登录的 DeepSeek 账号导入，或上传 deepseek_data ZIP，把最近的会话存为所选工作区中的会话。"
kind: "package-reference"
---

# @deepseek-ai/dsh-deepseek-chat-import

[English](README.md) | 中文

## 概述

把 DeepSeek 官网（chat.deepseek.com）导出的会话带进 DSH 并继续对话。“设置 → 通用设置”的“数据管理”分组中有“导入 DeepSeek 会话”一行，它打开的对话框从已登录的 DeepSeek 账号取得会话，或上传 `deepseek_data-*.zip` 文件；Host 把最近的会话存为你所选工作区中的会话。导入的会话保留原始标题和时间，显示原有的提问及其附带文件、思考、联网搜索卡片、阅读链接和回答。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [深入探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

[Web 组合](../../bundle/web-app/README.zh.md)在每个 Web 和桌面端 profile 中挂载本插件。profile 在 `cordis.patch.yml` 中写入 `- {id: deepseek-chat-import, disabled: true}` 即可关闭它，设置行与两条导入路由随之移除，已导入的会话保留。其他组合自行挂载这一行：

```yaml
- id: deepseek-chat-import
  name: '@deepseek-ai/dsh-deepseek-chat-import'
```

Host 半包注入 `typert`、`connection`、`agents`、`sessionData`、`sessionPersistence` 和 `workspaceRegistry`，因此只有挂载了存储后端和 Agent factory 时才会运行导入，并在挂载了 `attachments` 与 `deepseekAccount` 时读取它们。浏览器半包注入 `remote`、`slots`、`locale` 和 `sessions`，挂载了 `accountUi`、`accountSignIn` 与 `remote:account` 时读取它们，注册一个 order 为 92 的 `settings.general.group.data.item` 行，位于[“数据管理”分组](../../client/ui-settings-general/README.zh.md#the-general-section)中 Session Log 上传行之后。只有 owner 能导入：两条导入路由只接受 owner Peer，`limits()` 拒绝其他所有 principal，该行也只对能调用 `deepseekChatImport/limits` 的 Peer 渲染。

### 导入会话导出

1. 在 DeepSeek 官网导出全部会话，下载 `deepseek_data-*.zip` 文件。
2. 打开“设置 → 通用设置”，在“数据管理”下点击“导入 DeepSeek 会话”一行的“导入”。
3. 对话框有下文所述的两种来源时，先选择“上传 ZIP 文件”。把 ZIP 文件拖到虚线区域，或点击该区域选择文件；区域随后纵向显示文件图标、文件名、大小和描边的“重新选择”按钮。再次拖入时，该区域保持原高度并显示同一套 ZIP 拖放提示；拖走恢复原文件，松手则替换文件。文件名不以 `.zip` 结尾、浏览器也未报告为 ZIP 压缩包的文件会被直接拒绝，不上传。在“导入到”中保留预选的当前会话所在工作区，或选择其他工作区，或选择“添加工作区…”添加一个目录。其下方的一行提示说明导入是一次性的：之后在 DeepSeek 官网的对话不会同步过来。
4. 点击“导入”。对话框随后显示该文件、一行状态文字和进度条，只保留“取消”一个操作。在服务页面上，进度条显示上传百分比；如果页面通过自己的传输通道携带压缩包，则没有字节进度，进度条直接从 Host 读取压缩包开始。两种情况下随后都显示写入会话时的“正在导入 n/K”。进度条按阶段中可度量的部分填充；没有可度量的部分时改为滑动，包括第一个会话写入之前的导入阶段。关闭对话框会取消请求。
5. 对话框报告导入了多少个会话、导入到哪个工作区。这一行下方用较小的字依次列出：多少个会话无法导入（错误色），多少个较早的会话超出上限。无论导入以何种方式结束，会话列表都会刷新，失败或取消之前已写入的会话随之出现。

### 从 DeepSeek 账号导入

Host 挂载了 DeepSeek 账号服务、页面也有账号界面时，对话框多出第二个来源“从账号导入”，打开后默认选中它，无论是否已登录账号。两者缺一时，对话框只有上传一种来源。

1. 按上文打开对话框，“从账号导入”已被选中。卡片显示已登录账号的头像、名称和掩码后的联系方式，对话框打开期间保存的账号发生变化时会重新读取；没有登录时显示“登录”，点击后打开 DeepSeek 登录对话框。
2. 选择工作区，点击“导入”。Host 请求 DeepSeek 导出该账号的会话，等待导出完成，下载导出文件，再按上传压缩包的方式导入。对话框依次显示各阶段：请求导出、等待 DeepSeek、下载百分比，然后是“正在导入 n/K”。
3. 在 DeepSeek 写导出期间关闭对话框，只停止本 Host 上的等待。再次点击“导入”会接着等待同一次导出，或在它完成后直接下载。
4. 距上一次导出不久时，DeepSeek 可能拒绝重新导出。这时导入使用上一次的导出，结果中多一行说明该导出的生成时间，之后的新会话不在其中。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxSessions` | `1000` | 一次导入最多写入的会话数，按导出索引中最近更新的顺序取会话。 |
| `maxUploadBytes` | `5368709120`（5 GiB） | 一次上传或账号下载可携带的最大导出压缩包。DeepSeek 导出 API 写出的压缩包不超过 5 GB，默认值可以接收它写出的每一份导出。 |
| `stagingDirectory` | 系统临时目录下的 `dsh-deepseek-chat-import` | 导入期间暂存压缩包的目录，需要容纳一份 `maxUploadBytes` 大小的压缩包。暂存文件没有文件名，导入结束或 Host 进程退出时其空间被释放。系统临时目录可能由内存支撑，所以随产品发布的 Web 与 Desktop 组合把它设为 `$DSH_HOME/cache/deepseek-chat-import`。补丁给这一行设置 `config` 时会替换整份配置，要保留该目录就需要重新写出这个字段。 |
| `maxEntryBytes` | `268435456`（256 MiB） | 压缩包中单个条目声明的最大解压后大小；更大的条目永远不会被解压。 |
| `maxTitleBytes` | `80` | 导入标题的最大 UTF-8 字节数；应与组合中 session-title 的 `maxTitleBytes` 保持一致。 |
| `exportPollIntervalMs` | `3000` | 账号导入：两次读取服务端导出任务之间的等待时间。 |
| `exportWaitTimeoutMs` | `1800000`（30 分钟） | 账号导入：等待服务端完成导出的最长时间；超过后服务端的导出仍会继续。 |
| `exportRequestTimeoutMs` | `30000` | 账号导入：请求导出或读取任务的每个请求的截止时间；取值 1 到 120,000。 |

### 导入结果

- 从账号或 ZIP 文件导入时，第一个已保存的会话成功加入所选工作区后，会发出一次 `deepseek-chat-import/first-session`。没有导入会话时不发通知。之后取消导入会保留已经导入的会话。[会话模式界面](../../client/ui-agent-preset/README.zh.md)根据这条通知提供聊天模式。
- 每个官网会话生成一个会话。导入的链以 `current_message_id` 指定的消息结尾；该字段缺失、为 `null` 或指向不存在的消息时，以 id 最大的消息结尾。其他分支丢弃。
- 会话由 `chat_session_index.json` 选出：按其中的 `updated_at`（相同则按 `inserted_at`，再按 id）取最新的 `maxSessions` 个，按压缩包顺序逐个导入。其中某个会话失败时，由索引中下一个更旧的会话补位。
- 标题沿用原标题，折叠空白并截断到 `maxTitleBytes`，固定为用户标题，导入后不触发标题生成。规范化后为空的标题不写入。事件时间沿用导出时间且单调不减；思考的 `elapsed_secs` 计入后续 step 的时间。
- 没有文本、已保存图片和文件的用户消息保留一个空文本块：这一行照常显示，但 DeepSeek 请求序列化会像对待其它空用户消息一样把它丢掉，该轮提问因此不在模型上下文里（首轮没有文本时，请求会直接从 assistant 消息开始）。
- 导出包含图片文件（png、jpg、jpeg、webp 或 gif）且附件服务保存成功时，用户消息中的图片成为图片附件。其余图片与所有非图片文件成为合成的文件卡片，显示文件类型图标、名称和导出中的大小；卡片不能打开、没有字节，也不指向任何已保存对象，因此模型按句柄里的路径去读什么也读不到。Host 日志记录每张图片未保存的原因。
- 联网搜索写成 `web_search` 调用，打开的网页写成 `web_fetch` 调用，显示为标准搜索与抓取卡片。导出记录为失败的搜索写成错误结果。仍在进行中的搜索、没有地址的打开网页和以图搜图都略去，官网的回复里也不显示它们。
- `READ_LINK` 记录按链接页面逐行写成 Markdown 链接 `[title](url)`；缺少标题时以 URL 作为链接文本，缺少 URL 时只写标题。`PARTIAL_FILE_READ`、`TOOL_FIND`、`TIP` 和 `CONTENT_RISK` 记录不导入，官网同样不把它们显示为回答正文。
- 回答被内容过滤撤回（`CONTENT_FILTER`）的提问与该回答一起略去：两者都不显示，模型也看不到。没有其他 turn 的会话不导入。
- 其他状态不是 `FINISHED` 的回答、模板回答以及没有可导入内容的回答不进入模型上下文；该 turn 以错误行结束，显示原因与固定的 `DEEPSEEK_EXPORT_*` 代码。提问保留。
- 再次导入同一导出会再写入一组会话。账号导入每次都带来最近更新的对话，最多 `maxSessions` 个，所以第二次导入会与第一次重复。开始导入之前，对话框在“导入到”下方用一句话说明一次最多导入多少个对话，以及再次导入可能产生重复的会话；对话框读不到 Host 的上限时没有这句话。
- 账号导入写入的会话与上传同一份导出完全相同。导出中保存账号资料的 `user.json` 不被读取。

### 失败

在第一遍扫描之前检测到的失败不写入任何内容；压缩包的目录在那之前整体读完，所以目录损坏的压缩包会被拒绝，不写入任何内容。每个会话在写入前都完成转换，并经 `validateSessionLog` 做种子校验；失败的会话或条目读不出来的会话被跳过，不影响其他会话。文件选择或导入失败时通过应用级 toast 显示本地化说明，关闭对话框后提示仍可见；对话框保留已选压缩包，替换文件被拒绝时不会清除原来的选择。Host 报告的 `too-large` 失败改为显示 Host 自己的说明，其中给出它所应用的上限。

| 原因 | 何时出现 |
|---|---|
| `too-large` | 文件或账号导出超过 `maxUploadBytes`，或某条目声明的字节数超过 `maxEntryBytes`（包括 `manifest.json` 与 `chat_session_index.json`）；浏览器先检查文件大小，Host 把暂存文件写到 `maxUploadBytes` 即停止，超过 `maxEntryBytes` 的条目永远不会被读取。 |
| `unreadable-archive` | 文件不是可读取的 ZIP 压缩包，`manifest.json` 已损坏，未压缩（stored）条目声明的大小与其实际字节数不一致，或有两个中央目录条目同名。 |
| `missing-manifest` | 压缩包中没有 `manifest.json`。 |
| `missing-index` | 压缩包中没有可读取的 `chat_session_index.json`。 |
| `unsupported-version` | `manifest.json` 声明的 `export_format_version` 不是 3。 |
| `no-conversations` | `chat_session_index.json` 没有列出任何会话。 |
| `workspace-not-found` | 所选工作区已不存在。导入过程中出现时，导入停止，已写入的会话保留。 |
| `busy` | 该 Host 上已有另一个导入正在进行。 |
| `signed-out` | 账号导入：没有登录 DeepSeek 账号，登录在导入期间失效，或 Host 没有账号服务。 |
| `no-chat-account` | 账号导入：已登录的账号从未使用过 DeepSeek 聊天。 |
| `account-request-failed` | 账号导入：对 DeepSeek 账号 API 的请求失败。 |
| `export-failed` | 账号导入：服务端未能写出导出，导入再次请求后仍然如此。 |
| `export-timeout` | 账号导入：服务端没有在 `exportWaitTimeoutMs` 内完成导出。导出仍会继续，之后的导入会接着等待它。 |
| `download-failed` | 账号导入：已完成的导出无法下载。 |
| `staging-failed` | Host 无法在 `stagingDirectory` 中创建或写入暂存文件，例如磁盘已满。 |

超过上限、已损坏、无法解析或转换的会话文件，以及无法存储的会话，会被跳过并计入结果；Host 日志写明原因。压缩包无法提供的图片成为文件卡片，Host 日志同样写明。取消时已写入的会话保留。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

### 模块

| 文件 | 职责 |
|---|---|
| [`src/protocol.ts`](src/protocol.ts) | 上传路径 `/api/deepseek-chat-import/archive`、账号导入路径 `/api/deepseek-chat-import/account` 及它们相对文档的形式 |
| [`src/upload.ts`](src/upload.ts) | `createUploadRoute()` 与 `createAccountRoute()`：请求校验、流式 NDJSON 应答与取消 |
| [`src/account-export.ts`](src/account-export.ts) | `downloadAccountExport()`：请求导出、等待导出任务，以及下载到暂存目录的有界下载 |
| [`src/staged-archive.ts`](src/staged-archive.ts) | `stageBody()`：把一个 HTTP 请求体或响应体写入暂存目录中一个没有文件名的文件，以字节数为上限 |
| [`src/archive.ts`](src/archive.ts) | `openExportArchive()`：经文件描述符用 yauzl 读取压缩包目录、只读取调用方所需条目（受 `maxEntryBytes` 约束）的扫描，以及按名读取单个条目 |
| [`src/format.ts`](src/format.ts) | zod 校验 `manifest.json`、会话文件和本包映射的 fragment 类型 |
| [`src/conversation.ts`](src/conversation.ts) | 纯函数 `selectBranch()` 与 `convertConversation()`：消息树到种子事件 |
| [`src/importer.ts`](src/importer.ts) | `importDeepseekChatExport()`：索引选择、图片扫描、会话扫描、写入与附加工作区 |
| [`src/index.ts`](src/index.ts) | `DeepseekChatImportService`、它的 `Config`、单一导入槽位、路由注册与 `@Remote limits()` |
| [`src/client/`](src/client/index.ts) | 通用设置行、对话框、经页面载体或 XHR 的浏览器上传、账号导入请求，以及 locale 字典 |

### 上传

浏览器先调用 `limits()`，大于 `maxUploadBytes` 的文件不发送。服务页面用 `XMLHttpRequest`（以获得上传进度）把文件 POST 到相对文档基址解析的 `api/deepseek-chat-import/archive?workspaceId=…`。Host 跑在页面之外执行上下文中的页面（例如静态 Cloudflare Pages 预览）改为提供 `__DSH_TRANSPORT__.fetch`：压缩包经该载体传输，不报告字节进度，因此对话框直接进入读取与导入阶段。Host 在 `ctx.connection.fetch` 上把该路径注册为精确路由，只有 owner Peer 能访问。路由要求 `application/octet-stream`，占用服务的单一导入槽位，解析工作区，把流式请求体暂存到 `stagingDirectory`，直到读完或超过上限。应答为 `application/x-ndjson`：写入会话期间是 `{ type: 'progress', done, total }` 行，最后是一行 `{ type: 'outcome', outcome }`，其中 `outcome` 为 `{ ok: true, value }` 或 `{ ok: false, error: { reason, message } }`；浏览器在完整的行到达时读取；遇到第一行不是合法协议值时立即结算为无效应答，并取消余下的流，后续 outcome 无法覆盖它。关闭对话框、连接断开或卸载插件都会中止导入，卸载只有在导入停止写入后才完成。

### 账号导入

浏览器在用户点击该行的“导入”时调用 `limits()`，拿到应答后才显示对话框；应答的 `account` 字段说明 Host 是否挂载了账号服务，`maxSessions` 字段是对话框提示里写出的上限，渲染通用设置不会向 Host 发请求。浏览器把 `{ workspaceId, client }` 以 JSON 形式 POST 到 `api/deepseek-chat-import/account`，经页面载体或浏览器的 `fetch` 发送；`client` 是界面的身份信息，账号服务把它作为 `x-client-*` 请求头发出。该路由与上传共用同一个导入槽位，每次请求时读取当前挂载的 `deepseekAccount` 服务。`downloadAccountExport()` 先打开一次导出请求，调用 `request()`，再每隔 `exportPollIntervalMs` 调用一次 `read()`，直到任务完成，最多等待 `exportWaitTimeoutMs`。每个请求都向 `ctx.deepseekAccount.authorize()` 索取 `harness` 域的授权，带着释放的地址和请求头发往 `GET /api/v0/chat_history/export` 或 `GET /api/v0/chat_history/download`，在 `exportRequestTimeoutMs` 后结束，并用 `ctx.deepseekAccount.parseApiResponse()` 解析。这些请求属于为第一个请求授权的那次登录：等待期间该登录被替换或移除时，导入以 `signed-out` 结束，既不读取也不下载另一个账号的导出。HTTP 401 和代码 40003 会通过授权的 `reject()` 作废这次登录。导出请求的业务码 0、1、2 分别表示 `created`、`no-chat-user`、`exists`；任务读取的业务码 1、2、3 分别表示 `no-chat-user`、`none`、`expired`，0 带有任务。未在文档中列出的业务码或格式不符的任务按 `account-request-failed` 失败。失败、不存在或已过期的任务会再请求一次。令牌和 Harness API 地址由账号服务负责；两条路径及其业务码由本包负责。完成的任务带有签名链接，为 HTTPS，或者在 Harness API 本身是回环 HTTP 时为回环 HTTP。Host 不带账号令牌和任何账号请求头去下载，暂存到 `stagingDirectory`，以 `maxUploadBytes` 为上限。应答流依次报告 `export` 行、每 MiB 至多一行的 `download` 行，然后是与上传相同的 `progress` 行和结果行；服务端拒绝重新导出时，结果带有 `reusedExportAt`。

### 事件映射

每个 USER 消息开一个 turn：`turn/start`、`step/start`、`user/message`。第一个 turn 还在 `user/message` 之前写入一条空的 `system/message` 作为受保护的 surface 头，恢复的 Agent 会用真实的系统提示替换它；它不产生模型消息，也没有可见的行。正常完成的回答按 fragment 顺序切成 step：THINK 和 RESPONSE 追加到当前 step 的 `assistant/message`，联网搜索与打开网页追加为工具调用。带 `stage_id` 的工具调用在取值不变时同属一个 step，取值不同时开新 step；由正文开启的 step 采用第一个加入它的调用的 stage，因此不是最后一个 step 一定带有调用。工具调用之后再出现思考或正文就开新 step。turn 以 `turn/end { kind: 'completed' }` 结束。被排除的回答不写 `assistant/message`，以 `turn/end { kind: 'error' }` 结束。assistant 消息来源为 `deepseek-chat-export` / `deepseek-chat-export`，`stream` 为空，不写 `usage`、请求头或模型选择。完整的 fragment 与状态映射定义见 [`src/conversation.ts`](src/conversation.ts)。

### 写入

导入为每个会话创建一个短暂的 Agent，一次只处理一个会话。索引选出会话后，对暂存压缩包的第一遍扫描在任何会话被解析之前保存每个选中会话的图片，第二遍在读到会话时逐个转换并写入。会话扫描只查已保存的引用，因此压缩包条目顺序不影响结果，主路径也不再按名读取任何图片。缺失、超限、损坏、类型不支持或被附件服务拒绝的图片成为合成的文件卡片，并记一条 Host 警告。写入前检查工作区仍已登记且目录存在。随后 `validateSessionLog()` 对初始历史执行与在线会话相同的校验。导入器等待 `sessionData.create(header, { seed, signal })` 返回，再把数据交给 `agents.createFromData(data, { signal })`。工厂经已挂载后端写入 header 与事件，进入并宣告会话，并在随后立即 dispose 句柄时关闭数据。然后 `attachSession()` 把会话加入工作区。header 的 `createdAt` 是第一个事件的时间，`cwd` 是工作区的规范路径。存储的日志以会话构造对非空数据追加的 `session/end-seed` 结尾。导入在会话之间让出事件循环。每个 Agent 的 `session/created` 写入投影检查点，因此冷列表行立刻带标题；浏览器仍在每次尝试后调用 `sessions.refresh()`。

</details>

-----

<a id="further-exploration"></a>
## 深入探索

- [Session 持久化](../../session/session-persistence/README.zh.md)——导入写入的存储。
- [工作区注册表](../../workspace/workspace/README.zh.md)——工作区成员关系。
- [联网工具](../../web/tool-web/README.zh.md)——导入的调用复用的搜索与抓取结果和卡片。

-----

<a id="model-experience"></a>
## 模型体验

### 导入的历史

#### 模型看到什么

导入本身不发送模型请求，也不记录 Agent 预设。在 Web 界面打开的导入会话按新任务默认预设装配，输入框提供 [Agent 预设选择](../../client/ui-agent-preset/README.zh.md)，续聊的第一轮记录并固定所用的预设。用户在导入的会话中继续对话时，模型看到导入的提问、思考、`web_search` / `web_fetch` 调用与结果、回答，阅读链接记录的 Markdown 链接行，以及合成文件卡片的文件句柄——后者对应的字节并不存在；被内容过滤的轮次、被排除的回答、模板文本、提示、页内查找、部分读取说明和 `CONTENT_RISK` 免责声明不出现。合成的文件卡片以文件句柄进入上下文，句柄写明文件名与大小，但它给出的路径没有任何字节；没有任何内容的提问不发送消息。抓取结果只有页面标题、URL 和“页面正文未包含在导出中”的说明。

#### Token 影响

恢复后的首个请求发送全部导入的历史。导入的思考按无签名 thinking 发送，增加该请求的输入 token；导入的图片在支持图片的路由上发送，在其他路由上替换为通用的省略说明。

#### KV Cache 影响

恢复后的首个请求没有可复用的缓存前缀；此后的请求与普通会话一样在此基础上延伸。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **压缩包暂存在磁盘上**——整个压缩包写入 `stagingDirectory` 中一个没有文件名的文件，再从那里读取，因此导入需要与压缩包大小相当的空闲磁盘空间（最多 `maxUploadBytes`），空间不足时以 `staging-failed` 失败。Host 内存中同一时间只有一个条目（受 `maxEntryBytes` 约束），另加一个转换后的会话和已保存图片的引用；同一 Host 一次只运行一个导入。索引未选中的条目不会被读取。删除已打开文件的文件名是 POSIX 系统的标准行为，已在 macOS 上运行过；Windows 上没有运行过。
- **目录缺陷会拒绝整个压缩包**——yauzl 在打开压缩包时校验每一条目录记录。stored 条目的两个大小不一致，或条目名是绝对路径、含有 `..` 段时，整个导入以 `unreadable-archive` 失败，而不是只跳过该条目。
- **通道形态下没有上传百分比**——页面经 `__DSH_TRANSPORT__.fetch` 携带压缩包时不报告字节进度，对话框只显示读取与导入阶段。
- **只支持一种导出结构**——导入器针对 2026-11-12 结构：`current_message_id`、`stage_id`、工具状态、链接与查找字段以及新的记录类型。该结构新增的字段按可选读取，因此更旧的 v3 压缩包仍能导入，但它不是支持目标。
- **不支持目录和 Host 路径**——不能导入解压后的导出目录或 Host 路径；来源只有上传的 ZIP 和账号导出。
- **等待随对话框结束**——Host 只在对话框的请求保持打开时跟随导出。关闭对话框即结束等待，下一次导入重新询问服务端，服务端以进行中或已完成的导出作答。
- **复用已有导出**——服务端拒绝重新导出时，导入使用上一次的导出，带不进之后写下的会话；结果中写明它的生成时间。
- **重复导入产生重复会话**——再次导入同一导出会写入新的会话；导入不记录哪些会话已经导入过。对话框在开始导入之前说明这一点；重复的会话不会被识别或删除。
- **合成文件卡片**——导出中缺失、类型不支持、超过 `maxEntryBytes` 或被附件服务拒绝（例如超过大小上限）的图片，以及所有非图片文件，都成为没有字节的卡片：不能打开，也不指向任何已保存对象。非图片文件的本体不在导出中。
- **没有事件引用的图片**——第一遍图片扫描会在任何会话被解析之前保存每个选中会话的所有图片条目。被撤回轮次的图片、导入丢弃的分支的图片，以及转换或 `validateSessionLog` 种子校验后来失败的会话的图片，都会成为没有任何事件引用的附件。`SessionPersistence` 与附件存储都不提供删除接口，因此这些字节会保留。
- **已存储但未附加**——把写入的会话加入工作区失败时，`SessionPersistence` 不提供删除，该会话留在存储中、不属于该工作区；结果在 `skipped` 中列出它及其 id。
- **单独的标题上限**——session-title 服务不公开它的 `maxTitleBytes`，修改该值的组合需要把本包的 `maxTitleBytes` 设为相同的值。
- **每个会话一个 Agent**——每个导入的会话短暂地作为 live Agent 运行，以便其创建写入投影检查点；`agent/created`、`session/created`、`session/disposed` 的监听者会观察到它，没有 Agent factory 的组合无法导入。
- **未导入的内容**——其他分支、被内容过滤的轮次、`CONTENT_RISK` 免责声明、`TIP`、`TOOL_FIND` 和 `PARTIAL_FILE_READ` 记录、`READ_LINK` 的加密正文（只显示导出的 url 与 title）、搜索结果的 `snippet` 与 `site_name`、`pinned` 标记、逐 token 时间和 `accumulated_token_usage`。
- **英文诊断**——被排除回答和失败搜索的说明是写入日志与工具结果的固定英文文本；Host 报告的 `too-large` 失败在对话框中显示其英文说明。
- **推断的工具记录**——导入的 `web_search` / `web_fetch` 调用没有对应的请求头工具记录，抓取卡片的 `statusCode: 200` 由“打开成功”推断。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

`tests/conversation.host.spec.ts` 覆盖映射规则，`tests/archive.host.spec.ts` 覆盖基于暂存文件的压缩包视图，`tests/upload.host.spec.ts` 覆盖两条路由与暂存，`tests/account-export.host.spec.ts` 覆盖请求导出、等待与下载，`tests/importer.host.spec.ts` 用合成 ZIP 覆盖编排，`tests/resume.host.spec.ts` 覆盖经生产 agent loop 继续对话，`tests/composition.host.spec.ts` 覆盖 Loader 组合，`tests/*.client.spec.*` 覆盖设置行、对话框、上传与挂载。`apps/web/tests/deepseek-chat-import-account.e2e.ts` 在随发行版交付的 Web 组合中、面向本机回环的账号服务器驱动账号导入。keyless Web 快照 `snapshots/web/deepseek-chat-import/`（驱动为 `apps/web/tests/deepseek-chat-import.e2e.ts`）经路由导入一个合成导出，并以一轮录制的模型回复继续其中一个导入的会话。

</details>
