---
description: "面向用户与维护者的 web GUI 客户端模块系统说明：宿主侧组合启动图并提供插件 bundle，浏览器侧按需加载，用于组合或排查客户端插件。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-modules

[English](README.md) | 中文

## 概述

`dsh-client-modules` 把插件包的 `dsh.client` 声明变成可加载的浏览器 bundle：宿主半侧扫描已启用的 Loader 条目并组合启动图，可用的 Web 载体通过 `/plugins` 提供每个 bundle，由 shell 持有的载体则通过 `fetchBundle()` 分派完全相同的 bundle 响应。浏览器半侧按需惰性加载这些 bundle。插件 bundle 惰性执行——运行 bundle 只注册 factory，模块副作用在物化时运行——因此插件首次被使用之前什么都不会运行。这里的一切都是浏览器内核机制；模型永远看不到它。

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

声明类型使用 [`DshClientManifest`](../../util/package-manifest/README.zh.md)。Client-modules 校验 JSON，并持有归一化后的启动图。

组合或构建浏览器客户端插件时使用它：本包把包的 `dsh.client` 声明变成可加载的浏览器 bundle，无需任何逐插件接线。它随 web 组合激活；外壳在任何插件运行前启动它。

### 声明客户端插件

浏览器插件包在其 `package.json` 中以 `platform: 'web'` 声明 `dsh.client`，导出 `./client` bundle，并在 `dsh.client.external` 下列出任何基座之外的模块请求。宿主半侧把每份声明变成 `/plugins` 下提供的 bundle，并让动态提供方先于其消费方加载。

<a id="package-assets"></a>
### 包资源

同一个 `/plugins` 路由也提供客户端包通过其 `"./assets/*": "./lib/assets/*"` 导出发布的图片和字体。构建会产出每个被引用的资源，在扩展名之前插入其内容 revision（资源字节 SHA-1 摘要的前 12 位十六进制数字），并把 import 或样式表 `url()` 编译成同步资源解析调用（JavaScript 使用 `require.asset`，样式表 `text` 使用 `context.asset`），因此一个 URL 始终对应一份内容。每个路径段先用 `encodeURIComponent` 编码，再编码 `!`、`'`、`(`、`)` 和 `*`，因此引用本身也是合法的无引号 CSS `url()`；仓库外构建的包必须输出同样的形式。除非页面的载体提供了 `resolveAsset`，这个调用都返回文档相对引用；WebWorker 预览的页面无法请求该引用，它把引用映射为 Worker 镜像中对应字节的 Blob URL。任何 `/plugins/<package>/assets/` 路径都只由资源路由响应：对于活动的客户端 row，Host 对路径做一次百分号解码，并从该包自身的 manifest（元数据清单）出发，用 Node 的 `require.resolve` 解析 `<package>/assets/<path>`，因此由包的导出决定哪些文件存在。无法解析的路径、扩展名不是 `.svg`、`.png`、`.webp`、`.jpg`、`.jpeg`、`.woff2`、`.woff`、`.ttf` 或 `.otf` 的已解析文件、格式错误的转义以及未激活的包都返回 404；查询串不参与选择。提供的资源每次请求都从磁盘流式读取且不缓存，并携带其媒体类型、与 bundle 相同的 `cache-control: public, max-age=31536000, immutable`、`etag: "<requested path>"` 和 `x-content-type-options: nosniff`；SVG 还额外携带 `content-security-policy: script-src 'none'`，因此直接打开的 SVG 不会运行脚本。`If-None-Match` 等于该 etag 时返回 304 且不打开文件，`HEAD` 的响应不带 body。`fetchBundle()` 返回相同的响应，其流式 body 在取消时关闭文件。

### 浏览器加载什么

