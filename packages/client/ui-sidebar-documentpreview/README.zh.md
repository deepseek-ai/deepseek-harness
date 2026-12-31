---
description: "右侧 Sidebar 的文档预览：共享文件加载与控件，可选 Markdown、代码、图片、PDF、Office 和 HTML 渲染器，普通文本使用代码查看器，并支持原地编辑代码和普通文本。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar-documentpreview

[English](README.md) | 中文

## 概述

在右侧 Sidebar 预览文件、切换已注册的渲染器，并原地编辑 UTF-8 代码和文本文件。Markdown 和代码支持分页文本；PDF、HTML、常见图片和表格接收完整字节；普通文本和未知扩展名的文本文件使用代码查看器。Word 与 PowerPoint 文档在本地转换为 PDF；表格在浏览器内打开。tab 提供文件状态、渲染器选择、换行以及自动或手动重新载入。插件可在头部和不支持预览的空态中添加本地打开控件。

## 目录

- [注册了什么](#what-it-registers)
- [地址](#addresses)
- [怎么读](#how-it-reads)
- [编辑](#editing)
- [Excel 预览](#excel-preview)
- [Office 预览](#office-preview)
- [导航](#navigation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="what-it-registers"></a>
## 注册了什么

压缩摘要标签显示所选聊天行提供的 Markdown。切换会话时保留标签，刷新页面后标签关闭，从原行重新打开即可再次读取对应事件。

图片拖放回调通过图片入口的注入接口从 [ui-file-drag](../ui-file-drag/README.zh.md) 获取。

- **类型** —— `ctx.sidebarRightTabs.register(...)`，id 为 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`（这个实现在 tab 系统中的身份，也是其正文注册所用的键），kind `text`，匹配完整文件资源地址的 pattern，档位 `fallback`。`canOpen` 只接受 Session 地址，其中路径可为相对或绝对路径；不认领裸 `absolute` 地址。在 `extension` 或 `builtin` 档以更窄 pattern（比如 `*.png`）注册的类型接走那些地址；其他受支持文件落到这里。完整地址标识 tab，因此不同主机或不同 Session 中的同一路径会打开各自的 tab。标题只显示解码后的文件名，不含主机查询参数。keyed slot `sidebar.right.pane.tab.title` 会在标题前放置按扩展名选择的 `FileTypeIcon`。
- **正文** —— keyed slot `sidebar.right.pane.tab`，键为类型的 id。固定头部在可用时显示 Host 的绝对路径，否则显示请求路径；共享的 [`PathLabel`](../ui-primitives/README.zh.md#component-catalog) 弱化目录颜色，以左侧渐隐保留被裁剪路径的尾部字符，并在悬停时展示完整值。有多个受支持的渲染器时才显示下拉菜单。可按文本读取的文件提供「代码」选项。只有一个渲染器时不显示查看器控件。已知的二进制容器后缀没有注册渲染器时，在路径头部下方显示文件类型图标和不支持预览的说明，并且不会发起读取。两个 Session 作用域的 list 子 slot 在文件元数据报出 Host 路径后把当前文件交给其他插件，owner prop 为 `absolutePath`：`sidebar.right.tab.document.actions` 在每个显示头部的状态里渲染在头部自有控件之后、导航栏开关之前，位置在各状态间相同，因此状态切换时不会重新挂载；`sidebar.right.tab.document.unpreviewable` 渲染在不支持预览的空态里，以及可读但本预览无法渲染的文件（`not-text`、`too-large`）的空态里，占据原本放重试的位置；载体或未分类的读取失败仍保留重试，不存在或非普通文件的路径只给说明；属于本会话工作区的目录例外：该 `files` 页已注册时，预览把它交给 [`ui-sidebar-files`](../ui-sidebar-files/README.zh.md) 的这个页：`tab.actions.openTab('files', { params: { path }, replaceTab: true })` 让该页顶替本 tab 的位置并定位到该目录，若该页原本已打开则只聚焦它，本 tab 随即关闭；该页无法接下的目录保留上面的说明。两者已发布的占位者都是 [`ui-open-in-app`](../ui-open-in-app/README.zh.md)。预览直接渲染 [`ui-sidebar-files`](../ui-sidebar-files/README.zh.md#the-navigator) 的 Session 作用域 Factory：`sidebar.files.navigator` 位于内容行的正文之后（导航栏铺满该行时，该行隐藏正文），传入 `{ useTabInfo, page: false, onOpen }`，其中 `onOpen(address)` 在没有未保存的文本后调用 `tab.actions.openResource(address, { replaceTab: true })`；`sidebar.files.navigator.toggle` 位于头部末端，传入 `{ useTabInfo }`。两者在停靠与浮动分栏中从加载到完成保持挂载；未注册的 Factory 不绘制内容。导航栏在内容行的定位框与层叠上下文内决定宽度，让正文变窄或覆盖正文，不遮挡浮窗缩放手柄。自行处理 Escape 的渲染器浮层需调用 `preventDefault()`，避免同时关闭导航栏。仅当所选渲染器声明 `wrap: true` 时显示换行开关；图标表示点击后切换到的模式，该偏好按 tab 保存，初始开启。重新载入仍在此头部，不放入 Sidebar 的 tab 条。自动刷新默认开启；独立开关暂时隐藏，状态、文案、样式与切换逻辑保留。正文贴合格的每条边，各渲染器自行提供内容留白，并可拥有内部滚动区。这与文件树右侧预留 2px 滚动条间距的布局有意不同：Preview 使用格的完整宽度，使贴边 HTML 与代码滚动区终止于格的边缘。
- **共享加载与视图状态**，会话作用域、按 tab id 分桶。store 持有累计页或完整字节、读取与观察版本、待处理 Resource 变化、自动刷新状态、编辑状态、加载/失败状态、渲染器选择、滚动位置、换行和已响应的导航 revision。普通 inject face 调用 Remote 读取，并经声明的 store action 写入。重新载入和加载模式变化会淘汰旧请求；tab 的中止信号清理其状态。
- **失败提示** —— `shell.overlay` 条目 `document-preview.edit-toast`，提示[编辑](#editing)时的载入与保存失败。

文档实现在 `ctx.documentPreviews.register({ id, extensions, binaryExtensions?, priority, title, loading, wrap?, sourceLines? })` 注册元数据，并以相同 `id` 向 keyed、Session 作用域的子 slot `sidebar.right.tab.document` 注册正文。`binaryExtensions` 列出 `extensions` 中不可按文本阅读的后缀，这些后缀不提供「代码」选项。`sourceLines` 声明 `text-pages` 正文为[导航](#navigation)提供源码行锚点。两处注册都由 effect 持有，通过 `ctx.slots.inject` 等待子 slot。正文接收 `resourceAddress`、`content`、`wrap`、`edit`、`scrollportRef`、`addResource`、`setResources` 和标准 `useTabInfo`/`useResource` 钩子。依赖成员由 tab 持有的 `ResourceGroup` 管理；替换依赖始终保留根 Resource。内部滚动元素挂载 `scrollportRef`；虚拟化渲染器还传入第二个参数 `{ revealLine, restoreScroll }`，用于显示指定行和布局完成后恢复滚动位置。卸载时恢复共享正文的滚动职责。注册表保留所有匹配备选：`extension`（默认）优先于 `builtin`，随后按更长的后缀、再按注册顺序排列。所选实现仍可用时，下拉选择保持不变。HTML 和 SVG 也可选择「代码」。没有匹配渲染器的可读文本文件默认用代码查看器打开。

`loading: 'text-pages'` 和 `'bytes-complete'` 使用共享文件读取器。选择 `'renderer'` 时，所选正文在读取任何字节前挂载，并接收 `content: { kind: 'renderer', revision, loaded, failed, reload }`。其注入 face 负责内容加载、错误、store 更新和取消。`loaded(version)` 记录已展示的源版本并结束加载。`failed()` 结束加载但不记录成功版本，使后续文件变化可以重试；已被替换的 revision 所发出的报告会被忽略。`reload()` 增加 revision，正文据此取消并替换当前请求。正文也在卸载和 tab 关闭时取消请求，将已完成内容保留在自己声明的 tab store 中，并在 tab 结束时释放。[Office 预览](#office-preview) 使用此模式，转换后的字节和字体元数据不会进入共享文件 store。

<a id="addresses"></a>
## 地址

tab 使用 `fileAddressFor` 构造的 Session 地址，携带绝对路径与可选的 `?host=<hostId>`。路由在地址及其内容身份中保留 `.` 与 `..` 路径段。`hostFileOf(address)` 仅从地址读取 `sessionId`、可选 `hostId` 和 `path`，不接收外部 Session 参数，也不做主机反查，不借用当前或 Tab Session。图片菜单保留这些坐标。仅在将目录交给文件树时读取 `workingDirectoryHost`，核对 Session、主机和根目录。Host 通过 `workspaceFileScope` 查找 `sessionId` 对应的授权根目录，读取前据此核验 `location.hostId`。任何 UI（包括 Global 组件）都共享同一完整地址的元数据。[Workspace Files README](../../api/workspace-files/README.zh.md) 定义这些规则；渲染器选择不改变导航地址。

全部文本分页加载完成后，Markdown 图片通过已鉴权的 `/api/file` 路由读取绝对文件路径，以及相对于源文档所在目录的路径。相对图片等待 Host 返回文档绝对路径。URL 转义只解码一次；查询参数与片段后缀不计入文件名。HTTP(S) 图片保留原始 URL，加载失败的图片显示 alt 文本。本地图片要求应用基址为 HTTP(S) URL；图片文件不加入自动刷新依赖。

<a id="how-it-reads"></a>
## 怎么读

Web 和桌面端均通过代码工作工具选择 HTML 预览策略。渲染器从插件组装层接收 `interactivePreview`。关闭时，将经 DOMPurify 清理的完整静态文档放入不授予沙箱权限的 iframe：CSP 禁止脚本、外部资源、连接、表单和嵌套框架；所有 `href` 和 `xlink:href` 属性、刷新指令及声明式 Shadow DOM 均在重新解析前被移除。行内样式和 data 图片仍可显示，不读取关联文件。开启时使用下述支持脚本的 Blob 预览。切换模式会卸载之前的框架并中止其待处理关联文件读取。静态预览释放 CSS/JS 的 Resource 订阅，根文件继续监听。其他文档格式保持各自策略。

两种 HTML 模式均将 iframe 初始名称设为 `dsh-sidebar-html-<tab-id>`，供 Desktop 快捷键路由关联目标。这种关联不授予预览访问父文档的权限。

正文通过 `useTabInfo().tab` 读取记录、导航和生命周期。`useResource<'file'>(tab.contentId)` 提供元数据，普通 inject 回调提供内容读取：

- 资源快照仅包含 `status`、`value` 和 `failure`；`value` 是 `WorkspaceFileStat` 元数据。提供方可用后，内容读取无需等待首个元数据帧。观察失败优先于 Preview 的变更提示显示；元数据不可用时保留已加载内容。
- **文本页** —— Markdown 和代码通过 inject 回调调用 `remote.workspaceFiles.read(sessionId, { path, hostId? }, { offset }, signal)`。首次挂载读取第一页；滚动到正文末尾或点击 **加载更多** 会读取下一页，直到 `eof`。owner 以 `{ kind: 'text', text, pages, eof }` 提供累计前缀，包含源码偏移和行数。Markdown 和代码增量渲染此前缀，不把每页当成独立文档。第一页之后到达的更新版本页会使读取从头开始，避免混合版本。尚无内容时，失败会以文件类型图标、说明和该失败对应的出路（重试、unpreviewable 子 slot，或什么都不给）填满正文；较晚的失败保留已有内容并在其下提供重试。
- **完整字节** —— PDF、HTML、常见图片和表格调用 `remote.workspaceFiles.readBytes(sessionId, { path, hostId? }, {}, signal)`。二进制 Remote 直接返回 `data: Blob`，供 `{ kind: 'bytes', data }` 使用。Host 的 `maxFileBytes` 上限拒绝超大文件，不截断。PDF.js 接管从 Blob 读取的独立缓冲区。表格 Worker 自行读取 Blob。字节仅保存在临时视图状态中，绝不进入持久布局或 Session JSONL。加载模式变化会淘汰先前结果。
- **重新载入** —— 手动重新载入仅让当前 Preview tab 通过自己的 Remote 回调重读，保留滚动偏好并淘汰旧请求。`ResourceGroup` 成员变化后，自动刷新使用相同回调。每个 tab 记忆自己的滚动偏移；新内容到达时，若记忆偏移在当前位置之下，视图移到该偏移，文本预览会继续读取后续页，直到该偏移可达或文件结束。内容短于记忆偏移时，停在内容末尾的滚动事件属于布局夹紧，不改写记忆偏移，因此文件变短后再变长仍会回到该位置。记忆的是像素距离，前文变化导致段落移动时不跟随段落。各成员首次元数据仅建立基线，不触发重新载入或首读版本对账；后续在读取期间收到的变化仍会留待下一次刷新。读取既不刷新共享元数据，也不清除其它 tab 的提示。

开启代码工作工具时，HTML 以贴合正文四边的 Blob iframe 运行，沙箱属性严格为 `sandbox="allow-scripts"`，不含 `allow-same-origin`；脚本无法访问父应用的源或文件读取接口。渲染器通过注入的 Remote 回调，加载直接声明的相对 `.js` 经典脚本和 `.css` 样式表；固定安全上限为单个资源 4 MiB、总计 32 MiB、64 个不同资源。Host 代码解析关联路径，带 `baseFile` 的 `readBytes` 返回 Blob。依赖 Resource 在读取返回后加入，使用返回的 `absolutePath`，失败时则使用字符串类型的 `error.details.path`；没有 Host 路径时，Client 不自行猜测。在渲染器内部，base64 仅用于把 iframe 引导载荷嵌入脚本文本。`<base href>` 将依赖解析交给浏览器，HTTPS 资源也由浏览器处理。本地模块 import、CSS `url()`/`@import` 和动态 `fetch` 不使用 Host 文件访问。读取失败、无效 UTF-8 或超出上限都使预览失败，不发布部分资源包。替换或卸载文档会释放其 Blob URL。

PNG、JPEG、GIF、WebP、BMP、ICO 和 SVG 通过 Blob URL 在 `<img>` 静态图片上下文中渲染，带 12px 内边距和圆角。图片默认适应宽度，但不会放大小于面板的内容；100% 使用图片的固有 CSS 像素宽度。图片在任一方向超出视口时，按住鼠标左键拖动可平移，指针显示为抓手或抓取状态。图片完全位于视口内时，拖动会将原文件交给输入框或外部应用；一次手势的模式保持到松开为止。Ctrl+滚轮和触控板捏合沿用共享缩放行为。缩放不会替换 `<img>` 或 Blob URL，因此动画图片会继续播放。位图超过固有尺寸后可能变虚，SVG 则继续使用浏览器的矢量渲染路径。SVG 标记绝不进入应用 DOM 或 iframe，因此其中的脚本无法执行，也无法访问父页面。替换或卸载图片会撤销其 Blob URL。

共享文案来自 `sidebarDocumentPreview`；各内置渲染器拥有自己的本地化标签。PDF 与转换后的 Office 预览在浅色模式下使用冷调浅灰底色，在深色模式下使用哑黑底色，页面带有轻微阴影并保留文档原色。PDF 与图片预览共用浮动控件，提供**适应宽度**、25%、50%、100%、150% 和 200% 选项，并在 25%–400% 固定范围内按 25% 逐级缩放。适应宽度是默认模式并跟随面板尺寸；在 PDF 中选择它则设定一个固定百分比，详见下文。100% 表示 PDF 的 96 DPI 页面尺寸或图片的固有 CSS 像素尺寸。在精细指针设备上，控件初始隐藏；指针进入底部 72 个 CSS 像素时向上滑入，离开 420 ms 后向下退出；控件悬停、键盘焦点、菜单展开和手势进行期间保持显示，无 hover 的设备则始终显示。Chromium 将 macOS 触控板捏合映射到与 Ctrl+滚轮相同的实时指针锚定路径；控件同步显示手势比例，静止后的值在正文重新挂载后继续保留，直至 tab 关闭。HTML 预览不显示缩放控件。

首次读取及渲染器准备（包括 Office 转换）共用居中的 28px ongoing `StateDot`，下方显示本地化状态文字“文档渲染中...”。状态向辅助技术提供相同的名称，并遵循减少动态效果偏好。追加文本页时使用紧凑的行内转圈，同时保留已显示的内容。

仅在挂载 PDF 预览时加载包内的 `client.pdf.js` chunk；启动时的 `client.js` 不包含 PDF.js、Worker 源码和内嵌支持数据。PDF.js 的 `PDFViewer` 纵向排列 PDF 以及由 Word 和 PowerPoint 转换而来的页面。页间距与四周留白均为 12px，文档横向溢出时也保留留白。所有页面使用同一倍率；比面板窄的页面居中显示，比面板宽的页面向右溢出。新打开的 PDF 按首页适应宽度，扣除左右留白后按需缩小，并在读者选定倍率前跟随面板尺寸。选择**适应宽度**时，在该页尺寸已加载的前提下，倍率设为能让面板中线处的页面适应宽度的百分比，文档在中线之前结束时取最后一页；与其他百分比一样，之后保持不变。预览在同一标签页内重新挂载或重新载入时会恢复保存的页码与 PDF 点坐标阅读偏移，重新载入后页数变少则回到新的末页顶部。整份文档无法打开时（包括需要密码、首页加载失败或渲染进程致命错误），预览显示文档级错误与**重试**，点击后会用保留的文件字节重新打开整份 PDF。文档已打开但个别页面加载或渲染失败时，其余页面仍可正常预览，损坏页中央显示警告图标，并在文档工具栏的刷新按钮前显示黄色圆角三角形警告以列出受损页码（Office 转换后的 PDF 通过 `sidebar.right.tab.document.office.pdf.action` 透传）。

等待渲染的页面按预估尺寸显示骨架底色。PDF.js 绘制视口附近的页面，缓存最近渲染的 10 页或可见页数的两倍加一，取较大值。页面被淘汰时，即使含有选区，也会释放位图和文字层。缩放手势期间，PDF.js 缩放已有位图，暂时隐藏文字层。倍率稳定 400 ms 后，按设备分辨率重绘可见内容。选择预设倍率或适应宽度的倍率变化时会立即请求重绘。

PDF.js 在文档外排版文字层，完成后才挂载供用户选择。文字层会随页面单位、旋转角度和面板尺寸变化而对齐。两种主题均使用半透明蓝色选区，画布上的原文保持可见，换行处不高亮。复制时会规范化选中的文字，改变倍率会清除选区。纯图片 PDF 没有可选文字。

**代码** 通过 [`ui-code-viewer`](../ui-code-viewer/README.zh.md) 的 `code.viewer` Component Factory 渲染普通文本和源文件，向其传入累计文本、解码后的文件路径、文档工具栏的自动换行状态、未加载完标记（`!eof`）、[编辑控制器](#editing)、滚动容器与导航回调以及加载失败回调。已有的 profile 仍可指定 `newFilePreview`（默认 `false`），两种取值都使用同一个代码正文。语法高亮、差异行样式、复制、文件内查找与按焦点转发的快捷键均由 [`ui-code-viewer`](../ui-code-viewer/README.zh.md) 负责。页面尚未读到 EOF 时，查看器显示仅搜索已加载内容的提示，并在后续页到达时直接追加而不重置查询和选区。

文档开头的 YAML frontmatter（首行 `---` 开始，以 `---` 或 `...` 结束）在 Markdown 正文上方显示为键值列表。字符串值显示解析后的文本，包括折叠与多行字符串；其他标量、列表、映射与别名保留原始 YAML 写法。无效 YAML 或非映射文档原样显示整个块，没有内容的块不显示。未闭合的块仍按 Markdown 渲染。YAML 解析器位于包内 `client.frontmatter-fields.js` 分块，仅在文档含 frontmatter 时加载；加载期间或加载失败时显示原样块。源文件不会被修改。

<a id="editing"></a>
## 编辑

代码查看器原地编辑 UTF-8 文件，大小受 Host 的 `maxFileBytes` 限制；其他查看器只读。点击**编辑**会读取完整文件，并取代已加载的页。不是 UTF-8 的文件保持只读，**编辑**按钮随之隐藏，直到磁盘上换成另一个版本或读者重新载入文件。编辑模式通过标签页 occurrence 的 [`retain()`](../ui-sidebar-right/README.zh.md#the-tab-domain) 持有该标签页，因此标签页隐藏或切换到其他 Session 时，正文及其 Session 视图保持挂载，从而保留未保存文本、撤销历史、选区和查找面板；只读标签页照常卸载。刷新页面后不会恢复。

**保存**时，通过 `remote.workspaceFiles.writeBytes` 写入整个文件，并附上要替换的版本；文件的 BOM 和换行符保持不变。文件混用两种换行符时，统一为出现较多的一种。

**正在编辑的文件处于四种状态之一**：干净、未保存、保存中、冲突（保存被拒绝后等待确认是否强制保存）。只有干净时才能不经询问直接离开，也才会跟随磁盘更新。保存中优先于其他状态，使正在写入的版本不被当成外部修改，保存途中撤销的改动也会受保护直到保存结束。除干净外的其他状态下，标签页都通过 occurrence 的 [`markDirty()`](../ui-sidebar-right/README.zh.md#the-tab-domain) 标记，chip 上随之显示圆点。

**文件在别处被修改**时，标签页会重新读取文件，隐藏时也一样：编辑模式期间由 inject face 直接订阅文件的元数据。文件的版本也会因为权限、系统添加的属性等元数据而变化，因此只要字节与标签页上次载入或保存的相同，编辑器就保持原样。内容不同时，没有未保存的文本就换成新内容；有未保存的文本则在编辑器工具栏上方显示纯提示卡片（不附带额外按钮），原有的重新载入、退出编辑与**保存** / Mod+S 按钮保持可用。文件被删除时没有内容可以比较，标签页会说明文件不存在。普通保存只替换文本所基于的版本；如果磁盘内容已变或文件已被删除，Host 会拒绝写入并弹出确认框，让用户决定取消或**强制保存**（立即替换磁盘此刻的内容或重新创建文件），只有 [Host 写入](../../api/workspace-files/README.zh.md#known-limitations-and-deferred-work)所需的几毫秒例外。标签页自己写出的版本不触发提示，即使元数据迟到也是如此。读不出来的版本不会自动再次尝试。

**载入或保存失败**时，通过 `shell.overlay` 里的单个 `Toast` 提示一次，标签页隐藏或显示着其他 Session 时也会提示。新的失败会替换正在显示的提示。因文件已变化而被 Host 拒绝的保存则在确认框中询问，不弹 `Toast`。

**输入从不需要等待**保存，也不需要等待因外部修改而触发的重新载入：其间输入的文本仍算未保存。只有进入编辑时的载入，以及读者选择放弃未保存的文本而重新载入时，文本才暂时不能修改。

**离开未保存的文本**前会要求确认：关闭标签页、退出编辑、重新载入、切换查看器，以及在本标签页打开另一个文件。文件已有标签页时直接切换过去，不询问。关闭隐藏的标签页时会先切换到它再询问；只有最近一次操作会询问，因此一次关闭多个标签页时，只在最后一个有未保存文本的标签页中询问，其余有未保存文本的标签页保持打开。浏览器在卸载页面前也会询问，桌面应用退出和重新加载页面时则不询问。一旦没有未保存的文本，例如进行中的保存成功或改动已被撤销，无需回答就会继续原来的操作。文件的位置变成目录时，结束编辑后才显示该目录。

<a id="excel-preview"></a>
## Excel 预览

直接在浏览器中打开 `.xlsx`、`.xls`、`.csv` 和 `.tsv`，支持工作表标签、单元格选择、复制和只读公式栏。XLSX 保留字体、纯色填充、边框、数字格式、富文本、合并单元格、行列尺寸、隐藏行列及工作表，以及冻结标题。XLS 保留已保存的值、公式、数字格式、合并及可用的行列元数据；不支持字体、边框和冻结窗格。工作簿显示已保存的公式结果而不重新计算；缺少的结果保持为空，公式栏旁的紧凑提示会标记显示结果可能不完整或不准确的工作簿。该提示支持悬停查看，也可通过鼠标或触摸点击查看说明。工作簿视图填满预览面板，并随面板尺寸变化自动调整，无需重新加载工作表或选择状态。工作表标签从左侧边缘开始排列；标签溢出时可用触控板横向手势或左右按钮滚动，缩放控件独立占位。表格控件在应用的明暗两种主题下均保持浅色背景和深色文字。触控板的像素位移可同时平移表格的横纵两个方向，包括斜向平移，移动距离跟随手势；冻结标题保持固定。到达工作表边缘后反向移动，仍会保留下一次手势的位移。隐藏选区统计栏及无效的工作表菜单箭头。冻结标题在滚动时保持固定，不显示冻结分隔线和拖拽条。XLSX 和 XLS 在 Web 与 Desktop 中统一使用 Office 入口；CSV/TSV 直接在此视图中打开。Office 负责回退选择及授权字节读取：XLSX/XLS 使用此浏览器表格视图，Word/PowerPoint 使用 PDF。可选的原生 Office 插件通过 `sidebar.right.tab.document.office.native` slot 增强 DOCX/XLSX/PPTX 的预览，其 owner props 包含 `resourceAddress`、`content` 和 `onNativeUnavailable` 回调。未注册原生插件、其他 Office 格式，以及插件报告原生渲染无法打开时，Office 入口自行渲染回退；该报告只对 tab 当前的内容版本有效，因此刷新或源文件变化会重新尝试原生渲染，关闭 tab 时丢弃。已挂载的标签即使隐藏也会加载回退视图。再次显示时复用该修订已加载的视图。浏览器表格预览不调用 Office 转换服务。

XLSX 预览在解析前从内存副本中移除 DrawingML 部件，并忽略工作表的绘图引用。原文件和工作表 XML 保持不变。表格上方的提示列出实际检测到但未展示的图表、图片、形状和条件格式，并建议使用系统应用打开工作簿。未检测到这些内容的文件不显示此提示；公式提示保持独立。

CSV 和 TSV 默认使用表格查看器，选择「代码」可查看源文件。两者分别以逗号和制表符分隔字段，支持引号内分隔符、转义引号、多行字段、空字段和不等长行。首行仍作为数据。值保持为字面字符串，包括前导零、日期、布尔值和类似公式的文本。文本文件支持 UTF-8 或带 BOM 的 UTF-16；无效编码会显示转换提示。引号字段格式错误会使表格预览失败，不会静默丢弃数据。

在同一个 `ui-sidebar-documentpreview` 条目上配置 `excel`。这些限制补充 Host 的完整文件读取限制，但不限制浏览器进程内存或解压分配量。浏览器应用这些限制的方式与 [`office`](#office-preview) 相同。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `excel.maxBytes` | `16777216`（16 MiB） | 最大源文件字节数 |
| `excel.maxCells` | `250000` | 所有工作表矩形区域的最大合计单元格数，包含空单元格 |
| `excel.timeoutMs` | `15000` | 解析 Worker 的最长存活时间，单位毫秒 |

惰性 Excel chunk 打包 FortuneSheet、用于 XLSX 的 ExcelJS、用于 XLS 的 SheetJS CE，以及用于 CSV/TSV 的 PapaParse。包内独立于 React 的适配层将解析结果直接映射为 FortuneSheet 单元格，并复用单元格格式化和初始选区。第三方许可证文本保留在发布的 chunk 中；SheetJS CE 保留其 Apache-2.0 条款。每次解析都由独立的 Worker 读取文件 Blob；内容替换、卸载、失败或超时都会终止该 Worker。样式表仅作用于 Excel 预览区域。暂不支持图表、绘图/图片、数据透视表、条件格式、编辑、重新计算和导出；字体可用性、Excel 列宽近似和主题色明暗近似会影响保真度。超链接显示为文本，不加载目标地址。ExcelJS 会再次解码 XLSX 字符串公式缓存结果中的实体写法；保存的字面文本 `&lt;` 会显示为 `<`。

只读公式栏以单行按字面显示公式和单元格文本，长内容可横向滚动。复制时保留 HTML 表格，并转义单元格内容，包括已保存的公式结果。固定版本的 [FortuneSheet React 补丁](../../../patches/@fortune-sheet__react@1.0.4.patch)和 [FortuneSheet core 补丁](../../../patches/@fortune-sheet__core@1.0.4.patch)保留这些行为与工作表选区；升级依赖时必须保留它们。

固定版本的 [ExcelJS 补丁](../../../patches/exceljs@4.4.0.patch)通过包内关系解析工作簿、样式、共享字符串、工作表、批注、Table 和 VML，支持绝对及相对目标，以及 ASCII 大小写等价的部件名，并按命名空间 URI 识别 SpreadsheetML 和 VML 名称。Strict OOXML 的 SpreadsheetML 和关系 URI 映射到相同的已支持预览功能；这不代表完整支持 Strict 标准。XML 部件支持 UTF-8 及两种字节序的 UTF-16；CDATA 按字面文本读取。绘图和条件格式提示按关系查找内容，不依赖部件目录。未被引用的 `xl/drawings/*.xml` 部件及其关系文件也会被移除，但不会产生提示；批注 VML 保持不变。缺失引用部件或存在大小写等价的歧义 ZIP 条目会使预览失败。解析保留批注和 Table 元数据，但预览器没有专门展示它们的控件。补丁同时覆盖 Node 源码和 `dist/exceljs.js`，浏览器入口选择已修补的 bundle。升级依赖时必须保留两个入口的行为，并通过[独立写入器回归测试和 fuzz 诊断](tests/fuzz/README.zh.md)。

<a id="office-preview"></a>
## Office 预览

将 `.doc`、`.docx`、`.ppt` 和 `.pptx` 打开为 PDF 预览，使用与 PDF 文件相同的加载状态、缩放控件、取消和文本选择能力。[Host 提供方](../../document/office-kit/README.zh.md)负责本地转换，并为其他消费者保留电子表格转换 API。受支持的无效文件、转换失败和超时会显示本地化消息。缺少 Host 服务时显示配置引导。

[Web bundle](../../bundle/web-app/README.zh.md) 以 `ui-sidebar-documentpreview` 挂载本包。通过该条目的 `office` 设置配置临时 Office 缓存和远程读取时限；[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-client-ui-sidebar-documentpreview)定义可接受的值。`office` 和 `excel` 两个对象通过插件的[同步配置](../modules/README.zh.md#synced-plugin-configuration)送达浏览器；浏览器在插件激活时各读取一次，因此修改在下次页面加载或插件重新激活时生效。未收到值的页面使用下表默认值。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `office.maxCachedEntries` | `8` | 最多保留的已完成 PDF 数量 |
| `office.maxCachedBytes` | `67108864`（64 MiB） | 最多保留的二进制 PDF 字节数，按 `Blob.size` 计算 |
| `office.maxPending` / `office.maxReaders` | `8` / `32` | 未完成转换 RPC 数量 / 含元数据查询的读取方数量 |
| `office.remoteReadTimeoutMs` | `60000` | 转换前对远程执行主机文件进行授权与版本检查的时限（毫秒）；超时后显示超时消息，可以重试 |

在没有原生预览时打开 Word 或 PowerPoint 文件，按需以 `SessionId` 和 `WorkspaceLocation`（`{ path, hostId? }`）请求转换。每次读取都先检查渲染 generation 和已授权的源文件元数据，再共享进行中的转换或复用成功的 PDF。缓存与在途去重以渲染 generation、Session、执行主机（`hostId ?? null`）、源文件绝对路径和源版本作为身份，使缺省主机与显式主机 ID（包括 `'local'`）互不冲突；通过淘汰最久未使用的 PDF，使保留量符合两项限制。失败和超过字节限制的 PDF 不会被保留。转换后 PDF 的返回渲染 generation 与缓存身份一致时，才会保留该 PDF。取消一个读取方后，共享转换会继续运行，直到最后一个读取方离开。连接重置会清空缓存字节并取消待完成读取；插件卸载还会等待未结束的请求完成。PDF 从不持久化；传输字符串、解码存储和 PDF.js 渲染内存不计入缓存限制。

后台请求为前台工作保留最后一个在途请求槽和读者槽；将任一限额设为一会拒绝后台读取。渲染器替换后会重新执行一次代次查询与授权检查。重试期间再次替换会显示本地化的繁忙提示。

当前 Office 预览缺失字体时，文档工具栏的刷新按钮前显示黄色圆角三角形警告。悬停或键盘聚焦时显示缺失字体数量；点击后打开 CSS 锚定的字体列表，并将焦点移入其中。列表跟随触发器，并按布局视口限制尺寸；浏览器缩放和平移时列表随页面移动，因此可以超出视觉视口。按 Escape、点击关闭或点击外部会关闭列表，警告图标和文档位置保持不变。重新加载会关闭旧详情；没有缺失字体的预览不显示警告。不保留已读或关闭提示的状态。

<details>
<summary>Office 实现——点击展开</summary>

紧凑的外部打开边框位于预览标题行的工作区导航开关之前。它与显示控件之间留出独立间距。当操作 slot 没有渲染内容时，该组不占间距，剩余图标与上排工具栏共用纵向列。

Office 注册、加载、缓存和字体提示位于 `src/client/office/`。注入的 Office face 通过已声明的 store action 写入转换后的 PDF 字节、字体元数据和失败。Office 正文触发加载，将取消绑定到自身生命周期，并声明嵌套 PDF slot，复用惰性 PDF 正文及其 tab 阅读状态。keyed slot `sidebar.right.tab.document.action` 将渲染器操作放在刷新按钮前。Office 操作与正文共享 store，仅读取当前 revision 的字体元数据，并通过 keyed 子 slot `sidebar.right.tab.document.office.pdf.action` 透传嵌套 PDF 预览的损坏页提示。Host 渲染器缺失时，注册仍然可用；可选的 `remote:officeKit` 和 `remote:workspaceFiles` 注入提供转换与版本检查回调，移除后恢复不可用提示。注册和 tab 状态保留都遵循 effect 生命周期。[转换服务](../../document/office-kit/README.zh.md)拥有 Host Remote 方法，由 `api/remotes` 挂载。

Office 预览缓存会在授权读取之间复用 Office Remote 返回的 PDF Blob。

页面刷新快捷键复用所选预览的重载操作，包括旧请求失效与滚动位置保留。头部重载 Tooltip 和 ARIA 组合随有效快捷键绑定更新。

</details>

<a id="navigation"></a>
## 导航

`ctx.sidebarRight.openResource(address, { params: { line } })` 指定从 1 起算的源码行号。在 `text-pages` 模式下，预览按顺序加载各页，直到读到目标行或 EOF。代码渲染器声明 `sourceLines`。CodeMirror 根据文档位置滚动内部视口，也能定位到视口外的行。Markdown 和字节模式预览保持原位。切换查看器不会重放已完成的导航。打开同一文件时，如未指定 `revealIfOpened: false`，会聚焦已有标签页并送达新的导航 revision。

目标行高亮停留 0.6 秒，再用 1.4 秒渐隐。切换自动换行会清除高亮。调整预览尺寸时，CodeMirror 保留对应源码行的高亮。标签页重新挂载并恢复滚动位置时不显示高亮。

文档路径标签提供文件[右键菜单](../ui-context-menu/README.zh.md)，保留选中行号与当前窗格。

<a id="model-experience"></a>
## 模型体验

无，因为预览是纯浏览器侧的查看器，不注册工具、提示词段或会话事件。

#### KV Cache 影响

无直接影响；用户在这里读到的东西永不进入模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>
- **只有一种查看器可编辑。** 只有代码查看器能编辑文件并提供文件内查找。对于外部修改，只能整体保留或整体替换，没有对比或合并。属于本会话工作区的目录地址会交给 `files` 页，而不是在这里预览；其他情况下——没有注册 `files` 页、地址属于另一个会话的目录、目录落在本会话工作区树之外、地址就是工作区根自身（如 `[配置](.)`）、路径含 `..` 段——该标签页保留说明「该路径不是普通文件」的失败提示。读取未知扩展名的文本文件时仍会检查 UTF-8 编码和 NUL 字节。
- **Office 转换限制。** 预览不启动原生 Office 编辑器，也不下载引擎。二进制 `.doc` 和 `.ppt` 文件不返回缺失字体诊断。转换保真度与资源限制由 [LibreOffice 提供方](../../document/office-kit/README.zh.md)负责。
- **文本顺序分页，完整文件受限。** 定位到较深处的源码行需要先加载此前各页；PDF、HTML 和图片必须取得 Host `maxFileBytes` 上限内的完整结果。
- **PDF 位图限制。** PDF.js 以可用屏幕面积（CSS 像素数）的三倍乘以设备像素比的平方作为整页位图上限，同时限制总像素数不超过 33,554,432（iOS 和 Android 为 5,242,880），单边不超过 32,767 像素。超限时，PDF.js 降低整页位图的分辨率，再叠加一块覆盖可见区域的高清画布。
- **PDF 交互与滚动。** 链接、注释和表单不可交互，注释与表单的外观仍绘制在画布上。文档超过 10,000 页时，PDF.js 强制使用单页滚动模式；预览不提供翻页控件。
- **滚动位置的恢复取决于格式。** PDF 预览按 PDF 页面点坐标独立恢复阅读位置，不使用文本预览的像素滚动偏移。HTML 与图片预览在重新挂载或重新载入时回到左上角。PDF 与图片使用固定倍率时可能横向溢出，HTML iframe 的滚动由其不透明浏览上下文管理。
- **本地 HTML 依赖集合有限。** 只打包直接引用的经典 `.js` 脚本和 `.css` 样式表。浏览器解析的资源仍受浏览器源与网络规则限制；iframe 不获得运行时文件读取桥接。
- **滚动写入未节流。** 除布局夹紧外，每次滚动事件都把偏移记进 store。
- **重新载入只读的代码预览会重置搜索。** 手动重新载入或自动刷新会丢弃已加载的页并重新挂载 `code.viewer` 实例；滚动位置会恢复，但搜索面板、查询和选区不会恢复。编辑模式下只丢失选区。
- **PDF chunk 加载失败后需要刷新页面。** React 会在页面生命周期内缓存被拒绝的 lazy import；已加载正文中的普通 PDF 打开或渲染失败仍可重试。
- **查看器可用性。** 如果 `code.viewer` 未注册、加载失败或挂载失败，预览区会显示错误提示。加载或挂载失败只影响当前文件。CodeMirror 的语法打包、正则搜索、语法配色与物理键位限制见 [`ui-code-viewer`](../ui-code-viewer/README.zh.md#known-limitations-and-deferred-work)。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
