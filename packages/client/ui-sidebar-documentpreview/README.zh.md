---
description: "右侧 Sidebar 的文档预览：共享文件加载与控件，可选 Markdown、代码、图片、PDF、Office 和 HTML 渲染器，并以纯文本兜底。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar-documentpreview

[English](README.md) | 中文

## 概述

在右侧 Sidebar 预览文件，并切换已注册的渲染器。Markdown 和代码支持分页文本；PDF、HTML、常见图片和表格接收完整字节；未知扩展名使用纯文本。Word 与 PowerPoint 文档在本地转换为 PDF；表格在浏览器内打开。tab 提供文件状态、渲染器选择、换行以及自动或手动重新载入。插件可在头部和不支持预览的空态中添加本地打开控件。

## 目录

- [注册了什么](#what-it-registers)
- [地址](#addresses)
- [怎么读](#how-it-reads)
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

- **类型** —— `ctx.sidebarRightTabs.register(...)`，id 为 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`（这个实现在 tab 系统中的身份，也是其正文注册所用的键），kind `text`，匹配完整文件资源地址的 pattern，档位 `fallback`。`canOpen` 只接受 Session 地址，其中路径可为相对或绝对路径；不认领裸 `absolute` 地址。在 `extension` 或 `builtin` 档以更窄 pattern（比如 `*.png`）注册的类型接走那些地址；其他受支持文件落到这里。整个地址就是内容身份，所以不同目录下同名的两个文件、或同一路径在两个会话之下，是两个 tab；解码后的 basename 是 tab 标题，keyed slot `sidebar.right.pane.tab.title` 会在标题前放置按扩展名选择的 `FileTypeIcon`。
- **正文** —— keyed slot `sidebar.right.pane.tab`，键为类型的 id。固定头部在可用时显示 Host 的绝对路径，否则显示请求路径；共享的 [`PathLabel`](../ui-primitives/README.zh.md#component-catalog) 弱化目录颜色，以左侧渐隐保留被裁剪路径的尾部字符，并在悬停时展示完整值。有多个受支持的渲染器时才显示下拉菜单。仅文本兼容的源文件提供纯文本选项；只有一个渲染器时不显示查看器控件。已知的二进制容器后缀没有注册渲染器时，在路径头部下方显示文件类型图标和不支持预览的说明，并且不会发起读取。两个 Session 作用域的 list 子 slot 在文件元数据报出 Host 路径后把当前文件交给其他插件，owner prop 为 `absolutePath`：`sidebar.right.tab.document.actions` 在每个显示头部的状态里渲染在头部自有控件之后、导航栏开关之前，位置在各状态间相同，因此状态切换时不会重新挂载；`sidebar.right.tab.document.unpreviewable` 渲染在不支持预览的空态里，以及可读但本预览无法渲染的文件（`not-text`、`too-large`）的空态里，占据原本放重试的位置；载体或未分类的读取失败仍保留重试，不存在或非普通文件的路径只给说明；属于本会话工作区的目录例外：该 `files` 页已注册时，预览把它交给 [`ui-sidebar-files`](../ui-sidebar-files/README.zh.md) 的这个页：`tab.actions.openTab('files', { params: { path }, replaceTab: true })` 让该页顶替本 tab 的位置并定位到该目录，若该页原本已打开则只聚焦它，本 tab 随即关闭；该页无法接下的目录保留上面的说明。两者已发布的占位者都是 [`ui-open-in-app`](../ui-open-in-app/README.zh.md)。预览直接渲染 [`ui-sidebar-files`](../ui-sidebar-files/README.zh.md#the-navigator) 的 Session 作用域 Factory：`sidebar.files.navigator` 位于内容行的正文之后（导航栏铺满该行时，该行隐藏正文），传入 `{ useTabInfo, page: false, onOpen }`，其中 `onOpen(address)` 调用 `tab.actions.openResource(address, { replaceTab: true })`；`sidebar.files.navigator.toggle` 位于头部末端，传入 `{ useTabInfo }`。两者在停靠与浮动分栏中从加载到完成保持挂载；未注册的 Factory 不绘制内容。导航栏在内容行的定位框与层叠上下文内决定宽度，让正文变窄或覆盖正文，不遮挡浮窗缩放手柄。自行处理 Escape 的渲染器浮层需调用 `preventDefault()`，避免同时关闭导航栏。仅当所选渲染器声明 `wrap: true` 时显示换行开关；图标表示点击后切换到的模式，该偏好按 tab 保存，初始开启。重新载入仍在此头部，不放入 Sidebar 的 tab 条。自动刷新默认开启；独立开关暂时隐藏，状态、文案、样式与切换逻辑保留。正文贴合格的每条边，各渲染器自行提供内容留白，并可拥有内部滚动区。这与文件树右侧预留 2px 滚动条间距的布局有意不同：Preview 使用格的完整宽度，使贴边 HTML 与代码滚动区终止于格的边缘。
- **共享加载与视图状态**，会话作用域、按 tab id 分桶。store 持有累计页或完整字节、读取与观察版本、待处理 Resource 变化、自动刷新状态、加载/失败状态、渲染器选择、滚动位置、换行和已响应的导航 revision。普通 inject face 调用 Remote 读取，并经声明的 store action 写入。重新载入和加载模式变化会淘汰旧请求；tab 的中止信号清理其状态。

文档实现在 `ctx.documentPreviews.register({ id, extensions, binaryExtensions?, priority, title, loading, wrap?, sourceLines? })` 注册元数据，并以相同 `id` 向 keyed、Session 作用域的子 slot `sidebar.right.tab.document` 注册正文。`binaryExtensions` 列出 `extensions` 中不可按文本阅读的后缀，这些后缀不提供纯文本选项。`sourceLines` 声明 `text-pages` 正文为[导航](#navigation)提供源码行锚点。两处注册都由 effect 持有，通过 `ctx.slots.inject` 等待子 slot。正文接收 `resourceAddress`、`content`、`wrap`、`scrollportRef`、`addResource`、`setResources` 和标准 `useTabInfo`/`useResource` 钩子。依赖成员由 tab 持有的 `ResourceGroup` 管理；替换依赖始终保留根 Resource。内部滚动元素挂载 `scrollportRef`；虚拟化渲染器还传入第二个参数 `{ revealLine, restoreScroll }`，用于显示指定行和布局完成后恢复滚动位置。卸载时恢复共享正文的滚动职责。注册表保留所有匹配备选：`extension`（默认）优先于 `builtin`，随后按更长的后缀、再按注册顺序排列。所选实现仍可用时，下拉选择保持不变。HTML、SVG 和未匹配的扩展名保留纯文本回退，与加载方式无关。

`loading: 'text-pages'` 和 `'bytes-complete'` 使用共享文件读取器。选择 `'renderer'` 时，所选正文在读取任何字节前挂载，并接收 `content: { kind: 'renderer', revision, loaded, failed, reload }`。其注入 face 负责内容加载、错误、store 更新和取消。`loaded(version)` 记录已展示的源版本并结束加载。`failed()` 结束加载但不记录成功版本，使后续文件变化可以重试；已被替换的 revision 所发出的报告会被忽略。`reload()` 增加 revision，正文据此取消并替换当前请求。正文也在卸载和 tab 关闭时取消请求，将已完成内容保留在自己声明的 tab store 中，并在 tab 结束时释放。[Office 预览](#office-preview) 使用此模式，转换后的字节和字体元数据不会进入共享文件 store。

<a id="addresses"></a>
## 地址

tab 使用 `fileAddressFor` 构造的 Session 地址，携带绝对路径；打开方不知道 Session 的目录时携带相对路径。路由在地址及其内容身份中保留 `.` 与 `..` 路径段，由 Host 解析。`hostFileOf(address)` 仅从地址取得 Session，不接收外部 Session 参数，也不借用当前或 Tab Session。Host 通过 Session 文件系统解析文件及关联路径，由该后端控制读取权限。任何 UI（包括 Global 组件）都共享同一完整地址的元数据。[Workspace Files README](../../api/workspace-files/README.zh.md) 定义这些规则；渲染器选择不改变导航地址。

全部文本分页加载完成后，Markdown 图片通过已鉴权的 `/api/file` 路由读取绝对文件路径，以及相对于源文档所在目录的路径。相对图片等待 Host 返回文档绝对路径。URL 转义只解码一次；查询参数与片段后缀不计入文件名。HTTP(S) 图片保留原始 URL，加载失败的图片显示 alt 文本。本地图片要求应用基址为 HTTP(S) URL；图片文件不加入自动刷新依赖。

<a id="how-it-reads"></a>
## 怎么读

Web 和桌面端均通过代码工作工具选择 HTML 预览策略。渲染器从插件组装层接收 `interactivePreview`。关闭时，将经 DOMPurify 清理的完整静态文档放入不授予沙箱权限的 iframe：CSP 禁止脚本、外部资源、连接、表单和嵌套框架；所有 `href` 和 `xlink:href` 属性、刷新指令及声明式 Shadow DOM 均在重新解析前被移除。行内样式和 data 图片仍可显示，不读取关联文件。开启时使用下述支持脚本的 Blob 预览。切换模式会卸载之前的框架并中止其待处理关联文件读取。静态预览释放 CSS/JS 的 Resource 订阅，根文件继续监听。其他文档格式保持各自策略。

两种 HTML 模式均将 iframe 初始名称设为 `dsh-sidebar-html-<tab-id>`，供 Desktop 快捷键路由关联目标。这种关联不授予预览访问父文档的权限。

正文通过 `useTabInfo().tab` 读取记录、导航和生命周期。`useResource<'file'>(tab.contentId)` 提供元数据，普通 inject 回调提供内容读取：

- 资源快照仅包含 `status`、`value` 和 `failure`；`value` 是 `WorkspaceFileStat` 元数据。提供方可用后，内容读取无需等待首个元数据帧。观察失败优先于 Preview 的变更提示显示；元数据不可用时保留已加载内容。
- **文本页** —— 纯文本、Markdown 和代码通过 inject 回调调用 `remote.workspaceFiles.read(sessionId, path, { offset }, signal)`。首次挂载读取第一页；滚动到正文末尾或点击 **加载更多** 会读取下一页，直到 `eof`。owner 以 `{ kind: 'text', text, pages, eof }` 提供累计前缀，包含源码偏移和行数。Markdown 和代码增量渲染此前缀，不把每页当成独立文档。第一页之后到达的更新版本页会使读取从头开始，避免混合版本。尚无内容时，失败会以文件类型图标、说明和该失败对应的出路（重试、unpreviewable 子 slot，或什么都不给）填满正文；较晚的失败保留已有内容并在其下提供重试。
- **完整字节** —— PDF、HTML、常见图片和表格调用 `remote.workspaceFiles.readBytes(sessionId, path, {}, signal)`。二进制 Remote 直接返回 `data: Uint8Array<ArrayBuffer>`，供 `{ kind: 'bytes', data }` 使用。Host 的 `maxFileBytes` 上限拒绝超大文件，不截断。PDF 和表格渲染器在传给 Worker 前复制保留的字节，使 Preview 缓冲区仍可使用。字节仅保存在临时视图状态中，绝不进入持久布局或 Session JSONL。加载模式变化会淘汰先前结果。
- **重新载入** —— 手动重新载入仅让当前 Preview tab 通过自己的 Remote 回调重读，保留滚动偏好并淘汰旧请求。`ResourceGroup` 成员变化后，自动刷新使用相同回调。每个 tab 记忆自己的滚动偏移；新内容到达时，若记忆偏移在当前位置之下，视图移到该偏移，文本预览会继续读取后续页，直到该偏移可达或文件结束。内容短于记忆偏移时，停在内容末尾的滚动事件属于布局夹紧，不改写记忆偏移，因此文件变短后再变长仍会回到该位置。记忆的是像素距离，前文变化导致段落移动时不跟随段落。各成员首次元数据仅建立基线，不触发重新载入或首读版本对账；后续在读取期间收到的变化仍会留待下一次刷新。读取既不刷新共享元数据，也不清除其它 tab 的提示。

开启代码工作工具时，HTML 以贴合正文四边的 Blob iframe 运行，沙箱属性严格为 `sandbox="allow-scripts"`，不含 `allow-same-origin`；脚本无法访问父应用的源或文件读取接口。渲染器通过注入的 Remote 回调，加载直接声明的相对 `.js` 经典脚本和 `.css` 样式表；固定安全上限为单个资源 4 MiB、总计 32 MiB、64 个不同资源。Host 代码解析关联路径，带 `baseFile` 的 `readBytes` 返回原生字节。依赖 Resource 在读取返回后加入，使用返回的 `absolutePath`，失败时则使用字符串类型的 `error.details.path`；没有 Host 路径时，Client 不自行猜测。在渲染器内部，base64 仅用于把 iframe 引导载荷嵌入脚本文本。`<base href>` 将依赖解析交给浏览器，HTTPS 资源也由浏览器处理。本地模块 import、CSS `url()`/`@import` 和动态 `fetch` 不使用 Host 文件访问。读取失败、无效 UTF-8 或超出上限都使预览失败，不发布部分资源包。替换或卸载文档会释放其 Blob URL。

PNG、JPEG、GIF、WebP、BMP、ICO 和 SVG 通过 Blob URL 在 `<img>` 静态图片上下文中渲染，带 12px 内边距和圆角。图片默认适应宽度，但不会放大小于面板的内容；100% 使用图片的固有 CSS 像素宽度。图片在任一方向超出视口时，按住鼠标左键拖动可平移，指针显示为抓手或抓取状态。图片完全位于视口内时，拖动会将原文件交给输入框或外部应用；一次手势的模式保持到松开为止。Ctrl+滚轮和触控板捏合沿用共享缩放行为。缩放不会替换 `<img>` 或 Blob URL，因此动画图片会继续播放。位图超过固有尺寸后可能变虚，SVG 则继续使用浏览器的矢量渲染路径。SVG 标记绝不进入应用 DOM 或 iframe，因此其中的脚本无法执行，也无法访问父页面。替换或卸载图片会撤销其 Blob URL。

共享文案来自 `sidebarDocumentPreview`；各内置渲染器拥有自己的本地化标签。PDF 与转换后的 Office 预览在浅色模式下使用冷调浅灰底色，在深色模式下使用哑黑底色，页面带有轻微阴影并保留文档原色。PDF 与图片预览共用浮动控件，提供**适应宽度**、25%、50%、100%、150% 和 200% 选项，并在 25%–400% 固定范围内按 25% 逐级缩放。适应宽度是默认模式并跟随面板尺寸；在 PDF 中选择它则设定一个固定百分比，详见下文。100% 表示 PDF 的 96 DPI 页面尺寸或图片的固有 CSS 像素尺寸。在精细指针设备上，控件初始隐藏；指针进入底部 72 个 CSS 像素时向上滑入，离开 420 ms 后向下退出；控件悬停、键盘焦点、菜单展开和手势进行期间保持显示，无 hover 的设备则始终显示。Chromium 将 macOS 触控板捏合映射到与 Ctrl+滚轮相同的实时指针锚定路径；控件同步显示手势比例，静止后的值在正文重新挂载后继续保留，直至 tab 关闭。HTML 预览不显示缩放控件。

首次读取及渲染器准备（包括 Office 转换）共用居中的 28px ongoing `StateDot`，下方显示本地化状态文字“文档渲染中...”。状态向辅助技术提供相同的名称，并遵循减少动态效果偏好。追加文本页时使用紧凑的行内转圈，同时保留已显示的内容。

仅在挂载 PDF 预览时加载包内的 `client.pdf.js` chunk；启动时的 `client.js` 不包含 PDF.js、Worker 源码和内嵌支持数据。PDF.js 的 `PDFViewer` 纵向排列 PDF 以及由 Word 和 PowerPoint 转换而来的页面。页间距与四周留白均为 12px，文档横向溢出时也保留留白。所有页面使用同一倍率；比面板窄的页面居中显示，比面板宽的页面向右溢出。新打开的 PDF 按首页适应宽度，扣除左右留白后按需缩小，并在读者选定倍率前跟随面板尺寸。选择**适应宽度**时，在该页尺寸已加载的前提下，倍率设为能让面板中线处的页面适应宽度的百分比，文档在中线之前结束时取最后一页；与其他百分比一样，之后保持不变。预览在同一标签页内重新挂载或重新载入时会恢复保存的页码与 PDF 点坐标阅读偏移，重新载入后页数变少则回到新的末页顶部。整份文档无法打开时（包括需要密码、首页加载失败或渲染进程致命错误），预览显示文档级错误与**重试**，点击后会用保留的文件字节重新打开整份 PDF。文档已打开但个别页面加载或渲染失败时，其余页面仍可正常预览，损坏页中央显示警告图标，并在文档工具栏的刷新按钮前显示黄色圆角三角形警告以列出受损页码（Office 转换后的 PDF 通过 `sidebar.right.tab.document.office.pdf.action` 透传）。

等待渲染的页面按预估尺寸显示骨架底色。PDF.js 绘制视口附近的页面，缓存最近渲染的 10 页或可见页数的两倍加一，取较大值。页面被淘汰时，即使含有选区，也会释放位图和文字层。缩放手势期间，PDF.js 缩放已有位图，暂时隐藏文字层。倍率稳定 400 ms 后，按设备分辨率重绘可见内容。选择预设倍率或适应宽度的倍率变化时会立即请求重绘。

PDF.js 在文档外排版文字层，完成后才挂载供用户选择。文字层会随页面单位、旋转角度和面板尺寸变化而对齐。两种主题均使用半透明蓝色选区，画布上的原文保持可见，换行处不高亮。复制时会规范化选中的文字，改变倍率会清除选区。纯图片 PDF 没有可选文字。

**代码** 在同一个只读 CodeMirror 6 编辑器中显示已加载的各页源码、行号和语言名称。文档工具栏控制自动换行。**复制** 会复制全部已加载的源码，包括视口外的行，不带行号。复制失败时，提示会保留到下次尝试。已有的 profile 仍可指定 `newFilePreview`（默认 `false`），两种取值都使用同一个编辑器。

代码预览使用 Shell 语法高亮 `.zsh` 文件。对于统一差异格式的 `.diff` 和 `.patch` 文件，编辑器区分文件头与区块头，为增删行设置底色，并在原有的 `+`、`-` 标记与正文之间留出间隔。查找和复制时保留原始标记。在补丁的每个区块内，若文件头路径能匹配已打包的语法，编辑器会在每侧不超过 3,000 个字符时分别高亮旧侧与新侧代码；超出上限的一侧保留差异行底色，不做语法分词高亮。

点击 **在文件中查找** 会在源码右上角打开悬浮面板。挂载了快捷键服务时，按钮的提示和 `aria-keyshortcuts` 标明 Mod+F。

代码预览的按键由[快捷键服务](../shortcuts/README.zh.md)捕获，CodeMirror 自身不绑定任何按键。Code 插件把捕获的按键转发给焦点所在的那个预览的编辑器，并且只在按键带的修饰键与下表完全一致时转发。Mod 在 macOS 上是 Command，在其他平台上是 Ctrl。按住不放产生的重复按键照常转发。输入法组合中的按键、已被其他处理者消费的按键，以及模态对话框打开时的按键都不转发。没有快捷键服务时，代码预览没有键盘操作，工具栏和查找面板上的按钮仍可使用。

| 焦点 | 按键 | 操作 |
|---|---|---|
| 源码 | Mod+F | 打开在文件中查找，并聚焦查找框 |
| 源码 | Mod+A | 选中整个文档 |
| 源码 | Mod+D | 再选中下一个与选区相同的内容 |
| 源码 | Mod+C | 复制选区 |
| 源码 | Mod+V | 不做任何事：源码只读，也不读取剪贴板 |
| 源码 | 方向键、Home、End、PageUp、PageDown | 移动光标；按住 Shift 时扩展选区 |
| 查找框 | Enter、Shift+Enter | 选中下一处或上一处匹配项 |
| 查找面板 | Escape | 关闭面板，焦点回到源码 |
| 查找面板 | Mod+F | 聚焦查找框并选中其中的文字 |

Mod+C 写入的文本与 CodeMirror 应答右键菜单的复制时放进剪贴板的文本相同：多个选区用换行连接；没有选中内容时，取每个光标所在的整行。文本取自编辑器状态，因此包括视口外的行。写入失败时显示复制失败提示。其他按键保持浏览器的原生行为，包括在查找框中输入、在面板按钮上按 Enter，以及预览工具栏上和预览之外的所有按键。预览不处理 Mod+G、Shift+Mod+G、F3、Shift+F3、Mod+Shift+L、Mod+Alt+G、Mod+Home 和 Mod+End，这些按键保持浏览器的原生行为；可用面板上的上一处和下一处按钮在匹配项之间跳转。快捷键参考中只列出在文件中查找，作为应用操作分组中的固定行，因此其他组合仍可分配给可编辑的命令。

查找覆盖所有已加载的页面，读到 EOF 前会提示内容尚未加载完毕。滚动到末尾或点击 **加载更多** 会追加页面，保留查询和选区。`code/search-panel.ts` 构建查找面板，CodeMirror 管理查询、高亮匹配项并在匹配项之间跳转。查询框内有区分大小写、整词匹配和正则表达式三个开关。结果计数后依次是上一处、下一处和关闭按钮。鼠标悬停时会显示控件名称。计数显示当前选中的匹配项是第几项和总数，例如 `第 2 项，共 5 项`。纯文本查询中相互重叠的匹配项分别计数，因为上一处和下一处可以选中其中任意一项；零长度的匹配项（例如正则表达式 `^` 的匹配）不计入。面板最多统计前 1,000 项，总数超过 1,000 时显示 `1000+`。选区不匹配查询或选中的匹配项在前 1,000 项之外时，位置显示为 `?`。仍可跳转到所有匹配项。整词匹配按主选区光标所在语言的单词字符判断，这是 CodeMirror 的规则。在内嵌其他语言的文件中（例如带 `<script>` 元素的 HTML），选区进入单词字符不同的语言后，面板会重新统计。上一处或下一处按原语言的单词字符选中的文本，按新语言的单词字符可能不是匹配项，此时位置显示为 `?`。

文档开头的 YAML frontmatter（首行 `---` 开始，以 `---` 或 `...` 结束）在 Markdown 正文上方显示为键值列表。字符串值显示解析后的文本，包括折叠与多行字符串；其他标量、列表、映射与别名保留原始 YAML 写法。无效 YAML 或非映射文档原样显示整个块，没有内容的块不显示。未闭合的块仍按 Markdown 渲染。YAML 解析器位于包内 `client.frontmatter-fields.js` 分块，仅在文档含 frontmatter 时加载；加载期间或加载失败时显示原样块。源文件不会被修改。

<a id="excel-preview"></a>
## Excel 预览

直接在浏览器中打开 `.xlsx`、`.xls`、`.csv` 和 `.tsv`，支持工作表标签、单元格选择、复制和只读公式栏。XLSX 保留字体、纯色填充、边框、数字格式、富文本、合并单元格、行列尺寸、隐藏行列及工作表，以及冻结标题。XLS 保留已保存的值、公式、数字格式、合并及可用的行列元数据；不支持字体、边框和冻结窗格。工作簿显示已保存的公式结果而不重新计算；缺少的结果保持为空，公式栏旁的紧凑提示会标记显示结果可能不完整或不准确的工作簿。该提示支持悬停查看，也可通过鼠标或触摸点击查看说明。工作簿视图填满预览面板，并随面板尺寸变化自动调整，无需重新加载工作表或选择状态。工作表标签从左侧边缘开始排列；标签溢出时可用触控板横向手势或左右按钮滚动，缩放控件独立占位。表格控件在应用的明暗两种主题下均保持浅色背景和深色文字。触控板的像素位移可同时平移表格的横纵两个方向，包括斜向平移，移动距离跟随手势；冻结标题保持固定。到达工作表边缘后反向移动，仍会保留下一次手势的位移。隐藏选区统计栏及无效的工作表菜单箭头。冻结标题在滚动时保持固定，不显示冻结分隔线和拖拽条。XLSX 和 XLS 在 Web 与 Desktop 中统一使用 Office 入口；CSV/TSV 直接在此视图中打开。Office 负责回退选择及授权字节读取：XLSX/XLS 使用此浏览器表格视图，Word/PowerPoint 使用 PDF。可选的原生 Office 插件通过 `sidebar.right.tab.document.office.native` slot 增强 DOCX/XLSX/PPTX 的预览，其 owner props 包含 `resourceAddress`、`content` 和 `onNativeUnavailable` 回调。未注册原生插件、其他 Office 格式，以及插件报告原生渲染无法打开时，Office 入口自行渲染回退；该报告只对 tab 当前的内容版本有效，因此刷新或源文件变化会重新尝试原生渲染，关闭 tab 时丢弃。已挂载的标签即使隐藏也会加载回退视图。再次显示时复用该修订已加载的视图。浏览器表格预览不调用 Office 转换服务。

XLSX 预览在解析前从内存副本中移除 DrawingML 部件，并忽略工作表的绘图引用。原文件和工作表 XML 保持不变。表格上方的提示列出实际检测到但未展示的图表、图片、形状和条件格式，并建议使用系统应用打开工作簿。未检测到这些内容的文件不显示此提示；公式提示保持独立。

CSV 和 TSV 默认使用表格查看器，也可选择纯文本；CSV 还可选择代码预览。两者分别以逗号和制表符分隔字段，支持引号内分隔符、转义引号、多行字段、空字段和不等长行。首行仍作为数据。值保持为字面字符串，包括前导零、日期、布尔值和类似公式的文本。文本文件支持 UTF-8 或带 BOM 的 UTF-16；无效编码会显示转换提示。引号字段格式错误会使表格预览失败，不会静默丢弃数据。

在同一个 `ui-sidebar-documentpreview` 条目上配置 `excel`。这些限制补充 Host 的完整文件读取限制，但不限制浏览器进程内存或解压分配量。浏览器应用这些限制的方式与 [`office`](#office-preview) 相同。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `excel.maxBytes` | `16777216`（16 MiB） | 最大源文件字节数 |
| `excel.maxCells` | `250000` | 所有工作表矩形区域的最大合计单元格数，包含空单元格 |
| `excel.timeoutMs` | `15000` | 解析 Worker 的最长存活时间，单位毫秒 |

惰性 Excel chunk 打包 FortuneSheet、用于 XLSX 的 ExcelJS、用于 XLS 的 SheetJS CE，以及用于 CSV/TSV 的 PapaParse。包内独立于 React 的适配层将解析结果直接映射为 FortuneSheet 单元格，并复用单元格格式化和初始选区。第三方许可证文本保留在发布的 chunk 中；SheetJS CE 保留其 Apache-2.0 条款。每次解析拥有一个独立可释放的 Worker，并传输所保留文件字节的副本；内容替换、卸载、失败或超时都会终止该 Worker。样式表仅作用于 Excel 预览区域。暂不支持图表、绘图/图片、数据透视表、条件格式、编辑、重新计算和导出；字体可用性、Excel 列宽近似和主题色明暗近似会影响保真度。超链接显示为文本，不加载目标地址。ExcelJS 会再次解码 XLSX 字符串公式缓存结果中的实体写法；保存的字面文本 `&lt;` 会显示为 `<`。

只读公式栏以单行按字面显示公式和单元格文本，长内容可横向滚动。复制时保留 HTML 表格，并转义单元格内容，包括已保存的公式结果。固定版本的 [FortuneSheet React 补丁](../../../patches/@fortune-sheet__react@1.0.4.patch)和 [FortuneSheet core 补丁](../../../patches/@fortune-sheet__core@1.0.4.patch)保留这些行为与工作表选区；升级依赖时必须保留它们。

固定版本的 [ExcelJS 补丁](../../../patches/exceljs@4.4.0.patch)通过包内关系解析工作簿、样式、共享字符串、工作表、批注、Table 和 VML，支持绝对及相对目标，以及 ASCII 大小写等价的部件名，并按命名空间 URI 识别 SpreadsheetML 和 VML 名称。Strict OOXML 的 SpreadsheetML 和关系 URI 映射到相同的已支持预览功能；这不代表完整支持 Strict 标准。XML 部件支持 UTF-8 及两种字节序的 UTF-16；CDATA 按字面文本读取。绘图和条件格式提示按关系查找内容，不依赖部件目录。未被引用的 `xl/drawings/*.xml` 部件及其关系文件也会被移除，但不会产生提示；批注 VML 保持不变。缺失引用部件或存在大小写等价的歧义 ZIP 条目会使预览失败。解析保留批注和 Table 元数据，但预览器没有专门展示它们的控件。补丁同时覆盖 Node 源码和 `dist/exceljs.js`，浏览器入口选择已修补的 bundle。升级依赖时必须保留两个入口的行为，并通过[独立写入器回归测试和 fuzz 诊断](tests/fuzz/README.zh.md)。

<a id="office-preview"></a>
## Office 预览

将 `.doc`、`.docx`、`.ppt` 和 `.pptx` 打开为 PDF 预览，使用与 PDF 文件相同的加载状态、缩放控件、取消和文本选择能力。[Host 提供方](../../document/office-kit/README.zh.md)负责本地转换，并为其他消费者保留电子表格转换 API。受支持的无效文件、转换失败和超时会显示本地化消息。缺少 Host 服务时显示配置引导。

[Web bundle](../../bundle/web-app/README.zh.md) 以 `ui-sidebar-documentpreview` 挂载本包。通过该条目的 `office` 设置配置临时 Office 缓存；[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-client-ui-sidebar-documentpreview)定义可接受的值。`office` 和 `excel` 两个对象通过插件的[同步配置](../modules/README.zh.md#synced-plugin-configuration)送达浏览器；浏览器在插件激活时各读取一次，因此修改在下次页面加载或插件重新激活时生效。未收到值的页面使用下表默认值。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `office.maxCachedEntries` | `8` | 最多保留的已完成 PDF 数量 |
| `office.maxCachedBytes` | `67108864`（64 MiB） | 最多保留的二进制 PDF 字节数，按缓冲区 `byteLength` 计算 |
| `office.maxPending` / `office.maxReaders` | `8` / `32` | 未完成转换 RPC 数量 / 含元数据查询的读取方数量 |

在没有原生预览时打开 Word 或 PowerPoint 文件，按需请求转换。每次读取都先检查渲染 generation 和已授权的源文件元数据，再共享进行中的转换或复用成功的 PDF。缓存以渲染 generation、Session、源文件绝对路径和源版本作为身份；通过淘汰最久未使用的 PDF，使保留量符合两项限制。失败和超过字节限制的 PDF 不会被保留。转换后 PDF 的返回渲染 generation 与缓存身份一致时，才会保留该 PDF。取消一个读取方后，共享转换会继续运行，直到最后一个读取方离开。连接重置会清空缓存字节并取消待完成读取；插件卸载还会等待未结束的请求完成。PDF 从不持久化；传输字符串、解码存储和 PDF.js 渲染内存不计入缓存限制。

后台请求为前台工作保留最后一个在途请求槽和读者槽；将任一限额设为一会拒绝后台读取。渲染器替换后会重新执行一次代次查询与授权检查。重试期间再次替换会显示本地化的繁忙提示。

当前 Office 预览缺失字体时，文档工具栏的刷新按钮前显示黄色圆角三角形警告。悬停或键盘聚焦时显示缺失字体数量；点击后打开 CSS 锚定的字体列表，并将焦点移入其中。列表跟随触发器，并按布局视口限制尺寸；浏览器缩放和平移时列表随页面移动，因此可以超出视觉视口。按 Escape、点击关闭或点击外部会关闭列表，警告图标和文档位置保持不变。重新加载会关闭旧详情；没有缺失字体的预览不显示警告。不保留已读或关闭提示的状态。

<details>
<summary>Office 实现——点击展开</summary>

紧凑的外部打开边框位于预览标题行的工作区导航开关之前。它与显示控件之间留出独立间距。当操作 slot 没有渲染内容时，该组不占间距，剩余图标与上排工具栏共用纵向列。

Office 注册、加载、缓存和字体提示位于 `src/client/office/`。注入的 Office face 通过已声明的 store action 写入转换后的 PDF 字节、字体元数据和失败。Office 正文触发加载，将取消绑定到自身生命周期，并声明嵌套 PDF slot，复用惰性 PDF 正文及其 tab 阅读状态。keyed slot `sidebar.right.tab.document.action` 将渲染器操作放在刷新按钮前。Office 操作与正文共享 store，仅读取当前 revision 的字体元数据，并通过 keyed 子 slot `sidebar.right.tab.document.office.pdf.action` 透传嵌套 PDF 预览的损坏页提示。Host 渲染器缺失时，注册仍然可用；可选的 `remote.officeKit` 和 `remote.workspaceFiles` 注入提供转换与版本检查回调，移除后恢复不可用提示。注册和 tab 状态保留都遵循 effect 生命周期。[转换服务](../../document/office-kit/README.zh.md)拥有 Host Remote 方法，由 `api/remotes` 挂载。

Office Remote 通过 Connection 的 multipart 二进制传输返回原生 `Uint8Array` PDF。渲染器以只读方式借用保留的字节，并在传给 Worker 前复制。

页面刷新快捷键复用所选预览的重载操作，包括旧请求失效与滚动位置保留。头部重载 Tooltip 和 ARIA 组合随有效快捷键绑定更新。

</details>

<a id="navigation"></a>
## 导航

`ctx.sidebarRight.openResource(address, { params: { line } })` 指定从 1 起算的源码行号。在 `text-pages` 模式下，预览按顺序加载各页，直到读到目标行或 EOF。纯文本和代码渲染器都声明 `sourceLines`。纯文本等待目标行渲染完成。CodeMirror 根据文档位置滚动内部视口，也能定位到视口外的行。Markdown 和字节模式预览保持原位。切换查看器不会重放已完成的导航。打开同一文件时，如未指定 `revealIfOpened: false`，会聚焦已有标签页并送达新的导航 revision。

目标行高亮停留 0.6 秒，再用 1.4 秒渐隐。切换自动换行会清除高亮。调整预览尺寸时，纯文本会清除高亮，CodeMirror 保留对应源码行的高亮。标签页重新挂载并恢复滚动位置时不显示高亮。

文档路径标签提供文件[右键菜单](../ui-context-menu/README.zh.md)，保留选中行号与当前窗格。

<a id="model-experience"></a>
## 模型体验

无，因为预览是纯浏览器侧的查看器，不注册工具、提示词段或会话事件。

#### KV Cache 影响

无直接影响；用户在这里读到的东西永不进入模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>
- **只读预览。** 查看器不提供文件编辑或共享搜索接口。只有代码预览提供文件内查找。属于本会话工作区的目录地址会交给 `files` 页，而不是在这里预览；其他情况下——没有注册 `files` 页、地址属于另一个会话的目录、目录落在本会话工作区树之外、地址就是工作区根自身（如 `[配置](.)`）、路径含 `..` 段——该标签页保留说明「该路径不是普通文件」的失败提示。未知扩展名使用纯文本读取，仍受其 UTF-8/NUL 检查限制。
- **Office 转换限制。** 预览不启动原生 Office 编辑器，也不下载引擎。二进制 `.doc` 和 `.ppt` 文件不返回缺失字体诊断。转换保真度与资源限制由 [LibreOffice 提供方](../../document/office-kit/README.zh.md)负责。
- **文本顺序分页，完整文件受限。** 定位到较深处的源码行需要先加载此前各页；PDF、HTML 和图片必须取得 Host `maxFileBytes` 上限内的完整结果。
- **PDF 位图限制。** PDF.js 以可用屏幕面积（CSS 像素数）的三倍乘以设备像素比的平方作为整页位图上限，同时限制总像素数不超过 33,554,432（iOS 和 Android 为 5,242,880），单边不超过 32,767 像素。超限时，PDF.js 降低整页位图的分辨率，再叠加一块覆盖可见区域的高清画布。
- **PDF 交互与滚动。** 链接、注释和表单不可交互，注释与表单的外观仍绘制在画布上。文档超过 10,000 页时，PDF.js 强制使用单页滚动模式；预览不提供翻页控件。
- **滚动位置的恢复取决于格式。** PDF 预览按 PDF 页面点坐标独立恢复阅读位置，不使用文本预览的像素滚动偏移。HTML 与图片预览在重新挂载或重新载入时回到左上角。PDF 与图片使用固定倍率时可能横向溢出，HTML iframe 的滚动由其不透明浏览上下文管理。
- **本地 HTML 依赖集合有限。** 只打包直接引用的经典 `.js` 脚本和 `.css` 样式表。浏览器解析的资源仍受浏览器源与网络规则限制；iframe 不获得运行时文件读取桥接。
- **滚动写入未节流。** 除布局夹紧外，每次滚动事件都把偏移记进 store；行块已 memo 化，于是由此引发的重渲染交还给 React 的是同一批元素。
- **代码预览首次使用时加载全部可用语法。** `client.editor.js` 将 CodeMirror 与[代码语言表](../../util/code-language/README.zh.md)中的后缀能选中的每个 `@codemirror/language-data` 语法打包在一起；构建会把其他语法替换为一个抛出异常的模块。语言名和文件名都没有匹配的语法时，编辑器显示未高亮的源码。语法加载失败时还会显示提示。两种情况下都能查找和复制。
- **正则表达式搜索可能卡住页面。** 搜索在全部已加载内容上运行浏览器的 `RegExp`，没有时间限制，因此 `(a+)+$` 这类会灾难性回溯的模式在输入查询或切换正则开关重新统计匹配时，以及按下一处或 Enter 搜索时，都会阻塞页面。
- **重载代码预览会重置其搜索。** 重载或自动刷新会丢弃已加载的页并重新挂载编辑器；滚动位置会恢复，但搜索面板、查询和选区不会恢复。
- **Escape 先到达打开的工作区导航栏。** 快捷键服务在 window 上的监听器转发按键，晚于 document 上的监听器执行；工作区导航栏在 document 上监听，在其所在内容行的任意位置按 Escape 都会关闭导航栏。导航栏在代码预览旁打开时，在查找面板内按 Escape 会关闭导航栏并把焦点移到导航栏开关，查找面板保持打开，直到点击其关闭按钮或在面板内再按一次 Escape。
- **按键按物理键位匹配。** 与快捷键服务一样，预览按 `KeyboardEvent.code` 匹配按键。在其他键盘布局下，Mod+F、Mod+A、Mod+D、Mod+C 和 Mod+V 对应美式键盘上的键位。数字小键盘的 Enter 在查找框中与 Enter 相同，小键盘的导航键保持浏览器的原生行为。
- **PDF chunk 加载失败后需要刷新页面。** React 会在页面生命周期内缓存被拒绝的 lazy import；已加载正文中的普通 PDF 打开或渲染失败仍可重试。
- **编辑器失败时回退到纯文本。** 编辑器模块加载失败或编辑器挂载失败时，预览会用纯文本查看器显示已加载的页面，不提供 CodeMirror 的查找和复制控件。如果这次打开指定了源码行，纯文本正文既不会滚动到该行，也不会高亮该行。已回退的正文会一直保持纯文本。重新加载预览，或关闭标签页后再次打开文件，会挂载新的正文。模块尚未加载成功时，新的正文会重新请求该模块，否则直接重新挂载编辑器。编辑器挂载之后抛出的错误不在此回退范围内。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
