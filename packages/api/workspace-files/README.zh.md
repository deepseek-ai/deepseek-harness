---
description: "面向 Web GUI 的工作区文件与原生桌面打开服务：有界文件读取、按版本条件写入文件、按目标监听文件系统变化、从 Session 工作区根出发的目录列举、工作区根内按名称或路径的搜索，以及经校验后把 Host 路径交给桌面应用打开。"
kind: "package-reference"
---

# @deepseek-ai/dsh-api-workspace-files

[English](README.md) | 中文

## 概述

使用本包可从 Web Client 通过 Session 的文件系统预览和保存文件。`workspaceFiles` 按页读取 UTF-8 文本、按有界窗口或完整文件读取字节、替换仍是调用方所读版本的文件、从基文件目录解析关联文件、报告元数据、跟随文件与目录变化，并按名称或相对路径搜索。读取、写入和文件监听可以指向工作区外路径；目录列举和目录监听从工作区根出发，搜索限定在根内。`desktopFiles` 用原生桌面应用打开或定位经过校验的 Host 路径，并列出该文件已注册的关联应用。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

把本包与 `dsh-fs`、`dsh-sandbox-policy`、Session store 和 Typert Gateway 一起挂载；bundle 把它紧随 Session Controller 之后挂载。全部七个 RPC 方法（`read`、`stat`、`readBytes`、`writeBytes`、`changes`、`list`、`search`）均接收经 `workspaceFileScope` 解析的 `SessionId` 与 `WorkspaceLocation`（`{ path, hostId? }`）。查找解析与位置授权集中在 [`src/scope-auth.ts`](src/scope-auth.ts)，负责校验 live 或 cold Session 并导出其已授权的 `(host, rootDir)` 绑定，不激活 Agent，也不借用父 Session 的根。`workspaceFiles.scopeOf(sessionId, signal)` 为其他 Host 服务解析同一份授权范围；它不读取 `typert.lookups.configure` 覆写，该覆写只作用于 Remote 调用。范围校验还要求为 `seq > 0` 的 live Session 挂载 `workingDirectory`，为存在已存事件（或省略 `eventCount`）的 cold Session 挂载 `sessionQuery` 或经校验的 `sessionProjections` 缓存；无法校验的 Session 默认拒绝并返回 `workspace-file/host-unavailable`。live 读取不要求挂载 Session persistence；未挂载时 cold Session 无法解析，Gateway 返回 `gateway/lookup-not-found`。

| 方法 | 返回 | 用途 |
|---|---|---|
| `stat(sessionId, location)` | `WorkspaceFileStat { absolutePath, version, bytes? }` | 已授权主机上绝对路径普通文件的身份、版本与大小，不含内容 |
| `read(sessionId, location, { offset?, limit? })` | `WorkspaceFileText` = stat + `{ offset, text, lines, eof }` | 绝对路径上 UTF-8 文本文件的一个行窗口；`lines` 计行数，使单个空行与越过文件末尾的页可区分 |
| `readBytes(sessionId, location, { range?, baseFile? })` | `WorkspaceFileBytes` = stat + `{ offset, data, eof }` | 完整文件或字节范围在 Host 上是 `Uint8Array`，在浏览器中是 `Blob`；相对 `location.path` 需传入绝对 `baseFile` |
| `writeBytes(sessionId, location, data, options)` | 所写文件的 `WorkspaceFileStat` | 用 base64 编码的字节新建（`{ kind: 'create' }`）或替换（`{ kind: 'replace', baseVersion }`）绝对路径上的一个普通文件 |
| `list(sessionId, location)` | `WorkspaceDirectoryListing { path, entries, truncated }` | 限定在 Session 于 `location.hostId` 已授权根内的单个目录直接子项 |
| `search(sessionId, location, { query, excludedPaths, includeHidden, respectGitignore })` | `WorkspaceFileSearchResult { matches, truncated, incomplete }` | `location.path`（须位于 `location.hostId` 的已授权根内）中名称或相对路径包含查询的条目 |
| `changes(sessionId, location)` | `WorkspaceFileWatchFrame` 流 | 订阅就绪确认，随后为单个文件或限定在工作区授权根内目录直接子项的失效通知 |