application combo 脚本只携带每个插件的 `client.js` 入口，并在启动时仅注册一次这些 factory；模块主体仍保持惰性，只在首次 import 或物化时运行。经 tsdown 拆分的源码 `import()` 会编译为 `require.async("./client.<name>.js")`；只有执行该表达式时，对应的带版本同级脚本才会到达。同一个包的 chunk 之间可以同步引用：chunk 的登记信息用 `deps` 列出这些 chunk，模块系统会先递归、并行地下载并登记它们，再运行该 chunk。构建会加上 `{ deps }` 选项，列出所请求 chunk 所在分组的其余 chunk，使整组一轮下载完；入口同步引用的 chunk 会被移进入口的 `client.js`，在入口之前登记。共享 combo URL 的 row 共用一个进行中的脚本任务。`<script>` 加载失败的 combo 会再请求一次；加载成功但没有注册某条 row 的 combo 绝不会重新执行，因为批量脚本按顺序注册各个包，重放会在第一个重复注册处停止。两种情况下，每条仍缺失的 row 随后加载自己的单资源 combo URL，因此一个失败的 batch 对每条缺失 row 最多花费三次请求，且不影响它已经注册的 row。模块系统按 row 记录最后一次 import 失败（传输、注册、依赖级联或 factory 执行）；Web 启动审计按条目报告该文本。传输失败的文本按首次出现的顺序把每个失败的尝试写一次，重复的尝试以次数结尾，例如 `(2 attempts)`；尝试的原因已含其 URL 时，不再以该 URL 开头。HMR（热模块替换）会让一条发生变化的 row 改用带 revision 的单资源 combo URL。`<id>/client` 与裸 id 解析到同一组导出，因为插件 bundle 就是其包的客户端半侧。

### 插件动态组合

已打开的 Web 页面通过 HMR 传输跟随 Host 的完整模块图。启用普通插件会添加其 Loader 条目；停用会移除条目，并在其异步 effect 完成清理后回收未使用的模块与样式。再次启用会加载一个带样式的实例。其他 Loader 贡献方的条目及活动条目仍需使用的共享模块会保留。插件页面显示当前页面的同步失败，并提供不改变 Host 启用状态的重试。

<a id="synced-plugin-configuration"></a>
### 同步插件配置

插件 Config 顶层的 `.volatile()` 字段会到达其浏览器面。包把 Config 接口放在 `src/types.ts` 供两个面共用，唯一的 Schemastery schema 只放在 Host 面；普通字段和所有 `role('secret')` 位置（包括 volatile 对象、字典、数组内部的位置）留在 Host。每个图行在 `config` 中携带这些值，因此它们随启动图和之后的每张图一起到达。只有 owner 的页面收到实际配置的值；其他所有 Peer（例如 LiveShare 查看端）在启动图和每个插件事件帧中收到各插件 schema 对空 Config 解析出的值，schema 拒绝空 Config 的行在这类页面上不带值。

浏览器面不导出 `Config`；它的 `apply(ctx, config: SyncedConfig<Config>)` 为每个字段收到一个 `SyncedConfigRef`，二者都来自只放类型的包 [`@deepseek-ai/dsh-client-config/types`](../config/README.zh.md)。`config.field.get()` 在执行操作时读取当前冻结值，写法与 Host 相同。组件通过 hook 读取：插件在 slot `inject` 的 `hooks` 中注入引用，例如 `hooks: { fontSize: config.fontSize }`，组件调用 `useFontSize(value => value)`。每个字段都可能读到 `undefined`，插件需在每次读取时处理缺值；密钥字段是其中一种情况，因为 Host 从不下发它。变化按字段做 JSON 比较，所有变化字段都设置完后才通知订阅者，插件从不重新挂载。与 Host 每次激活重新解析 volatile 引用一样，插件每次激活都得到一个持有最新值的新 Config 对象；该激活开始拆除后（代码替换、行移除，或必需服务撤回后的卸载）不再收到新值。没有同步字段的插件收到一个空对象。`ctx.config.resolveConfigByPackage(packageName)` 返回另一个包当前激活的只读对象，没有运行中的激活时返回 `undefined`。Host 上，携带新值的图帧在插件自己的 `loader/volatile-update` 监听执行之前入队；这只在机制上排序，插件不得依赖浏览器先收到配置、后收到其他数据。导出自身 `Config` schema 的 Client 面保持 Cordis 原有配置解析；其行若同时带同步值，激活失败。

