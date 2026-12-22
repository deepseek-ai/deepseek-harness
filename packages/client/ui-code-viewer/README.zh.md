---
description: "只读 CodeMirror 代码查看器：提供 code.viewer Component Factory，支持语法高亮、文件内查找与复制控件。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-code-viewer

[English](README.md) | 中文

## 概述

本包以根作用域的可复用 Component Factory `code.viewer` 形式，为 Web GUI 提供只读 CodeMirror 6 代码查看器。任何 UI 插件都可以渲染带行号、可选自动换行、增量追加、文件内查找、剪贴板复制及虚拟滚动/行定位的语法高亮源码，无需直接引入 CodeMirror。web-app 名册默认挂载本插件，使文档预览与其他表面共用一份惰性加载的 CodeMirror 打包产物。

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

组合 web-app bundle 或在客户端名册中加入 `@deepseek-ai/dsh-client-ui-code-viewer`。调用方仅做类型导入（`import type {} from '@deepseek-ai/dsh-client-ui-code-viewer/client'`），再通过 `renderFactorySlot('code.viewer', props, { fallback })` 渲染实例。

`CodeViewerInput` 接收 `code`（源码文本）、可选 `path`（用于推断语言与匹配已打包语法的文件路径）、`wrap`（默认 `false`）、`partial`（为 `true` 时显示仅搜索已加载内容的提示）、`scrollportRef`（报告 CodeMirror 的 `.cm-scroller` 和 `{ revealLine, restoreScroll }` 导航句柄，卸载时传 `null`）以及必填的 `onLoadFailure`（惰性编辑器分块加载或挂载失败时调用，随后组件不渲染任何内容，由调用方切换到回退视图）。可通过插件条目的可选 volatile 配置字段 `maxDiffHighlightLength`（默认 `30000`，设为 `0` 关闭补丁内部语法分词高亮；见[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-client-ui-code-viewer)）调整统一差异区块单侧同步语法分词的字符上限。

<a id="syntax-highlighting-diff-lines-search-and-copy"></a>
### 语法高亮、差异行、查找与复制

查看器显示行号、语法高亮，以及包含解析出的语言名称、**在文件中查找**与**复制**按钮的顶部工具栏。**复制**会复制当前完整的 `code` 文本，包括视口外的行，不带行号；写入失败时显示状态提示，直到下次尝试。增量前缀更新会直接追加行，不会重置查找查询、选区或滚动位置。

`.tsx` 与 `.jsx` 文件使用 TSX 和 JSX 语法，`.zsh` 文件使用 Shell 语法。统一差异格式的 `.diff` 与 `.patch` 文件区分文件头与区块头，为增删行着色，并在原始 `+`、`-` 标记与正文间留出间隔，同时在查找和复制时保留原标记。在补丁的每个区块内，若文件头路径能匹配已打包的语法，查看器会在每侧不超过 `maxDiffHighlightLength` 个字符（默认 30,000）时分别高亮旧侧与新侧代码；纯新增区块的新侧超出上限时，未超限的旧侧仍会高亮未改动的上下文行，超出上限的一侧保留差异行底色，不做语法分词高亮。

点击**在文件中查找**会在源码滚动区上方切换停靠式查找栏，不会遮挡首行匹配项。挂载了[快捷键服务](../shortcuts/README.zh.md)时，若没有活动命令保存了用户的 Mod+F 自定义覆盖绑定，按钮提示与 `aria-keyshortcuts` 会标明 Mod+F，并由快捷键服务为获得焦点的查看器捕获下表按键（点击行号区也会将焦点移入源码）；CodeMirror 自身不绑定按键。Mod 在 macOS 上是 Command，在其他平台上是 Ctrl。按住不放产生的重复按键照常转发。输入法组合中的按键、已被其他处理者消费的按键，以及模态对话框打开时的按键都不转发。没有快捷键服务时，查看器没有键盘操作，工具栏和查找面板按钮仍可使用。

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

Mod+C 写入以换行连接的各选区文本；没有选中内容时取每个光标所在整行，直接读取编辑器状态，因此覆盖视口外的行。仅当没有用户保存的 Mod+F 自定义绑定占用该键位时，快捷键参考才将**在文件中查找**（`codeViewer.find`）列为应用操作分组的固定行，其余组合留给可编辑命令使用，并在已有用户绑定时将 Mod+F 让给用户的自定义命令。