Host 的 `ctx.desktopFiles.hostDesktop()` 返回桌面名称、文件管理器和可用性。客户端通过 `desktopFiles.canOpen()` 查询可用性，通过 `desktopFiles.applications({ path })` 查询关联应用。 `desktopFiles.open({ path, action: "reveal" })` 将文件管理器导航委托给原生适配器；省略 `action` 时按文件类型关联打开，包括 HTML 和 SVG。两种操作都要求当前文件系统将请求的 Host 路径映射到同一个规范进程路径；无法映射的远端路径会在执行原生命令之前被拒绝。

### 寻址与路径

全部七个 RPC 均接收 `WorkspaceLocation`（`{ path, hostId? }`），并按 `scope.roots` 授权 `location.hostId`（省略 `hostId` 选择 `{ kind: 'local' }`，字符串选择 `{ kind: 'exec-host', id }`）。`read`、未提供 `options.baseFile` 的 `readBytes`、`writeBytes`、`stat`、`changes`、`list` 与 `search` 均要求绝对 `location.path`，相对路径以 `gateway/bad-request` 拒绝。对于单文件操作，由已授权主机文件系统（本机走 `ctx.fs`，远程执行主机走 `ctx.execHosts`）决定路径是否可读写，不额外施加工作区包含限制。`readBytes` 携带绝对 `options.baseFile` 时，从基准文件所在目录解析相对 `location.path`；两个文件均执行普通文件检查，空路径、相对 `baseFile`、绝对目标、URL 或含 NUL 的目标均被拒绝。文件结果报告目标主机执行环境中的绝对路径。`list`、`search` 以及目录 `changes` 强制检查 `location.path` 位于 Session 在 `location.hostId` 上已授权的 `rootDir` 绑定之内。

### 分页

`read` 返回一个行窗口，绝不返回整个文件。`range.offset` 是 1 起算的首行，缺省为 1；`range.limit` 是该页最多的行数，缺省为 `maxLines` 且不得超过它——更大的 limit，或不是正整数的 offset / limit，都是 `gateway/bad-request`。行以 `\n` 结束，末尾的 `\n` 是最后一行的终止符而不是再起一空行，所以两行文件就是两行。页的 `text` 以 `\n` 连接各行，最后一行之后不带终止符；`eof` 在该页含文件最后一行时为 true，offset 越过末尾则返回空页且 `eof` 为 true。每页还带上前置 stat 得到的文件 `version`，消费方据此分辨新页与旧页，以及 `bytes`——后端能报告时的整文件大小。服务只把文件读到该页之后的第一个字符为止，所以再大的文件每次请求也只占一页内存。

### 二进制读取

`read` 按行分页，绝不按字节；字节窗口走 `readBytes(sessionId, { path, hostId? }, { range: { offset?, length? } })`。`options.range.offset` 是 0 起算的首字节，缺省为 0；`options.range.length` 是窗口最多的字节数，缺省为 `maxBytes` 且不得超过它——更长的窗口以 `too-large` 失败而不是被截短，不是整数或越界的 offset / length 则是 `gateway/bad-request`。`data` 字段包含窗口内容，到文件末尾时短于 `length`，位于或越过末尾时为空；窗口含文件最后一个字节时 `eof` 为 true。不做任何解码，也不按二进制拒绝，因此图片或含 NUL 的文件在 `read` 以 `not-text` 失败之处仍可读出。与页一样附带同一 `version` 与 `bytes`。

必填的选项对象传 `{}` 时，在 `maxFileBytes` 上限内读取完整文件；传 `{ range: {} }` 时，在 `maxBytes` 上限内读取默认字节窗口。超大完整文件失败，不截断。`baseFile` 与 `range` 可以组合，窗口始终不受完整文件上限约束。Office 预览等 Host 服务可对绝对 `location.path` 调用进程内 `readFileBytes(scope, location, maxBytes, signal)` 方法，在 `location.hostId` 对应的已授权主机上按自有 `maxBytes` 上限读取完整文件；远端 `exec-host` 传输通过 `readByteRange` 分块读取并在读后复核文件身份、版本与大小（传输中途变更时返回 `workspace-file/changed`），并在无界缓冲前以 `workspace-file/too-large` 拒绝超限源文件。二进制 Remote 使用 Connection 的 multipart 响应传递 JSON 元数据与原始字节；生成的 Client 将附件作为 `Blob` 返回。调用方取消会传到文件系统。端点返回数据，不提供可导航的文档。