<a id="host-release-changes"></a>
### Host release 变化

每个图都以 `release` 携带 Host 的 release 身份：本包的 `version`（各包发布时与 CLI 共用同一版本号），以及 client 构建固化进 Host 构建产物的源码 `commit`。两个字段都相等才算同一个 release。只有当前连接的 Host 提供的是页面启动时的 release，页面才应用图和 rebuilt 帧，因此页面运行的每个模块都属于这个 release；Host 回到该 release 时，照常按 revision 对比，只替换变化了的模块。Host 提供另一个 release 期间，页面不应用它的任何内容，当前插件继续运行，并通过 `ctx.modules.entries.releaseChange` 发布页面启动时的 release、Host 之前的 release 和当前的 release；只有刷新页面才会加载另一个 release。`dismissRelease()` 撤回提示，并在出现其他 release 之前不再为该 Host release 提示；它只在页面内存里记住最近一次撤回的 release。在插件页重试失败的插件也不会加载另一个 release：重试请求的是启动 release 的产物，而提供另一个 release 的 Host 已经没有这些产物，所以会以下载失败结束。

### 共享模块

每个动态 bundle 都精确针对[共享基座](../web/README.zh.md#the-shared-module-table)解析其 external，该基座由外壳的冻结模块表、[`immediately` row `ui-react` 提供的模块 id](#provided-module-ids)，以及 `ui-slots`、`ui-primitives`、`ui-dockkit` 的 `immediately` row 应答。`dsh.client.external` 只添加基座之外的精确请求；系统会将每个请求解析到其指定的动态包 row 或完全匹配的静态表键。纯类型 import 会被擦除，不产生请求。组合阶段会拒绝畸形请求、缺失提供方、自请求与同步请求环。

### 构建要求

宿主提供的是已构建的客户端 bundle，因此启动前 `pnpm run build` 必须已产出每个 `lib/client.js`；缺失 bundle 会明确导致激活失败，并给出一条构建说明及包／路径列表。源码启动会把宿主侧导入映射到 TypeScript 源码，但仍消费这一构建后的客户端导出。本包自身不接受任何插件配置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释模块系统的构建方式；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

本包分为两侧：Node 半侧负责组合与提供（`ctx.clientModules`，`ClientModuleRegistry`），浏览器半侧负责加载（`ctx.modules`，`ClientModuleSystem`）。两者之间的协议是启动图——以 `window.__DSH_BOOT__` 注入的 `WebBootEntry` 行，`<` 已转义，插件控制的字符串无法逃出 script 元素。vendored Loader 唯一的消费点是 `EntryTree.import`，因此模块系统就是「插件代码如何到达」的唯一可替换实现。

### 惰性 CJS 模型

执行插件 bundle 只登记其 factory 和可选的 `meta`，不调用它们。首次 import 或同步 require 会物化 JavaScript 并缓存导出；递归 require 环会被拒绝。模块记录保留 `ownerId`、所属包的隔离标志、观察到的依赖边和传入的 `meta`，不会为缺失的生产函数补值。Modules 不求值样式元信息，只向消费者提供 `activeRecords()`、`subscribeModules()` 和载体资源解析器。`activeRecords()` 列出所有已物化记录，以及正在实时替换的包的旧记录；旧记录保留到其旧运行时完成卸载。[Renderer](../ui-renderer/README.zh.md) 负责元信息求值与样式安装。包内 `require.async()` 保持惰性到达及所属模块身份。同步的 `require("./client.<name>.js")` 只能解析同一个包里已由脚本登记的 chunk；未登记的 chunk 会抛错。

<a id="provided-module-ids"></a>
### 提供的模块 id

包入口的登记可以带 `provides`：一组模块 id，每个 id 对应一个与 `factory` 同签名、返回该模块的函数。模块系统把每个 id 记为由登记的包提供。`require` 或 `import` 的说明符与该 id 完全相同，且没有 record 或 factory 持有它时，模块系统用该包自己的 `require` 调用这个函数一次，并把结果缓存为 `ownerId` 是该包的 record。被提供的 id 没有 `/client` 形式：`<被提供的 id>/client` 不会被改写成它，本身以 `/client` 结尾的被提供的 id 也不会被当作包入口。包被失效、替换或逐出时，它提供的 id 及其 record 一并丢弃，其脚本下次执行时重新提供；只要还有保留下来的 entry 请求过它提供的模块，清理就会保留提供方包。

提供模块 id 是本包的一个受限机制，不是给插件用的别名或替换能力。消费者同步 require 被提供的 id，且不指明提供方，所以只有第一阶段（`immediately`）层的包可以提供，因为它的脚本先于任何其他 bundle 的导入执行。以下情形的 `provides` 字段在登记时被拒绝，报错会指明是哪个包：分片登记、其包不是当前 boot graph row 的登记，以及非 `immediately` row 的登记。登记还会拒绝已经是已登记模块、boot graph row 或另一个包所提供 id 的 id，也拒绝之后以某个被提供的 id 进行的登记。被拒绝的登记不留下任何登记。只有 [`ui-react`](../ui-react/README.zh.md) 提供模块 id；它的构建使用 [Client 预设的 `provides` 选项](../AGENTS.md#shared-modules-and-the-module-graph)，该选项为每个被提供的模块构建一个包内分片文件，并在入口登记中列出这些文件。

### Main 执行环境

模块系统无需 Cordis 上下文即可构造自己的 Main Realm 并在其中运行脚本。它使用载体的 `loadBundle` 钩子；载体未提供该钩子时，使用页面的脚本传输。默认启动先预取 immediate 层级，再创建 Loader 条目，不要求 Realm 注册表或隔离配置。`dispose()` 停止接受新脚本、释放各包的 iframe，并等待进行中的操作结束；它不会取消 Main Realm 中的脚本请求。

默认 Web 名册把 [Realm 注册表](../script-realm/README.zh.md)和 [iframe 提供方](../script-realm-iframe/README.zh.md)作为普通条目加载。只有启动图包含脚本隔离的包时，页面才会在冷启动时先等待这两个条目，再创建其余条目。安装注册表和注册 `iframe` 工厂都不会创建 iframe。

<a id="script-isolated-packages"></a>
### 测试包隔离

在 Client 包的 Loader 条目上设置 `__unstable_enable_client_isolation`，或使用[开发覆盖配置](../../../docs/development.zh.md)。`script` 让包在独立 Script Realm 中执行，`style` 将其编译后的样式限定在该包提供的内容中，`scriptandstyle` 同时启用两者。省略此项或设为 `null` 均不启用隔离。不支持的值或对第一阶段（`immediately`）行请求脚本隔离，都会导致组合失败。这些测试开关不构成安全边界。

浏览器首次加载一个包的脚本时，按本次加载使用的图行选择该包的 Script Realm。入口与后续懒加载的分片沿用这个选择。

只要页面还保留启用脚本隔离的包，它的入口脚本和懒加载分片就在同一个专属 iframe 中执行。脚本加载失败不会移除这个 iframe。即使撤下注册表或注销 `iframe` 提供方，代码重建和重试仍复用同一个 `window`；HMR 不清除插件写入的全局变量。只有模块系统回收这个包或关闭时，才会移除 iframe。脚本通过页面的 `__ModuleLoader__` 注册，因此 `require` 返回同一份 React、Cordis 和库实例。

注册表插件激活时会把自己的注册表安装到模块系统上。新建 iframe 需要已安装的注册表，并且其中已注册 `iframe` 提供方。缺少其中任一项，加载就会失败，不会回退到 Main。如果在已打开的页面上同时添加这两个条目和隔离包后，隔离包加载失败，请刷新页面。

包注册 factory 时读取当前图行的隔离标志。它的模块记录和懒加载分片都保留这份声明。单独更新图不会改变已加载代码的样式；当重建或重新安装的包注册新 factory 时，它会采用当时的声明。

渲染器用模块记录的 `ownerId` 和 `isolation.style` 安装样式表。分片属于提供它的包，而不是请求它的模块。引导模块和页面壳预置模块的样式保持全局生效。

要让整个页面采用新设置，等 Host 重新组合条目、发布新图后再刷新页面。仅修改条目元数据不保证会发布新图。

### 增量组合

Node 半侧按 Loader entry 名对包进行对账。每次发出 `internal/plugin` 事件时，系统都会把该 fiber 的 entry 名标脏。每次非空 flush（包括同步执行的激活 flush）遍历全部 Loader entries 一次，按 entry 名构建临时索引，再查询待处理名称进行对账。包解析过程不得在对账期间同步添加或移除 Loader entries。待处理名称若不在索引中，则以空 entry 列表对账，移除已卸载的来源；所有同名 entry 都保留，用于来源去重与冲突检查。激活 pass 初始化同一组待处理名称并同步 flush，因此首次激活与稳态共用同一实现。每次对账都会重新读取包 manifest 与 bundle 元数据，因此包在重新安装、升级或移动之后重启的条目会发布其当前的 `dsh.client` 声明与客户端导出；读到相同 manifest 与 bundle 元数据的对账不发布任何内容，也不读取 bundle 字节；未变化的 bundle 保留其 revision，因此浏览器会保留已加载的插件。解析出的 manifest 包名作为浏览器模块身份。若不同的 active Loader source 解析到同一包名，组合会失败；移除冲突来源后，剩余来源无需重启 fiber 即可接替。没有伴随条目重启的 bundle 重建经 `rebuilt()`（HMR 钩子）进入图。

如果 flush 期间 Loader 枚举失败，注册表会消费失败批次，但不修改包状态或已发布的图。激活阶段通过组合错误报告失败；稳态下记录警告。只有收到该名称的另一次条目通知后，才会重试。

Node 半侧会在发布前快照每个 `client.js` 入口，并在不构建响应 body 的情况下创建 combo descriptor。它把资源分组为 combo 路由键（`/plugins/??...&rev=...`）：modules row 使用一个 bootstrap combo，其余 row 使用一个或多个 application combo；每个阶段都会在 URL 超过 3 KiB 之前分区。启动图与批次描述符携带同一路由键的应用目录相对形式（`plugins/??...&rev=...`），浏览器文档会按其自身挂载解析它，而响应表仍以绝对路由为键；source-map trailer 则相对该 combo 脚本自身目录解析。脚本 body 在首次 `GET` 时只组合一次，并以对应的 map 引用结尾；map 文件则在首次 map `GET` 时单独读取、校验并组合，`HEAD` 不会物化任一 body。Host 不扫描也不预加载同级 chunk：精确的 `/plugins/<package>/client.<name>.js?rev=<rev>` 请求会通过异步文件 API 读取该脚本并缓存，因此首次异步读取时才物化文件的文件系统也能提供它；其 map 仍会等到 map URL 被请求后才计算。浏览器从所属 row 派生出该 chunk 引用，因此它同样是文档相对形式（`plugins/<package>/client.<name>.js?rev=<rev>`）；chunk 脚本携带的 map trailer 则是裸文件名 `client.<name>.js.map?rev=<rev>`，由该脚本自身目录解析。每个 combo 或 chunk map 都是 Indexed Source Map v3，并在可用时使用作者提供的 section，否则为已打包 bundle 生成 identity section。首次发布与 HMR 都从入口的 `mtimeMs`、`ctimeMs` 和大小派生逐插件 revision，不对产物内容求哈希。状态变更时间用于区分保留 mtime 和大小的重写。未变化的产物因此会跨 Host 重启保持 revision，SSE 重连不会替换其浏览器插件。共享预设会在该包所有输出写完后标记 `client.js`，因此仅 chunk 发生重建也会更换 owner revision，无需 Host 扫描 chunk。combo revision 从有序 row revision 派生。已公告的 combo 响应与已请求的 chunk 响应会跨无关图重组保持不可变；未知资源或 revision 返回 404。

### 启动 manifest 注入

bundle 路由随注入的 `webServer` 生命周期注册：服务就绪时注册，服务被替换时移除并重新注册。模块组合与 `fetchBundle()` 在没有 Web server 时仍可用。

宿主贡献结构化 index 行，并向 `<head>` 注入：`window.__ModuleLoader__` queue facade、每个 application combo 的提示性 preload、阻塞 parser 的 bootstrap combo 脚本，然后才是外壳读取前的启动图。Web 载体把这些行渲染进 index 响应；由 shell 持有的载体则可以在没有 Web server 时渲染同一批行。facade 的 `create()` 物化 modules bundle、把构造委托给其 `createClientModuleSystem` 导出，并让同一 facade 进入 live registration 模式。外壳把返回的系统装成自身 Loader 的 `internal`；modules 插件将该实例发布为 `ctx.modules`，因此不同 Cordis 树不会通过模块级全局状态选择实例。

### 条目所有权

`ClientEntries` 记录启动时创建的条目，并在同一个 Loader 上串行执行完整图更新、重试和代码重载。与 Host Loader 分组一样，启动时创建失败的条目（例如模块未导出插件）会记录日志并保持未激活，交由启动审计处理，而不会中止启动。本地代际阻止旧下载在目标条目或代码变化后挂载；目标相同的快照共用进行中的加载。来自启动 release 以外 release 的图不进入队列：重试继续调和上次应用的图，Host 提供该 release 期间忽略 rebuilt 帧。新增模块使用单资源 URL，不会重新执行可能重复注册现有 factory 的启动 batch。Factory 在条目创建前就保留产物 revision；图更新会在导入消费者前丢弃未归属条目的陈旧 factory、其物化记录和失败的到达目标。清理会保留每个剩余 Loader 条目的已声明及已观察到的传递模块依赖。其可观察状态不导入运行时库，因为 modules bootstrap 在平台种子可用之前物化。

### 源码索引

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Node 半侧：`ClientModuleRegistry`、扫描、产物快照、可选 combo 路由、结构化 index 行 |
| [`src/assets.ts`](src/assets.ts) | 包资源的媒体类型、导出、内容 revision、带 revision 的文件名与浏览器引用，由构建预设、资源路由和门禁共用 |
| [`src/chunks.ts`](src/chunks.ts) | 包内 chunk 的文件名规则，由构建预设、chunk 路由、模块系统、发布闭包检查和 WebWorker 打包器共用 |
| [`src/client/index.ts`](src/client/index.ts) | 浏览器半侧：bootstrap 导出、`ctx.modules` 登记 |
| [`src/client/system.ts`](src/client/system.ts) | `ClientModuleSystem`：加载／物化／失效机制 |
| [`src/client/isolated-realms.ts`](src/client/isolated-realms.ts) | 每个脚本隔离包一个 Script Realm，及其创建与销毁 |
| [`src/client/entries.ts`](src/client/entries.ts) | 页面条目对账、重试、代码替换与同步 Config 交付 |
| [`src/client/synced-config.ts`](src/client/synced-config.ts) | `SyncedConfigRef` 的实现与每个包的同步 Config 对象 |
| [`src/config-projection.ts`](src/config-projection.ts) | Host 侧投影 volatile Config 字段并剔除密钥 |
| [`src/config-sync.ts`](src/config-sync.ts) | Host 侧发布每个图行的同步值，并监听其 `loader/volatile-update` |
| [`src/client/entry-lifecycle.ts`](src/client/entry-lifecycle.ts) | 通过注册表清理 Loader fiber |
| [`src/protocol.ts`](src/protocol.ts) | 协议类型、启动清单解析与 `dsh.client` 声明解析器，由 Host 与 Client 两个项目共同编译 |
| [`src/client/manifest.ts`](src/client/manifest.ts) | Client 专属的模块系统类型与 `ctx.modules` 声明 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当模块约定不够用时阅读以下页面：子系统参考、启动插件树的外壳，以及图背后的客户端编写规则。

- [客户端模块子系统](../../../docs/subsystems/client-modules.zh.md)——web 插件表、`WebBootGraph` 协议与 bundle 路由。
- [Web 启动内核](../web/README.zh.md)——创建模块系统并启动插件树的外壳。
- [客户端 HMR 驱动器](../hmr/README.zh.md)——在重建 bundle 上驱动 `invalidate`/`prefetch` 的重载链路。
- [客户端编写规则](../AGENTS.md#shared-modules-and-the-module-graph)——共享模块基座与 `dsh.client.external` 语义。
- [客户端组地图](../README.zh.md)——本包所属的浏览器半侧。

-----

<a id="model-experience"></a>
## 模型体验

无。模块 loader 属于浏览器侧内核机制，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明模块系统不做什么。它们是当前包约束，不是任务积压。

- **基于元数据的 revision**——revision 标识文件系统代际，而非内容相等性。仅元数据变化也可能重载插件；mtime、ctime 和大小都无法反映的变化无法区分。
- **有意采用扁平模块图**——每个 bundle 是一个模块节点，其边只指向表中的叶节点；接口（`loadCache`/`edges`/`invalidate`）已经支持通用模块图，因此可以改变 externalization 粒度而不更改接口。
- **Host release 检测依赖图事件流**——页面只能从[插件事件流](../hmr/README.zh.md)的图帧得知 Host 换了 release。该流无法运行时（例如流以终止性错误结束后），页面在刷新前既不更新插件，也检测不到 release 变化。
- **源码启动时 Host 半侧没有构建步骤**——从 TypeScript 源码启动的 Host 读取 `pnpm run dev:web` 放入其环境的 commit；没有该值的源码启动只发布版本号。
- **Bootstrap 与代码替换限制**——页面保留 modules bootstrap 和静态平台模块的身份。移除或替换 bootstrap 需要刷新页面；动态替换请求会报告页面本地错误，并保留其 fiber 与导出；替换包代码及其所有现有消费者不属于普通启停同步。
- **替换提供方 row 会留下其模块的两个实例**——替换一个包会丢弃它提供的模块 id，重建后的脚本再重新提供。已经 require 过其中某个 id 的 bundle 保留它拿到的导出，此后物化的 bundle 拿到重建后的模块。因此在已打开的页面中重建 `ui-react` 后，页面会运行两个 React 实例，后一类 bundle 的组件在第一次调用 hook 时失败，直到页面重新加载。
- **惰性提供会保留已请求的 body**——Host 在内存中保留每个 bundle 与惰性响应计划；脚本或 map body 在首次 `GET` 后保留缓存，HMR 还会保留上一代启动响应。内存仅随客户端实际请求的响应 body 增长，同时保留一代竞态容忍。
- **从未请求的上一代 map 会读取当前 map 文件**——combo revision 跟踪可执行 bundle，而不跟踪调试产物。若 HMR 在保留的旧 URL 首次收到 map `GET` 前重建 map，该响应会把当前 authored map 与旧 bundle offset 组合；在重建前请求 map 会固定该 URL 的响应。
- **仅编辑 manifest 不会被察觉**——Host 在包的 Loader 条目启动或重启时读取包 manifest；只编辑 `package.json` 要到下一次条目重启或 Host 重启时才生效。资源路由经 Node 的包配置缓存解析，因此原地修改的 `./assets/*` 导出要等 boot HMR 让该包的缓存失效、或 Host 重启后才生效。
- **脚本隔离是不稳定的测试开关**——Realm 是同源 iframe，不是安全边界：隔离 bundle 中的裸 `window`、`document`、计时器与事件目标属于 iframe 自身，因此页面级监听、选区以及针对页面构造器的 `instanceof` 检查观察不到主文档。
- **入口文件携带的 chunk 没有源码映射**——构建把入口同步引用的 chunk 移进 `client.js`、放在入口之前，这些行在 map 中没有映射，浏览器工具只显示其生成代码。
- **Desktop 每次显示都重新读取包资源**——Desktop 转发器把每个 `/plugins/` 缓存头改写为 `no-store`，因此不可变的资源响应头到达不了其浏览器缓存。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
