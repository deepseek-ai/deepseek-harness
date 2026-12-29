---
description: "CodeMirror 代码查看器：提供 code.viewer Component Factory，支持语法高亮、文件内查找、复制控件与可选的原地编辑。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-code-viewer

[English](README.md) | 中文

## 概述

本包以根作用域的可复用 Component Factory `code.viewer` 形式，为 Web GUI 提供 CodeMirror 6 代码查看器。任何 UI 插件都可以渲染带行号、可选自动换行、增量追加、文件内查找、剪贴板复制及虚拟滚动/行定位的语法高亮源码，无需直接引入 CodeMirror。调用方不传入 `edit` 时，查看器只读。web-app 名册默认挂载本插件，使文档预览与其他表面共用一份惰性加载的 CodeMirror 打包产物。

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

`CodeViewerInput` 接收 `code`（源码文本）、可选 `path`（用于推断语言与匹配已打包语法的文件路径）、`wrap`（默认 `false`）、`partial`（为 `true` 时显示仅搜索已加载内容的提示）、可选 `edit`（[编辑](#editing)）、可选 `retain`（标签页隐藏时保留正在编辑的文本）、`scrollportRef`（报告 CodeMirror 的 `.cm-scroller` 和 `{ revealLine, restoreScroll, save }` 句柄，卸载时传 `null`）以及必填的 `onLoadFailure`（惰性编辑器分块加载或挂载失败时调用，随后组件不渲染任何内容，由调用方切换到回退视图）。

`retain` 的内容为 `{ key, address, signal }`。查看器在编辑模式下卸载时，插件保留其编辑器，包括未保存的文本、撤销历史、选区和查找面板，交给下一个以相同 key 和 address 挂载的查看器。`signal` 中止、同一 key 下挂载了另一个 address 的查看器，或插件卸载时，编辑器被销毁。不传 `retain` 或不在编辑模式时，卸载即销毁。

<a id="editing"></a>
### 编辑

传入 `edit`（`CodeViewerEditState`）后，工具栏提供**编辑**；进入编辑模式后，以**保存**和**退出编辑**取代**复制**。查看器持有正在输入的文本，调用方持有文件和模式：

- `editing` 切换模式。调用方在 `code` 已是完整文本后响应 `onEnterEdit` 进入编辑模式，并响应 `onExitEdit` 退出。退出编辑会丢弃已输入的文本，重新显示 `code`。
- 文本与上次保存或载入的内容由相同变为不同，或由不同变回相同时，`onDirtyChange` 发出通知；撤销全部改动后即视为没有改动。调用方以 `dirty` 传回该状态，语言名称旁随之显示圆点。
- 点击**保存**或按 Mod+S 时，若文本有改动、没有输入法正在组字，且 `saving`、`loading` 和 `conflict` 均未设置，则调用 `onSave(text)`。文本存好后它返回 `true`，查看器随即报告没有改动，除非其间又有输入。此后仍可撤销保存之前的改动。
- 保存尚未完成时，`saving` 禁止再次**保存**；其间仍可输入，新输入的内容仍算未保存。为进入编辑或替换正在编辑的文本而载入时，`loading` 使文本暂时不能修改。两者都不改变文本的位置和外观。`conflict` 禁用**保存**，直到调用方处理好外部改动；要覆盖外部改动时，调用方调用 `scrollportRef` 所报告句柄上的 `save()`，它同样经 `onSave` 保存。
- `document` 标识 `code` 所属的那份已载入文档。换成另一个对象时，即使文本相同（例如重新载入之后），也用 `code` 替换文本并清空撤销历史。保存后调用方沿用同一个对象。

编辑器保留 `code` 中的每个回车符，而只读视图会隐藏行尾的回车符。新输入和粘贴的换行均为 LF。Tab 和 Shift+Tab 用于缩进；按 Ctrl+M（macOS 上为 Shift+Option+M）可让它们改为移动焦点，再按一次恢复。

<a id="syntax-highlighting-diff-lines-search-and-copy"></a>
### 语法高亮、差异行、查找与复制

查看器显示行号、语法高亮，以及包含解析出的语言名称、可选编辑控件、**在文件中查找**与**复制**按钮的顶部工具栏。**复制**会复制当前完整的 `code` 文本，包括视口外的行，不带行号；写入失败时显示状态提示，直到下次尝试。增量前缀更新会直接追加行，不会重置查找查询、选区或滚动位置。

`.tsx` 与 `.jsx` 文件使用 TSX 和 JSX 语法，`.zsh` 文件使用 Shell 语法。统一差异格式的 `.diff` 与 `.patch` 文件区分文件头与区块头，为增删行着色，并在原始 `+`、`-` 标记与正文间留出间隔，同时在查找和复制时保留原标记。

点击**在文件中查找**会在源码滚动区上方切换停靠式查找栏，不会遮挡首行匹配项。挂载了[快捷键服务](../shortcuts/README.zh.md)时，若没有活动命令保存了用户的 Mod+F 自定义覆盖绑定，按钮提示与 `aria-keyshortcuts` 会标明 Mod+F，并由快捷键服务为获得焦点的查看器捕获下表按键（点击行号区也会将焦点移入源码）；只读视图中，CodeMirror 自身不绑定按键。编辑模式下，输入、移动光标、撤销、重做和剪贴板由 CodeMirror 的默认按键处理，查找、保存和 Mod+D 仍由快捷键服务处理。Mod+/ 以及 macOS 上的 Mod+Shift+U 仍是应用快捷键，因此没有切换注释和重做选区的按键。在 Web 和 Linux 上，用户把其他命令绑定到 CodeMirror 使用的按键后，编辑模式下焦点在文本中时该命令不会执行。Mod 在 macOS 上是 Command，在其他平台上是 Ctrl。按住不放产生的重复按键照常转发。输入法组合中的按键、已被其他处理者消费的按键，以及模态对话框打开时的按键都不转发。没有快捷键服务时，只有编辑模式下 CodeMirror 自身的按键，以及工具栏和查找面板的按钮可用。

| 焦点 | 按键 | 操作 |
|---|---|---|
| 源码 | Mod+F | 打开在文件中查找，并聚焦查找框 |
| 源码 | Mod+A | 选中整个文档 |
| 源码 | Mod+D | 再选中下一个与选区相同的内容 |
| 源码 | Mod+C | 复制选区 |
| 源码 | Mod+V | 编辑模式下粘贴；只读视图不做任何事，也不读取剪贴板 |
| 源码、查找面板 | Mod+S | 编辑模式下保存 |
| 源码 | Mod+Z；Mod+Shift+Z，macOS 以外还有 Ctrl+Y | 编辑模式下撤销和重做 |
| 源码 | 方向键、Home、End、PageUp、PageDown | 移动光标；按住 Shift 时扩展选区 |
| 查找框 | Enter、Shift+Enter | 选中下一处或上一处匹配项 |
| 查找面板 | Escape | 关闭面板，焦点回到源码 |
| 查找面板 | Mod+F | 聚焦查找框并选中其中的文字 |

Mod+C 写入以换行连接的各选区文本；没有选中内容时取每个光标所在整行，直接读取编辑器状态，因此覆盖视口外的行。快捷键参考只列出**在文件中查找**（`codeViewer.find`）和**保存**（`codeViewer.save`），作为应用操作分组的固定行；用户保存的自定义绑定占用 Mod+F 或 Mod+S 时，让出对应键位。其余组合留给可编辑命令使用。

查找面板提供区分大小写、整词匹配和正则表达式开关，以及匹配计数（最多统计 10,000 项，超出显示 `10000+`；选区不在前 10,000 项或不匹配时显示 `?`）与上一处、下一处、关闭按钮（无匹配项时禁用上一处与下一处）。在前 10,000 项已统计匹配内，纯文本与正则表达式查询均按非空、不重叠的匹配项统计并在正反两个方向上一致跳转（零长度匹配项会被跳过）；当跳转跨出第 10,000 项缓存匹配（或在 `10000+` 文档中从首项向文件末尾回绕）时，上一处与下一处委托给 `@codemirror/search` 的 `findNext` 与 `findPrevious` 命令。整词匹配读取主选区光标所在语言的单词字符，并在选区进入单词字符不同的内嵌语言时重新统计。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client/index.ts` 注册覆盖 8 种发布语言的 `codeViewer` 词典，为传入 `retain` 且在编辑模式下卸载的查看器保留编辑器，并通过 `ctx.slots.registerFactory()` 安装根作用域的 `code.viewer` Factory，运行时仅导出 `inject` 和 `apply`。当可选的 `theme` 服务挂载时，`ctx.inject(['theme'], ...)` 从 `ctx.theme.getTheme()` 与 `theme/change` 同步 `active.colorScheme`（`'light' | 'dark'`，未挂载时默认为 `'light'`），并通过注入的快照钩子发布。当可选的 `shortcuts` 服务挂载时，`ctx.inject(['shortcuts'], ...)` 在 Mod+F 或 Mod+S 没有用户自定义覆盖绑定时注册对应的固定快捷键行 `codeViewer.find` 与 `codeViewer.save` 并发布键帽信息，在编辑器根节点提前处理 `.cm-search` 内的 Escape 以早于文档级关闭监听执行，并挂载 `observeFixedInput` 将 `keys.ts` 解析出的动作分发给当前持有焦点的已挂载编辑器。

`LazyCodeViewer.tsx` 使用 `React.lazy` 与 `Suspense` 包装 `code-viewer.tsx`（`CodeViewer`），在首次加载分块期间渲染居中的 28px ongoing `StateDot`（`role="status"`、`data-code-viewer-loading`），并在分块加载失败时重置惰性包装器以便后续重新挂载可以重试。`code-viewer.tsx` 管理工具栏、状态提示（`code-viewer.module.css`）与 `PreviewEditor` 生命周期，`LazyCodeViewer.module.css` 仅保留启动包内的加载态样式。`editor.ts` 将所有 CodeMirror 内部结构样式、差异行着色、顶部停靠查找栏与 `[data-code-viewer-mark]` 行定位动画均在 `EditorView.theme(...)` 中定义，让同一个 `EditorView` 在只读视图与编辑模式的扩展之间切换，载入期间只禁止修改文本而不改变外观，将文档与上次保存的文档比较以报告未保存的改动，跟随注入的 `colorScheme` 在对偶的 GitHub Light Default 与 GitHub Dark Default `HighlightStyle` 之间切换语法高亮，在按下行号时将焦点移入 `.cm-content`，规范化 CRLF 换行，将 `EditorState.lineSeparator` 固定为 `\n`，并通过 `grammar.ts` 按需加载扩展。`grammar.ts` 将[代码语言表](../../util/code-language/README.zh.md)的规范语言标识（外加 `tsx`、`jsx` 以及指向 `diff.ts` 的 `diff`）显式映射到带实例缓存的动态 `import()` 加载器（`LAZY_GRAMMARS`），且仅挂载各语法的 `language` 解析器（`StreamLanguage.define(...)` 或 `LanguageSupport.language`），因此不会启用语言自带的编辑按键绑定和粘贴处理器。`tsdown.config.ts` 将查看器界面与共享 CodeMirror 核心运行时合并为单个 `lib/client.code-viewer.js`，并为按需分块分配确定性的 `lib/client.<stem>.js` 文件名（`lib/client.diff.js`、`lib/client.lang-*.js`、`lib/client.mode-*.js`、`lib/client.lezer-lr.js` 与 `lib/client.codemirror-autocomplete.js`），使每个语法与差异扩展都编译为共享同一 CodeMirror 状态实例的 `require.async` 惰性分块。node 半部（`src/index.ts`）导出空 `apply()`，供纯 UI 插件在 Host Loader 中注册。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-sidebar-documentpreview](../ui-sidebar-documentpreview/README.zh.md)——在右侧栏通过 `code.viewer` 预览代码文件和普通文本，查看器不可用时显示错误提示。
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

- **仅高亮显式语法映射表中注册的语言。** `grammar.ts` 为[代码语言表](../../util/code-language/README.zh.md)中具备 CodeMirror 6 或 legacy-mode 解析器的语言（以及用于 `.diff` 与 `.patch` 的 `diff.ts` 行装饰）显式注册动态 `import()` 加载器（`LAZY_GRAMMARS`），按语言拆分为独立按需分块。`LAZY_GRAMMARS` 中无对应 CodeMirror 解析器的后缀（或不在代码语言表中的路径）显示未高亮的源码；分块加载失败时会显示提示，查找与复制仍可用。
- **正则表达式搜索可能卡住页面。** 搜索在全部已加载内容上运行浏览器的 `RegExp` 且无时间限制，灾难性回溯模式在统计或跳转匹配时会阻塞页面。
- **超出前 10,000 项缓存匹配后的跳转委托给 CodeMirror 原生局部查找。** 查找面板最多缓存前 10,000 项非空、不重叠匹配（存在更多匹配时显示 `10000+`）；当跳转跨出该缓存前缀（或从首项向未缓存的文件末尾反向回绕）时，上一处与下一处不再物化全文匹配列表，而是委托给 `@codemirror/search` 的 `findNext` 与 `findPrevious`，因此未缓存区间内的重叠字面量匹配、零长度正则匹配以及反向分块正则查找均遵循 CodeMirror 原生行为。
- **按键按物理键位匹配。** 与快捷键服务一致，查看器按 `KeyboardEvent.code` 匹配，因此 Mod+F、Mod+S、Mod+A、Mod+D、Mod+C 与 Mod+V 在不同键盘布局下均对应美式键盘物理位置。
- **统一差异文件按行着色而不做内层语言分词。** `.diff` 与 `.patch` 预览为文件头、区块头、`+`/`-` 标记及增删行底色着色，不对差异行内部嵌入的源码语言做词法高亮。
- **语法配色与聊天代码块不同。** 查看器在浅色与深色模式下分别使用对偶的 GitHub Light Default 与 GitHub Dark Default `HighlightStyle` 色板（未挂载主题服务时默认为浅色），因此词法着色与聊天消息及工具卡片中基于 `--shiki-token-*` 变量的代码块不同。
- **没有替换功能。** 查找面板只能查找，编辑模式下也是如此。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