### 写入

`writeBytes(sessionId, { path, hostId? }, data, options)` 写入 `data` 中以规范 base64 表示的字节；文本编码由 Client 负责。`{ kind: 'replace', baseVersion }` 指明调用方最近一次读到或写出的版本，只有文件仍是该版本时才写入。`{ kind: 'create' }` 新建文件及其缺少的目录，仅在该路径不存在任何内容时生效。磁盘处于其他状态时以 `workspace-file/conflict` 失败且不作任何改动，因此调用方不会覆盖自己没见过的修改。返回值带有供下次写入使用的版本。文件通过重命名替换，读取方不会看到只写了一半的内容。

内容超过 `maxFileBytes` 或执行主机的消息上限时，以 `workspace-file/too-large` 失败；其他形式的 base64 以 `gateway/bad-request` 失败。只要 Session 已授权的主机能写，工作区内外的路径都可以写入，且不受 Session 沙箱模式影响：该模式约束的是 Agent，而本方法服务于 Web Client 前的用户。LiveShare 不向任何访客提供此方法。

### 文件读取与目录检查

每个带路径的操作都先通过 `lstat` 拒绝错误的文件类型；除新建文件的写入外，也拒绝不存在的路径。读写文件的操作还拒绝末端符号链接，包括指回工作区内的链接。`list` 改为跟随末端链接——任何平台上的目录符号链接，包括 Windows 目录联接——要求它解析为目录，因此被链接的目录与其目标一样可列举。该目录随后以两种方式之一通过工作区检查：它解析到工作区根内，或文件系统后端所解析的路径由工作区根逐级经子项名称向下写出。第二种方式接受工作区内解析到工作区外的链接及其下的目录。它比较后端对根的写法与对目录的写法，两者都是绝对路径，已展开主目录前缀且未跟随链接，因此从不解析请求字符串本身。含 `..` 段的写法不符合，因为链接之后的 `..` 段指向链接目标的父目录。工作区根外的绝对路径，以及解析到工作区根外的 `..` 路径是 `workspace-file/outside-workspace`。列举结果的路径相对于匹配的最具体的授权根目录。列举结果以解析后的位置命名工作区根内的目录，以其在根下的子项名称命名工作区根外的目录。`changes` 在监听目标为目录时执行同一检查。文件操作随后通过已授权的主机文件系统解析和读取，不做额外的工作区包含检查。配置的分页、窗口、完整文件和目录列举上限仍然适用。文本页还拒绝无效 UTF-8 与 NUL 字节；字节读取不解码内容。空路径、相对路径或以 `~` 开头的路径是 `gateway/bad-request`，但 `readBytes` 传入 `baseFile` 时的相对目标除外。

<a id="search"></a>
### 搜索

`search` 对 `query` 做 trim，结果为空时以 `gateway/bad-request` 拒绝。不含 `/` 的查询按名称匹配，含 `/` 的查询匹配相对于搜索目录（`location.path`）、以 `/` 连接的路径；两者都为不区分大小写的子串匹配。匹配结果的路径也相对于该目录。匹配包含文件与从文件推导并去重的祖先目录；空目录不出现。`excludedPaths` 不含 `/` 的值按任意深度的名称排除，含 `/` 的值只排除相对于 `location.path` 的指定路径；所有 glob 元字符均按字面处理。`includeHidden` 为 false 时跳过隐藏文件与目录；VCS 元数据始终排除。

`respectGitignore` 使用 ripgrep 原生忽略规则，包括其仓库检测、嵌套与祖先 `.gitignore`、`.git/info/exclude`、全局 Git 排除文件及 `.ignore`。关闭时传入 `--no-ignore`。本服务不解析 Git 配置，也不把 `core.ignorecase` 用于忽略匹配。`maxFileBytes` 不限制忽略文件；读取错误沿用 rg 的退出语义。