查找面板提供区分大小写、整词匹配和正则表达式开关，以及匹配计数（最多统计 1,000 项，超出显示 `1000+`；选区不在前 1,000 项或不匹配时显示 `?`）与上一处、下一处、关闭按钮（无匹配项时禁用上一处与下一处）。在 1,000 项计数上限内，纯文本与正则表达式查询均按非空、不重叠的匹配项统计并在正反两个方向上一致跳转（零长度匹配项会被跳过）；当文档匹配数超过 1,000 项（`1000+`）时，上一处与下一处直接委托给 `@codemirror/search` 的 `findNext` 与 `findPrevious` 命令。整词匹配读取主选区光标所在语言的单词字符，并在选区进入单词字符不同的内嵌语言时重新统计。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client/index.ts` 注册覆盖 8 种发布语言的 `codeViewer` 词典，同步来自 `src/index.ts` 的 volatile `maxDiffHighlightLength` 配置，并通过 `ctx.slots.registerFactory()` 安装根作用域的 `code.viewer` Factory，运行时仅导出 `inject` 和 `apply`。当可选的 `theme` 服务挂载时，`ctx.inject(['theme'], ...)` 从 `ctx.theme.getTheme()` 与 `theme/change` 同步 `active.colorScheme`（`'light' | 'dark'`，未挂载时默认为 `'light'`），并通过注入的快照钩子发布。当可选的 `shortcuts` 服务挂载时，`ctx.inject(['shortcuts'], ...)` 在无用户自定义 Mod+F 覆盖绑定时注册固定快捷键行 `codeViewer.find` 并发布键帽信息，在编辑器根节点提前处理 `.cm-search` 内的 Escape 以早于文档级关闭监听执行，并挂载 `observeFixedInput` 将 `keys.ts` 解析出的动作分发给当前持有焦点的已挂载编辑器。

`CodeViewer.tsx` 在首次使用时惰性加载 `editor.ts`，并缓存已加载模块供后续实例直接挂载。首次加载分块期间渲染居中的 28px ongoing `StateDot`，带 `role="status"` 与 `data-code-viewer-loading`。`editor.ts` 将所有 CodeMirror 内部结构样式、差异行着色、顶部停靠查找栏与 `[data-code-viewer-mark]` 行定位动画均在 `EditorView.theme(...)` 中定义（`CodeViewer.module.css` 仅保留 React 工具栏与提示外壳样式），跟随注入的 `colorScheme` 在 CodeMirror 原生 `defaultHighlightStyle` 与 `@codemirror/theme-one-dark` 的 `oneDarkHighlightStyle` 之间切换语法高亮，就地更新 `maxDiffHighlightLengthFacet`，在按下行号时将焦点移入 `.cm-content`，规范化 CRLF 换行，将 `EditorState.lineSeparator` 固定为 `\n`，通过 `EditorState.changeFilter` 配合内部 annotation 拦截外部文档修改，且仅挂载已加载语法的 `support.language`，避免语言自带的编辑按键绑定或粘贴处理器绕过只读限制。`tsdown.config.ts` 将 CodeMirror 与[代码语言表](../../util/code-language/README.zh.md)选中的 `@codemirror/language-data` 语法打包为单个惰性 `lib/client.editor.js` 分块，保留第三方许可证声明，并将未选中语法替换为抛出异常的桩模块。node 半部（`src/index.ts`）为 Host Loader 声明 `Config` schema（`maxDiffHighlightLength`，默认 `30000`）。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-sidebar-documentpreview](../ui-sidebar-documentpreview/README.zh.md)——在右侧栏代码文件预览中消费 `code.viewer`，并在缺失或加载失败时回退到纯文本。
- [code-language](../../util/code-language/README.zh.md)——用于解析语言标识并决定打包语法的文件名后缀表。
- [shortcuts](../shortcuts/README.zh.md)——转发焦点按键并发布快捷键参考的应用快捷键服务。
- [ui-slots](../ui-slots/README.zh.md)——可复用 Component Factory 的注册与渲染原语。

-----

<a id="model-experience"></a>
## 模型体验

无，因为代码查看器属于纯浏览器侧呈现；本包不注册任何工具、提示词段或 Session 事件，也不会向模型请求写入任何内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **首次使用时加载全部选中语法。** `client.editor.js` 将 CodeMirror 与[代码语言表](../../util/code-language/README.zh.md)中后缀选中的每个 `@codemirror/language-data` 语法打包在一起；构建会将其他语法替换为抛出异常的模块。文件名无匹配的已打包语法时，编辑器显示未高亮的源码；语法加载失败时会显示提示，查找与复制仍可用。
- **正则表达式搜索可能卡住页面。** 搜索在全部已加载内容上运行浏览器的 `RegExp` 且无时间限制，灾难性回溯模式在统计或跳转匹配时会阻塞页面。
- **超过 1,000 项匹配后的跳转委托给 CodeMirror 原生局部查找。** 当查询的非空匹配数超过 1,000 项（`1000+`）时，上一处与下一处不再物化全文匹配列表，而是委托给 `@codemirror/search` 的 `findNext` 与 `findPrevious`，因此重叠字面量匹配、零长度正则匹配以及反向分块正则查找均遵循 CodeMirror 原生行为。
- **按键按物理键位匹配。** 与快捷键服务一致，查看器按 `KeyboardEvent.code` 匹配，因此 Mod+F、Mod+A、Mod+D、Mod+C 与 Mod+V 在不同键盘布局下均对应美式键盘物理位置。
- **语法配色与聊天代码块不同。** 查看器在浅色模式下使用 CodeMirror 的 `defaultHighlightStyle`，在深色模式下使用 `@codemirror/theme-one-dark`（未挂载主题服务时默认为浅色），因此词法着色与聊天消息及工具卡片中基于 `--shiki-token-*` 变量的代码块不同。
- **仅提供只读展示。** 查看器不支持编辑、替换控件，也不在重新挂载间持久化查找状态。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
