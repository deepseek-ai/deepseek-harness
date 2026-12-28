---
description: "面向 Host 与浏览器 Client Cordis 运行时的实验性 Chrome DevTools 检查，包括 Console 求值、Sources、Network 采集、Elements 树和独立于 CDP 的查询 API。"
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-inspector

[English](README.md) | 中文

## 概述

在 Chrome DevTools 中检查一个运行中的 dsh Host 及其浏览器 Client：Host 与 Client Console context、Host Sources 与调试、Host fetch 采集和共享 Cordis 树，全部 CDP 状态都在 Worker 中。它还把 Host 主线程卡顿记录为 CPU profile，可在 DevTools Performance 面板中打开。

可选的[开发者工具组合包](../inspector-profile/README.zh.md) 同时启用 NodeJS 诊断和会话数据诊断，并开启 Host fetch 采集。Web startup 不需要也不接受 `--inspect`。

## 目录

- [使用本包](#use-this-package)
- [运行时布局](#runtime-layout)
- [配置](#configuration)
- [插件页中的配置](#plugins-page-configuration)
- [观测 API](#observation-api)
- [Cordis 树检查](#cordis-tree-inspection)
- [Host fetch 采集](#host-fetch-capture)
- [Host 卡顿采样](#host-stall-capture)
- [安全](#security)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

可信本地开发可通过 `pnpm run demo:inspector`，经普通 Web profile 显式挂载源码 overlay。Host 会打印调试链接，检查该目标需要 Chrome。fetch 采集包含密钥等敏感信息，本地调试端口允许执行任意代码。

组合包将 `experimental-inspector` 设置为 `disabled: false`，并设置 `captureFetch: true`。Host 可选的 `--inspect` 参数处理仅负责打开外部 Chrome 窗口，不控制 Inspector 是否运行。

启用此组件后，按 **Ctrl/Cmd+Shift+.** 可展开或收起整宽底部面板中的 **NodeJS 诊断**，无需选中 Session。头部是带无障碍语义的标签页栏：内置的 NodeJS 诊断标签页默认选中，其他插件贡献的标签页按 slot 记录顺序排列，采样请求会选中 NodeJS 标签页。拖动上边缘可调整面板高度，占用上方内容的可用空间；收起和切换页面时保留所选高度。聚焦分隔条后也可使用上/下方向键、Home 和 End。iframe 首次展开时加载，并在收起、切换标签页、切换 Session 或主面板时保持挂载；未激活的贡献标签页会卸载内容，卸载此组件会重置前端。X 按钮和快捷键会在原打开控件仍连接时恢复其焦点。iframe 自动连接当前 Host 并打开 Console；不包含手动 Connection 面板。每个内嵌前端的 Console、Sources 和 Cordis 树只显示 Host 与嵌入它的页面所对应的 Client；打印的 `devtools://` 链接仍显示全部 Client。

### 添加开发者工具标签页

Inspector 是唯一的 root 作用域 `shell.bottom` 占用者。其 Client 入口导出 `DEVTOOLS_TAB_SLOT`、`DevtoolsTabSlot` 与 `DevtoolsTabProps` 类型，以及 Inspector 声明的 root 作用域列表 slot `devtools.bottom.tab` 对应的 `SlotMap` 行。导入 Client 声明以获得注册类型检查，再通过 `ctx.slots.inject` 贡献：

```ts ignore-check
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-experimental-inspector/client'
import type { DevtoolsTabProps } from '@deepseek-ai/dsh-experimental-inspector/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DEVTOOLS_TAB_SLOT } from '@deepseek-ai/dsh-experimental-inspector/client'
import { NS, dictionaries } from './locales.ts'
import { SlotsView } from './SlotsView.tsx'

type SlotsViewProps = DevtoolsTabProps & PropsLocale<typeof NS>

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, dictionaries))
  const t = ctx.locale.bind(NS)
  ctx.slots.inject(DEVTOOLS_TAB_SLOT, () => ctx.slots.register({
    name: DEVTOOLS_TAB_SLOT,
    id: 'slots',
    label: () => t('tab.title'),
    locale: NS,
    inject: () => ({}),
  }, SlotsView))
}
```

每个条目需要唯一 `id`；`order` 遵循 slot 记录的列表顺序。`label` thunk 在每次渲染时重新解析，因此切换当前语言会更新标签页栏。只有当前激活的贡献标签页会挂载组件。贡献标签页渲染失败时，slot 条目边界会上报错误；面板保持标签页栏可用，保留该标签页的选中状态，并显示带重试的本地化提示。重试会重建面板条目，使贡献重新挂载，同时保留选中的标签页。面板宿主本身渲染失败时，会在面板根节点显示本地化提示，其重试同样重建面板条目并重置面板的本地高度。

Host 在相对于应用根目录的 `inspector/devtools/devtools_app.html` 路径提供镜像后的 DevTools 前端，要求 WebServer 准入及 owner Peer。`inspector/devtools` 前缀重定向到该入口；GET 和 HEAD 提供文件，缺失资源返回 404，其他方法返回 405。其 `cdp` WebSocket 路由在打开上游连接前要求 owner Peer，只转发到当前 Inspector 的 Worker page target。底部面板将已声明的页面 `clientSourceId` 传给入口及自动 WebSocket 端点，重连时继续选择同一逻辑 Client。没有选择参数时包含全部 Client；指定 Client 不在线时保留 Host；空值或重复参数以 400 拒绝升级。显式 `ws` 或 `wss` query 参数覆盖自动端点及其选择范围。

构建使用官方 `chrome-devtools-frontend@1.0.1638082` TypeScript 源码及根 workspace 固定的 [Vite 依赖](../../../package.json)。该 npm 快照是 Chromium 150 发布分支的祖先，不是其后续稳定版的逐字节副本。[源码配置](scripts/devtools/source.ts)与包清单共同固定版本。普通 npm 安装提供源码和工具链；构建不需要 appspot、下载或启动浏览器，也不需要提取 PAK。workspace 安装和发布包安装都不运行 DevTools 下载 hook。

[分发构建](scripts/build-devtools.ts)将 ESM 入口、共享 chunk、显式 Worker、注入脚本与运行时资源输出到 `lib/devtools`，保留原始模块相对资源 URL，包括部署子路径。CSS 文本模块、图片变量和最小英文 locale 常量替代 GN 生成输入，不修改 npm 源码。前端直接使用上游模块内的英文 UIStrings，不包含翻译文件或词条生成器，其他语言偏好回退英文。所有上游面板均保留，包括 Lighthouse。Memory 带有解析 Worker，Performance 记录 Host CPU。发布包包含构建资源、完整性清单和 Chromium license，不包含构建用 npm 源码或 Vite 依赖。

前端在构建时选择浏览器运行时适配器、排除 Node 专用传输，不使用 import map。同源连接 bootstrap 和采样加载器先于应用入口执行；带 `dshProfile` 打开的页面不建立实时连接。底部面板添加 `disableLocaleInfoBar=true`，bootstrap 设置 DevTools 自己的 `disable-locale-info-bar` 偏好，不改变语言。升级前端时，需要一起调整 npm 版本和源码配置，然后重跑面板和 Worker 检查；不兼容的源码变动会使构建失败。

<a id="runtime-layout"></a>
## 运行时布局

Worker 不访问实时 Cordis 对象；共享 Host/Client collector 会在传输前把它们投影成已验证快照。Cordis 负责插件组合、注册 `ctx.inspector`、注入 bootstrap 和 dispose（资源释放）。后加载的 Client 通过已鉴权的 Host 路由获取 bootstrap。Host 在启动 Worker 之前注册该路由，请求会等到 Worker 就绪后返回 bootstrap，启动失败时返回 `503`；即使启动期间发生垃圾回收，请求中止时也立即停止等待。当前平台无法运行 Worker 并报告 Node 的 `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` 时（例如浏览器预览的 Worker host），Host 记录一条警告，插件仍照常启动，只保留该路由并返回 `503`，不提供 `ctx.inspector`、DevTools 路由、bootstrap 注入或 `devtools://` URL；其他任何启动错误仍使插件启动失败。初始注入与主动获取两条路径中，bootstrap 传输或 source 建立失败均记录警告并保留连接重置后的重试；bootstrap 数据非法或服务注册失败则使启动失败。替换 source 会等待旧服务消费者清理完成，再申请新 source；卸载已激活插件会取消其未完成的 bootstrap 刷新。

Host 插件启动 Worker 并连接专用 `MessagePort`。启动之后，Host 只向 Worker 发送两种控制消息：替换卡顿限制，以及关闭。Client 使用注入或主动获取的浏览器 source 参数，直接向 Worker 打开带鉴权的 WebSocket，不接收 DevTools URL。Chrome DevTools 连接 Worker 的 CDP WebSocket。每条 DevTools 连接在 Worker 中独占一个连接 Host 主线程的 `node:inspector.Session`，因此 Host JavaScript 暂停时仍可调试 Host。

源码树遵循这些执行环境：`client/` 与 `host/` 提供镜像的适配器 entry path，`worker/` 只包含 Worker thread orchestration 与 Chrome protocol 状态，`shared/` 包含与环境无关的 Cordis 和 network model、规范化 realm 后端接口及内部 bridge protocol。Worker 侧 Client 与 Host 适配器镜像放在 `worker/realms/` 下；其中的 Client 适配器仍然在 Worker 中执行。

Host 与 Client producer 发送内部观测记录，不发送 CDP 消息。记录包含 source generation、sequence、source 时钟时间、topic 和 JSON payload。Worker 验证每个进程或网络帧，独占 source 状态与保留历史，并把已识别 topic 转换成标准 CDP domain。

Client source 声明类型化 Runtime、Console 和只读 Sources 能力。`Runtime.enable` 只发布默认 Host execution context，并为此 DevTools 连接范围内的每个已连接 Client 发布一个 synthetic context；不列出 Node internal 和额外 VM context。选择 Client context 后，求值、属性读取、函数调用、Promise await 和对象释放都会路由到该浏览器 realm。Client Console argument 使用同一份会话本地 object table；`Debugger.enable` 发布构建后的 `lib/client.js` catalog，`Debugger.getScriptSource` 读取有界 content chunk。Source map 地址来自已加载脚本末尾的 `sourceMappingURL`，保留 combo URL 和部署前缀。Client script 断点、step 和 call frame 仍不支持；target-wide pause 与 resume 只控制 Host debugger。

Client 在 `pagehide` 时同步关闭 source，缓存页面恢复并收到 `pageshow` 后，使用同一逻辑身份重新连接。仍然存活的页面切到后台不会断开。已关闭的 generation 不会在异步操作完成后发布执行上下文或 script catalog。

两个插件端运行同一份可在浏览器中安全运行的 Cordis collector。它把可达 Context 与 Fiber 对象转换成有版本的 `CordisTreeSnapshot`；Worker 存储这份与 CDP 无关的表示，并把每个 Host 或 Client source 投影到 Elements 面板。

<a id="configuration"></a>
## 配置

Host 插件注入 `webServer` 和 `connection`，接受以下字段：

| 字段 | 默认值 | 即时生效 | 含义 |
|---|---:|:---:|---|
| `host` | `127.0.0.1` | 否 | Worker endpoint 监听地址；只接受 loopback |
| `port` | `9230` | 否 | Worker endpoint 起始端口；端口占用时向上递增，`0` 表示由操作系统分配 |
| `clientOrigins` | `[]` | 否 | `/ingest` 额外接受的精确浏览器 origin；loopback origin 始终允许 |
| `captureFetch` | `true` | 是 | 包装 `globalThis.fetch` 并发布之后的每次调用 |
| `maxRequestBodyBytes` | 8 MiB | 否 | 每次请求保留的 request body 前缀 |
| `maxResponseBodyBytes` | 32 MiB | 否 | 每次请求保留的 response body 前缀 |
| `maxBodyChunkBytes` | 48 KiB | 否 | base64 编码前一条 body 记录携带的原始字节数 |
| `maxJournalBytes` | 256 MiB | 否 | Worker 保留的请求与响应 body 总字节数 |
| `maxRetainedRequests` | `2000` | 否 | Worker 保留的进行中与已完成请求总数 |
| `maxSourceFrameBytes` | 128 KiB | 否 | 编码后的 source frame 上限；小于 5121 字节时加载失败，因为容纳不下 Cordis 树快照 |
| `maxSourceRecordsPerFrame` | `128` | 否 | 每个 source batch 的记录数 |
| `maxQueuedRecords` | `2048` | 否 | 每个 producer 等待发送的记录数 |
| `maxQueuedBytes` | 16 MiB | 否 | 每个 producer 等待发送的编码字节数 |
| `startupTimeoutMs` | 10 秒 | 否 | Worker ready 截止时间 |
| `stopTimeoutMs` | 5 秒 | 否 | 强制终止前的 Worker 优雅关闭期限 |
| `clientReconnectBaseMs` | 250 ms | 否 | Client 首次重连退避上限 |
| `clientReconnectMaxMs` | 5 秒 | 否 | Client 最大重连退避上限 |
| `clientRuntimeTimeoutMs` | 30 秒 | 否 | 一次 Worker 到 Client Runtime 或 Sources 命令的截止时间 |
| `queryTimeoutMs` | 10 秒 | 否 | 一次非 CDP 语义查询的截止时间 |
| `maxClientRuntimeObjects` | `10000` | 否 | 每条 DevTools 连接保留的 Client 实时对象 handle 数 |
| `maxClientRuntimeProperties` | `2000` | 否 | 单次 Client 对象检查返回的属性描述符数 |
| `maxClientSourceBytes` | 8 MiB | 否 | 单个 Client script 或 source map 允许读取的最大编码字节数 |
| `maxCordisNodes` | `2048` | 否 | 一个 realm 快照截断前允许的 Context 与 Fiber 节点数 |
| `maxDisconnectedCordisTrees` | `8` | 否 | 作为非实时快照保留的最近断联 realm 树数量 |
| `profileStalls` | `true` | 是 | 持续滚动采集 Host 主线程 CPU profile，并保留覆盖每次卡顿的 profile |
| `stallThresholdMs` | 200 ms | 是 | 计为卡顿的 Host 心跳间隔 |
| `stallHeartbeatIntervalMs` | 50 ms | 是 | Host 心跳与 Worker 轮询间隔；须小于 `stallThresholdMs`。时长短于 `stallThresholdMs` 与该间隔之和的卡顿可能不被采样，报告的持续时长最多可比卡顿时长多出两个间隔 |
| `stallSamplingIntervalUs` | 5000 µs | 否 | 卡顿 profile 的 V8 采样间隔 |
| `stallWindowMs` | 10 秒 | 是 | 无卡顿时 profile 重启前的时长 |
| `stallMaxCaptureMs` | 10 秒 | 是 | 持续中的卡顿被采样时的卡顿时长 |
| `maxStallProfiles` | `20` | 是 | Worker 保留的采样数量，最多 20 |
| `traceSkill` | `true` | 是 | 存在 skill 注册表时注册 `inspector-trace` skill |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-experimental-inspector)是全部已接受字段及其声明的详尽来源。

标为**即时生效**的字段声明为 `.volatile()`：无论来自[插件页](#plugins-page-configuration)还是配置文件，修改都会应用到运行中的 Inspector，不重启 Worker，也不重新挂载插件。其余字段在 Worker 启动时就固定在 Worker 和 Client bootstrap 中，修改其中任何一个都会重启 Inspector。`stallSamplingIntervalUs` 不能即时生效，因为 V8 拒绝在 profile 录制期间修改采样间隔，而滚动 profile 始终在录制。

Host 按到达顺序应用即时修改，并且分别应用 fetch 采集、卡顿限制和 trace skill：其中一项失败会被记录，不会跳过其余各项。插件运行期间，`stallHeartbeatIntervalMs` 不小于 `stallThresholdMs` 的候选配置会在应用之前被拒绝，错误为 code 是 `INSPECTOR_INVALID_CONFIG` 的 `InspectorError`：设置写入失败且不会保存；对于配置文件的修改，Loader 记录该错误并保留运行中的值。这样的文件仍会让 Inspector 下次启动以同样的错误失败。Config 校验同样会拒绝大于 20 的 `maxStallProfiles`。

Worker 监听后，Host 会记录一个 `devtools://` URL。同一个 Worker 提供 `/json`、`/json/list`、`/json/version`、`/devtools/page/<id>` target WebSocket 和 `/ingest` Client source。

<a id="plugins-page-configuration"></a>
## 插件页中的配置

Host 提供 profile entry `experimental-inspector` 的表单期间，Client 端在插件页的 `plugins.row.config` slot 中注册组合包行 `experimental-inspector` 的配置，key 为 `@deepseek-ai/dsh-experimental-inspector-profile#experimental-inspector`。开发者工具组合包页面上的这一行随之出现打开该页的**配置**控件；设置中不列出该页。该页需要 `slots`、`locale` 和 `configForms` 服务，并作为独立 chunk 加载；它不需要已连接的 Worker。存在 Settings 服务时，Host 插件向其注册 `configure({ auto: false })`，因为该页取代了自动生成的页面。

该页把八个即时生效字段分为**网络**（`captureFetch`）和**卡顿采集**（`profileStalls`、五个整数限制和 `traceSkill`）两组。修改先暂存：**保存** 通过一次带 revision 校验的 mutation 写入全部修改，离开页面会丢弃未保存的修改。数字字段会显示是否存在已保存的覆盖值，并提供 **恢复默认**；留空的字段保存时等同于恢复默认。小于 1 的数字和大于 20 的 `maxStallProfiles` 会被标为无效；心跳间隔不小于卡顿阈值时，这两个字段都会被标为无效；只要暂存了其中任何一项，**保存** 就不可用。

<a id="observation-api"></a>
## 观测 API

两个插件端都提供同一个服务：

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { InspectorJsonValue } from '@deepseek-ai/dsh-experimental-inspector'

declare const ctx: Context
declare const topic: string
declare const jsonPayload: InspectorJsonValue

ctx.inspector.publish(topic, jsonPayload)
await ctx.inspector.cordis.getTree()
```

发布操作先验证无损 JSON，再调度发送，不等待 Worker。每个 source 的队列都有上限；溢出表现为 sequence gap，绝不延迟被观察的应用操作。`cordis.getTree()` 读取 Worker 最新的 detached semantic 快照，不创建 CDP 会话，也不启用 Runtime、Debugger 或 Sources。

<a id="cordis-tree-inspection"></a>
## Cordis 树检查

Elements document 包含固定的 `<host>` 与 `<clients>` 容器。`<host>` 包含 Host root Context；`<clients>` 为每个 Client source 包含一个 `<client>`，每个 `<client>` 再包含该 realm 的根 Context。Cordis root Fiber 不显示。移除 Cordis 服务调用的 `shadow` 包装层后，其他 Fiber 都是 `fiber.parent` 的子节点，并包含唯一一个表示 `fiber.ctx` 的 Context 子节点；Fiber 只携带 `uid="<Cordis Fiber.id>"`，Context element 不携带 attribute。只有 Context 的 `extend()`、`isolate()` 与 `intercept()` 层仍然是直接 Context 后代。

Host 与 Client 发布同一种嵌套 `CordisTreeSnapshot` 类型。Context 与 Fiber 节点携带用于 realm-local 对象查询的不透明 object 句柄；Fiber 节点还将 `fiber.id` 存入快照的 `uid` 字段。Worker 把这些 realm 快照组合成一棵 `{ host, clients }` inspection tree。Worker 按 source generation 分配 `BackendNodeId`；每条 DevTools 连接分配自己的 `NodeId`；`DOM.resolveNode` 请求所属 Host 或 Client Runtime 生成连接本地 `RemoteObjectId`。`DOM.requestNode` 把该 object id 映射回同一个 Elements 节点。`ctx.inspector.cordis.getTree()` 与 `DSHInspector.getCordisTree` 读取不含 routing 句柄或 CDP id 的 detached 消费方无关 tree。

节点按 DevTools 连接做深度受限下发：调用方省略 `depth` 时 `DOM.getDocument` 提供三层 document，被扣留的层级通过 `childNodeCount` 声明数量，展开时经 `DOM.requestChildNodes` 获取（`depth: -1` 取整棵子树）。重复展开只补发缺失的子节点列表，保留已有前端节点对象和已加载的深层后代。经 `DOM.performSearch`、`DOM.requestNode` 或 `DOM.pushNodesByBackendIdsToFrontend` 流出的 NodeId 会先把尚未下发的祖先层级以 `DOM.setChildNodes` 事件推送出去。

source 仍发布完整 snapshot，Worker 在通知 DevTools 前按稳定的 backend node identity 比较差异。无变化的 snapshot 不发送 DOM 事件。已知节点尚未下发的子节点列表有变化时，只发送 `DOM.childNodeCountUpdated`；展开时再获取完整的当前子节点列表。已下发的子节点列表接收节点级插入和移除事件，插入节点的载荷扣留其子树，兄弟节点重排只替换对应 parent 的 children。attribute 变化只发给已下发的节点。重新获取 document 会替换其已下发深度；`DOM.describeNode` 不会将节点挂入前端树。现有 `NodeId` 与未受影响的 Elements 展开状态保持稳定。

Client 断联时，其 Console execution context 与 live object id 会立即销毁，该项随即从 Console 上下文选择器中移除。启用断联树保留后，Elements 保留最后一棵树，并在其 `<client>` 元素上添加布尔属性 `disconnected`。重连会沿用逻辑 source id，为新的 transport generation 创建新的 synthetic CDP context id，并在完整 snapshot 替换旧树时移除该属性。属性变化通过增量事件到达，不需要刷新 DevTools。Client 把逻辑 id 保存在 `sessionStorage` 中，并通过 Web Locks 在页面存活期间独占该 id，因此刷新会复用 id，而复制出的另一个 live tab 会取得新 id。Worker 最多保留 `maxDisconnectedCordisTrees` 棵此类 snapshot；设为零会立即移除。

<a id="host-fetch-capture"></a>
## Host fetch 采集

fetch 采集默认开启，记录完整 URL、全部请求与响应 headers、请求体、响应体、状态、时间、错误和取消。它不脱敏 credential、Cookie、query value 或 payload。body 采集读取 clone；原始 fetch resolve 后，调用方立即拿到原始 Response。

配置的 body 上限限制保留量，而不选择字段：采集保留前缀并标记 truncated。`Network.getRequestPostData` 与 `Network.getResponseBody` 读取 Worker 保留的字节。`Network.streamResourceContent` 返回已缓冲的前缀，并仅为发起调用的 DevTools 连接把后续 response 字节附加到 `Network.dataReceived`，以驱动实时 Response 与 EventStream 视图。直接调用 Undici Client/Dispatcher，以及插件激活前保存的 fetch 引用，不在观察范围内。

开启 `captureFetch` 会在运行中的 Inspector 上安装 observer，关闭则恢复之前的 `globalThis.fetch`；Worker 已保留的请求仍可读取。保存了被观察的 `fetch` 引用的调用方（例如采集开启期间构造的 SDK）此后会直接调用之前的 `fetch` 且不被观察，重新开启采集后也是如此。采集停止时仍在进行中的 fetch 会原样返回给调用方；仍在读取的 body 保留已采集的字节，并以一条采集错误结束。

response headers 到达后，调用方 abort 可能会终止 observer clone；已采集的字节仍可通过 `Network.getResponseBody` 读取，采集 metadata 记录错误与截断，并且 CDP 因 fetch 已返回 Response 而发送 `Network.loadingFinished`。response headers 到达前发生的 fetch rejection 会发送 `Network.loadingFailed`，其中 abort 对应 `canceled: true`。

<a id="host-stall-capture"></a>
## Host 卡顿采样

开启 `profileStalls` 时，Host 主线程每隔 `stallHeartbeatIntervalMs` 向共享内存写入一次 `process.hrtime.bigint()` 心跳。Worker 以 `stallSamplingIntervalUs` 采样间隔持续运行主线程的 V8 console profile，并每隔 `stallWindowMs` 重启一次。心跳间隔超过 `stallThresholdMs` 时，Worker 在心跳恢复时结束当前 profile，或在间隔达到 `stallMaxCaptureMs` 时结束一次，并将其保留为一条采样。Host 调试器暂停期间的间隔、Worker 自身也未运行的间隔（如系统睡眠）以及重启 profile 所用的时间都不产生采样；在调试器暂停之外，重启时等待主线程超过 `stallThresholdMs` 的情况本身会保留为该次卡顿的采样。调试器暂停期间以及长卡顿已采样之后，profile 仍每隔 `stallWindowMs` 重启一次，正在运行的 profile 因此保持有界。Worker 保留最近 `maxStallProfiles` 条采样；重启 Inspector 会清空这些采样，采样 id 从 1 重新开始。

除 `stallSamplingIntervalUs` 外的卡顿字段都会应用到运行中的 profiler。Host 把完整的限制发给 Worker，并在间隔变化时重启自己的心跳定时器。Worker 在两次观测之间采用新的时间限制和轮询间隔：正在进行的观测或 profile 重启沿用开始时的限制，之后的观测按新限制判断已在进行中的心跳间隔或 profile 窗口。已保留的采样不受影响。调低 `maxStallProfiles` 会立即淘汰超出新上限的最旧采样，并发布剩余的元数据。关闭 `profileStalls` 会停止 Host 心跳和 Worker 的 profiler，并丢弃已保留的采样；重新开启会启动新的 profiler，其采样 id 从 1 重新开始。profiling 关闭期间，DevTools Console 连接和 `ctx.inspector.stalls` 订阅者保持订阅，并会收到下一个 profiler 的采样。

每条采样会在所有启用了 `Log` domain 的 DevTools Console 中公告，包括该 Console 连接前已保留的采样。公告链接指向 Host 的 `inspector/devtools/devtools_app.html?panel=timeline&dshProfile=<url>` 入口，该入口会把采样载入 Performance 面板，且不连接实时调试目标；在任何浏览器 Client 连接之前，链接指向 Worker 源上的原始 profile。Host 在 `inspector/stall-profiles/<id>.cpuprofile` 提供每条采样，要求 WebServer 准入及 owner Peer，并从 Worker 流式转发，不经过 fetch 采集。所有生成的链接都带 `?at=<capturedAt>`，因此 Inspector 重启前发出的链接返回 404，而不是同 id 的另一条采样。未知 id 返回 404，GET 和 HEAD 以外的方法返回 405，Worker 不可达时返回 502。`dshProfile` 加载器只接受同源的采样 URL；已不再保留的 id 会显示提示，而不是空白时间线。

Web Client 在距窗口右边缘 16px 处添加一个悬浮按钮，该按钮在被移动之前位于窗口右下角。拖动该按钮可上下移动它，范围从会话标题栏的高度到窗口下边缘，两端各留 16px 边距。按钮位置以其在该范围内的比例保存在浏览器本地存储中，刷新后仍保留，因此窗口高度变化时按钮保持相同的比例。其角标统计本标签页尚未列出过的已保留采样；已查看集合在同一标签页刷新后保留，id 被复用但采样时间不同的采样视为新采样。菜单按从新到旧列出采样的本地时间和持续时长，较早日期的采样会在时间前显示日期。选择其中一条会打开底部 NodeJS 诊断面板，并把该采样载入其 Performance 面板；菜单中的 **打开 NodeJS 诊断** 一行只打开面板，不载入采样。

`ctx.inspector.stalls.list()` 按从旧到新返回已保留采样的元数据，`ctx.inspector.stalls.subscribe(listener)` 传递缓存列表及之后的每次变化；两者都不携带 CPU 采样数据。

开启 `traceSkill` 且 profile 提供 skill 注册表时，Host 插件注册内置的 [`inspector-trace` skill](skills/inspector-trace/SKILL.md)；关闭 `traceSkill` 会把它从注册表中移除，重新开启会再次注册。其辅助脚本 `scripts/captures.mjs` 从 Worker 的 DevTools `Log` 回放中列出已保留采样，并从 Worker 源把单个 profile 保存为新的本地文件。

<a id="security"></a>
## 安全

Client 选择只限制一条 DevTools 连接的 realm session、DOM 投影和诊断查询，不停止采集，也不改变共享观测 API。它是显示筛选，不是授权机制：可信调试用户可以打开不带筛选的连接，Host 求值仍拥有原有权限。

CDP target 通过 `Runtime.evaluate` 提供 Host 和已连接 Client realm 中的任意代码执行能力，Host Debugger 操作还会提供额外控制，完整 fetch 采集也包含敏感信息。因此 Worker 只接受 `127.0.0.1` 监听地址。Client ingest 还要求 Host 注入的随机 WebSocket subprotocol token；除非配置明确允许，否则拒绝非 loopback origin。CDP socket 本身不携带 token，loopback 监听是它唯一的访问控制。

<a id="model-experience"></a>
## 模型体验

通过 `dsh-tool-skill` 间接呈现，由其渲染 `inspector-trace` 目录项与指令正文；Inspector 本身不增加面向模型的输入。

#### KV Cache 影响

开启 `traceSkill` 且有 skill 注册表时，加载本插件会增加一个目录项；加载该 skill 时，其正文进入既有 skill 工具的插入位置。插件运行期间切换 `traceSkill` 会为之后的请求增加或移除该目录项。本插件不另增提示词分区。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **Memory 和 Performance 检查 Host** — Memory 抓取 Host 堆快照，Performance 记录 Host CPU 采样。Client Runtime context 不提供浏览器堆快照或渲染轨迹。
- **同源转发运行在 Host 主线程** — 暂停 Host JavaScript 也会暂停转发。断点调试和恢复执行应使用启动时打印的 Worker 直连 DevTools 端点。
- **Client active debugging 不受支持**——Console event、Runtime 求值、RemoteObject 访问和只读 `lib/client.js` Sources 可用。Client script debugger request 返回明确的 unsupported error；target-wide pause 与 resume 只控制 Host。
- **Client Sources 只暴露 Inspector bundle**——本包不收录页面中的其他 script。
- **Client 求值使用页面 JavaScript**——页面 Content Security Policy 可能阻止动态求值；synthetic context 不提供 DevTools command-line helper 或原生 REPL 声明语义。
- **Client 身份仲裁依赖 Web Locks**——缺少该 API 的浏览器仍会通过 `sessionStorage` 保持重连与刷新身份，但无法区分从同一存储状态复制出的两个同时存活 tab。
- **fetch 拦截范围是 `globalThis.fetch`**——直接调用 Undici API、激活前保存的 fetch 引用，以及从已停止的 observer 保存下来的引用都不会被观察。
- **body clone 有运行成本**——完整采集会 tee 请求与响应流，直至达到配置上限，可能增加内存与 I/O 压力。保留 body 的上限不包含流 tee 内部的缓冲，包括来源提供的超大 chunk，或为读取较慢的应用分支排队的数据。
- **重启后的 Worker 需要重新连接**——Host 插件重新加载后，每个打开的页面会在下一次传输关闭时重新读取 bootstrap 并连接到新 Worker。切换到新 Worker 会关闭已打开的底部面板，下次打开时加载新的前端。
- **不自动重启 Worker**——Worker 意外退出会使当前 Inspector 实例失败；生命周期恢复留待后续改动。
- **卡顿采样有持续开销**——主线程以 `stallSamplingIntervalUs` 持续采样，并每隔 `stallWindowMs` 序列化一次 profile。V8 还会在每个已启用 Profiler 的 DevTools 会话中执行每次轮换的 `console.profile` 和 `console.profileEnd`；每个会话都会序列化并丢弃该 profile。
- **一次采样错误会停止卡顿采样**——Worker 记录一次错误，采样列表保持为空，直到 `profileStalls` 关闭后重新开启，或 Inspector 重启；profiling 无法启动时，Inspector 的其余功能照常运行。其他会话提前结束轮换 profile（如无标题的 `console.profileEnd()`）时，Worker 在下一次观测时重启它，并且不为重启前已开始的卡顿记录采样；主线程应答后 10 秒内仍未结束的 profile 会丢弃该次采样。
- **即时修改的卡顿限制分别到达 Host 定时器和 Worker**——Host 发出新限制后立即改变心跳节奏，因此尚未处理该消息的 Worker 会按之前的阈值判断这期间的心跳间隔。
- **配置页只对应一个组合包行**——该页以开发者工具组合包的 `experimental-inspector` 行为 key，编辑同名的 profile entry。通过其他组合包或以其他 id 挂载本插件的 profile 没有配置页；其即时生效字段仍可通过配置文件修改。
- **保存开关总会写入覆盖值**——该页不为三个开关提供恢复默认；要重新继承组合包的值，请从 profile patch 中删除该字段。
- **Console 链接假定应用挂载在根路径**——DevTools Console 中的采样链接使用最近连接的浏览器 Client 的源，不含其 base path。底部面板加载相对文档的前端，由它相对自身解析采样。
- **只有指针可以移动悬浮按钮**——键盘无法移动它；它只能沿窗口右边缘上下移动。
- **Performance 忙碌时可能忽略采样请求**——Performance 面板在录制或加载其他 trace 时会忽略新的加载，且不显示提示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