每次调用通过按需获取的 `subprocess` 运行不排序的打包 `rg --files`，使 rg 并行遍历目录。该列举超过 `search.maxEntries` 个文件时，调用丢弃其结果并以 `--sort=path` 重新列举，使有界文件集是按路径顺序的前 `search.maxEntries` 个路径，而不是取决于遍历顺序的任意前缀。调用对此有界文件集内的匹配按深度与路径排序，并截到 `search.maxResults`；匹配数超过结果上限时置 `truncated`。额外的一条文件记录只用于检测超限，不贡献匹配。按路径排序的列举超过文件数上限会终止 rg 并置 `incomplete`，rg 退出码 2 同样表示部分结果；退出码 1 表示无结果。链接文件与目录均不返回，也不跟随。取消信号传给子进程，调用等待进程清理后以 signal 的 reason 拒绝。缺少 subprocess、启动或执行失败以及超时均以 `workspace-file/search-failed` 失败，消息说明具体原因；不回退到 JS 遍历，其他文件操作不受影响。

### 变更流

`changes` 是针对绝对 `location.path` 上单个文件或工作区授权根内目录的 `stream` Remote。本机一代流先注册观察队列、解析已授权根与目标、在 `stat` 发现目录时校验工作区包含关系，并建立 `fs.watch`，然后产出 `{ kind: 'ready' }`，随后产出携带最新 stat 元数据 `{ absolutePath, version }` 或 `{ absolutePath, absent: true }` 的 `{ kind: 'change', change }`。本机提供方使用 Chokidar，目录仅监听直接子项，匹配目标的 `fs/observed` 也触发失效。远程执行主机监听先授权主机与绝对路径，再返回 `workspace-file/watch-unsupported`。取消会独立于消费方拉取帧的进度关闭 watcher，流或插件拆除等待关闭完成。父目录保持存在时，缺失文件仍可监听同一路径的重建。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `nativeOpen` | 平台探测 | 是否能把 Session 工作区路径交给原生桌面打开器 |
| `maxBytes` | `2097152`（2 MiB） | 单页文本与单个字节窗口的字节上限（含）；更大的页或窗口失败 |
| `maxFileBytes` | `33554432`（32 MiB） | `writeBytes`，以及 `readBytes` 未传 `range` 时的完整文件字节上限（含）；更大文件以 `too-large` 失败 |
| `maxLines` | `5000` | 页大小的缺省值与上限（行）；更大的 `limit` 被拒绝 |
| `maxEntries` | `2000` | 返回目录条目数上限；其余丢弃并报告截断 |
| `search.maxResults` | `512` | 返回匹配数上限；更多匹配置 `truncated` |
| `search.maxEntries` | `100000` | 处理 rg 输出的文件数上限；发现额外文件时启动按路径排序的列举，该列举中再出现额外文件时终止进程并置 `incomplete` |
| `search.graceMs` | `3000` | 进程终止宽限期（毫秒） |
| `search.timeoutMs` | `30000` | 搜索截止时间（毫秒）；到期拒绝调用 |
| `search.stderrMaxBytes` | `65536` | 子进程 stderr 诊断保留字节上限 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-api-workspace-files)是每个可接受字段及其 JSDoc 的完备来源。

### 失败

每种失败都是一个带类型化 details 的 `RemoteError` 代码，声明于 [`src/types.ts`](src/types.ts)：`workspace-file/not-found`、`workspace-file/outside-workspace`（目录列举、搜索或监听）、`workspace-file/watch-unsupported`（监听初始化失败或远程主机不支持监听）、`workspace-file/host-not-authorized`（请求的 `hostId` 未向该 Session 授权）、`workspace-file/host-unavailable`（执行主机不可用或 cold Session 主机未能校验）、`workspace-file/too-large`（带 `limit`，即适用的页、窗口或完整文件上限）、`workspace-file/changed`（读取期间文件变更、移动或消失）、`workspace-file/conflict`（`replace` 写入时文件不是 `baseVersion`，或 `create` 写入时路径上已有内容）、`workspace-file/not-text`、`workspace-file/not-regular-file`（`kind` 为 `directory`、`symlink` 或 `other`）以及 `workspace-file/not-directory`（`kind` 为 `file`、`symlink` 或 `other`）。调用方按代码分支，绝不按消息文本。

### Client 文件资源

浏览器导出向 `ctx.resources` 注册 `file` 提供方，要求 `resources`、`remote` 和 `remote:workspaceFiles` 在场。bundle 中单个 `workspace-files` 条目供应两面；Client 没有单独配置。组件通过 `useResource<'file'>(address)` 读取 `WorkspaceFileStat { absolutePath, version, bytes? }` 元数据，文本与字节内容另经对应 Remote 读取。任何 UI（包括 Global）访问同一完整地址都共享观察。

`session/<sessionId>/<path>[?host=<hostId>]` 地址携带授权 Session、可选的执行主机 id 以及绝对路径；前导斜杠保留，例如 `dsh-resource://file/session/s//etc/hosts` 或 `dsh-resource://file/session/s//srv/app/README.md?host=dev-01`。单文件 RPC 严格要求绝对路径并以 `gateway/bad-request` 拒绝相对路径，因此 Client 在寻址前先解析相对路径。`absolute/<path>` 仍可解析，但没有授权 Session，以 `workspace-file/unknown-workspace` 失败，不借用当前或 Tab Session。不支持的地址以 `workspace-file/unsupported-address` 失败。语法由 [workspace-path](../../util/workspace-path/README.zh.md) 定义；Resource 泛型层只认地址和 `signal`。

提供方等到 Host 的 `ready` 帧后才发首次 `stat`，读取期间将变更排队，随后将跟随者绑定到 `stat.absolutePath`。排队与实时变更都按该 Host 返回路径匹配。新版本或消失通知会重新 stat，同时更新路径、版本和字节大小；重复版本被忽略。stat 失败后仍跟随地址，后续目标变化可使其恢复。如果监听在 ready 前结束，包括 `watch-unsupported`，未取消的提供方仍执行一次 stat 并产出结果。帧是 `RemoteResult` 值，编程异常不被捕获。

每个 `(sessionId, hostId, path)` 目标对应一条受监督的 `changes` 流（省略的本机主机与任何执行主机句柄区分建键），同一目标的消费方共享该流。跟随者按反斜杠归一为斜杠的绝对路径匹配。载体掉线由 Gateway 监督器重连，新 ready 帧触发重新 stat；Host 结束或终态失败的流会结束其跟随者，最后的元数据仍可读取，直到重新打开。最后一个跟随者离开时释放流，后继流等待该释放完成，插件拆除等待所有在途关闭。提供者声明 `ResourceProtocolMap.file`；文本预览声明其 Sidebar 行号导航参数。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

### 设计概念

经 `ctx.fs`（本机）或 `ctx.execHosts`（远程）的读写使用已授权主机自身的文件权限；沙箱后端不限制读取，每次写入则向它传入 `danger-full-access` 模式。`src/scope-auth.ts` 中的 `workspaceFileScope` Typert lookup 从 live Session 的沙箱工作区根和活动执行主机，或 stored Session 经校验的投影缓存或经持久化版本校验的 `sessionQuery.observeSession()` 观察结果导出 `WorkspaceFileScope`（`{ sessionId, roots }`），无法校验授权时默认拒绝。本服务增加普通文件检查与有界传输，根目录包含检查只属于目录列举、搜索与目录监听。页从 `streamText` 切出，后者逐块解码并拒绝非 UTF-8：切页器对窗口之前的行只计数不保留，对窗口内的每个片段先按字节上限验收再缓冲，并在窗口之后的第一个字符处返回。流之前的一次 `stat` 给出页所报告的版本与大小。

完整文件读取将大小上限检查交给 `fs.readBytes`，并通过二进制 Remote 返回原始字节。Remote 的参数是 JSON，因此写入以 base64 传输；版本比较交给 `fs.writeBytes`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `WorkspaceFiles`：`workspaceFiles` 服务与 Remote 命名空间、`Config`、本机与远程路由、`read`、`readBytes`、`writeBytes`、`stat`、`list`、`search`、`changes` |
| [`src/scope-auth.ts`](src/scope-auth.ts) | `workspaceFileScope` 查找解析与主机及目录授权 |
| [`src/search.ts`](src/search.ts) | 本机与执行主机 rg 搜索参数、文件祖先推导、排序与有界搜索 |
| [`src/changes.ts`](src/changes.ts) | `WorkspaceChangeFeed`：文件与目录监听、匹配的 `fs/observed` 通知与每代流各自的队列 |
| [`src/descent.ts`](src/descent.ts) | `workspaceDescent` 包含校验辅助函数 |
| [`src/types.ts`](src/types.ts) | 线路类型与 `RemoteErrorDetailsMap` 错误码，以 `./types` 发布给 Client 包 |
| [`src/client/index.ts`](src/client/index.ts)、[`provider.ts`](src/client/provider.ts)、[`change-feed.ts`](src/client/change-feed.ts) | 浏览器插件、文件元数据与按目标建立的变更流 |
| [`src/client/types.ts`](src/client/types.ts)、[`remote.ts`](src/client/remote.ts) | 资源值、参数、Client 错误码与生成的 Remote 类型 |

Typert 生成 `./typert` 与 `./remote` 暴露的 Host 与 Client Remote 产物。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [文件系统能力](../../fs/fs/README.zh.md)——本服务经由读取的 `ctx.fs` 约定，含 `fs/observed` 与 `readByteRange`。
- [沙箱策略](../../sandbox/sandbox-policy/README.zh.md)——Session 工作区根的来源。
- [Remote 装配](../../api/remotes/README.zh.md)——Client 包如何触达 `workspaceFiles` 命名空间。
- [Client 资源](../../client/resources/README.zh.md)——资源模型、`useResource`、pin 与提供者生命周期。
- [工作区路径辅助](../../util/workspace-path/README.zh.md)——`fileAddressFor` 与 `parseFileAddress`，两端共享的 `dsh-resource://file/…` 地址语法。
- [Sidebar 文本预览](../../client/ui-sidebar-documentpreview/README.zh.md)——经 `file` 提供者跟随文件并读取其页的 tab 类型。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不注册任何工具、不贡献提示词章节、不追加任何会话事件。

#### KV Cache 影响

无；本包既不装配也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **提供方监听支持**——包括 SSH 在内的不支持后端报告 `watch-unsupported`；普通读取与手动刷新仍可用，不轮询外部变化。
- **Linux 父目录重建**——父目录删除并重建后的自动监听恢复仍延期，见 [fs-local](../../fs/fs-local/README.zh.md)。
- **目录从工作区根出发**——目录列举与监听只能经工作区根下的链接到达 Session 工作区外的目录；文件读取与监听沿用文件系统后端的读取权限。
- **不检测链接成环**——指回自身某个祖先的目录链接在每一层都会再次列出，无论它位于工作区内还是经离开工作区的链接到达。每次 `list` 调用只返回一层，每个目录监听只覆盖一层，因此没有调用会递归；路径中的链接数超过平台在一条路径内解析的上限时，以文件系统后端的错误失败。
- **没有总行数**——页只报告 `eof`，不报告后面还有多少行；需要总数的消费方要翻到末尾或按 `bytes` 估算。
- **超长单行没有页**——超过 `maxBytes` 的单行在包含它的每个窗口都以 `too-large` 失败，因为页按行而非按字节切。
- **读取不具备事务性**——结果元数据来自内容读取之前的 stat；并发写入可能使报告版本与返回内容不一致。
- **写入期间的修改可能被覆盖**——文件系统后端先比较版本，再写临时文件并重命名到目标位置；其他程序在这几毫秒内作出的修改会被覆盖。
- **新建的文件仅所有者可访问**——在 POSIX 主机上，`writeBytes` 新建文件的权限为 0600，替换文件时保留原权限；调用方暂时无法指定其他权限。
- **generation 队列无界**——一个 `changes` generation 会缓冲操作观察与目标失效通知直到消费方 pull；停滞的消费方会在流的生命期内持续增长 Host 内存。
- **`maxEntries` 限制的是答案，不是列举**——`list` 让 `ctx.fs.listDir` 列出全部子项后再截断数组，远超上限的目录仍让 Host 付出整个列举的代价（`fs-local` 上每个子项一次 stat）；要限制这份工作，需要文件系统 seam 的 `listDir` 支持上限。
- **搜索执行环境**——每次搜索重新运行 rg，不维护索引。子进程提供方必须能执行 Host 打包的二进制，并与文件系统共享工作区；不满足时搜索失败，包括缺少该路径的 SSH 配置。文件数上限前的路径前缀可能漏掉较浅的匹配；`incomplete` 明确报告这种不完整性。
- **失效流保留元数据**——Host 结束 `changes` 或流终态失败后，已打开的值保持最后已知状态，直到重新打开。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
