---
description: "Web @file 与 @session 引用 source：候选项、排序，以及原子行内引用（统一的文件/会话选取）。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-reference

[English](README.md) | 中文

## 概述

Web 用户需要从同一个 `@` 补全菜单提及文件、文件夹或会话时，可以使用 `dsh-client-ui-reference`。菜单先列出文件，再列出会话；其中一组无法加载时，另一组仍然可用。选择文件、文件夹或会话，或把 Session 行拖放到输入框上，会插入带稳定剪贴板形式的原子引用；文件夹行还允许用户在不关闭补全的情况下继续下钻。文件行省略多余的根目录位置，会话行仅在工作区与当前工作区不同时显示该工作区。会话 mention 会在捕获模型上下文前接受校验，而浏览候选项不会影响模型。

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

只要组合挂载了本包且存在宿主 `ctx.fileReferences` 提供方，该 source 即处于活动状态。输入 `@` 后跟一个未加引号的 token，会先看到文件、再看到会话；打开 `@"…` 则只搜索文件。候选列表是补全菜单，不是搜索结果页：选一次、继续输入即可。

### 选择后会插入什么

选择文件会关闭补全，并显示为带文件图标与业务色文件名的原子行内引用。目录行携带两个动词：选定 pick（点击行主体或 Enter）把文件夹本身解析为同类原子引用——文件夹图标、带尾斜杠的标签、以规范 `@dir/` mention 为序列化形式；钻取动作（Tab 或行尾 chevron）则保持带文件夹图标的可编辑路径纯文本，并让菜单在尾部斜杠处保持活跃，用户可以继续进入下一层。选定的文件或文件夹引用携带绝对路径，即列表中的路径与 Session 有效工作目录（选定执行主机时为其 `cwd`，否则为本地工作目录）拼接的结果，因此该目录变化后发出的文本仍指向同一个文件；钻取文本仍相对该目录。Session 的目录未知，或绝对路径无法写成 mention 时，引用保留列表中的写法。包含空白的路径使用 `@"path with spaces"`，用户显式打开的引号会继续保留。

选择会话会插入一个原子的行内引用，其隐藏 `ref` 与剪贴板表示均为宿主返回的规范 `@[label](dsh-session:…)` mention；可见形式为聊天气泡图标加会话标题。发送会经 `session.prompt` 携带该 mention，session-reference 服务会在 `agent/pre-step` 校验它并捕获模型上下文。

共享文件右键菜单最底部提供**添加到对话**。它将所选文件作为同类引用插入该 Session 的草稿，保留现有文字和选中内容，恢复输入焦点但不发送。引用记录解析后的绝对路径，不包含行号。打开菜单时 Session 不可编辑，或路径无法用 mention 语法表示时，此入口不可用；菜单打开期间草稿变为不可编辑时，点击会提示失败而不插入。切换界面语言时，已打开菜单的标题和失败提示随之更新。

<a id="drag-a-session-onto-the-composer"></a>
### 把 Session 拖到输入框上

从会话列表把 Session 行拖到某个输入框上，即可在其草稿中引用该 Session。指针位于某个输入框上方时，该输入框显示**引用此对话**放置目标，右侧栏的**在侧边栏打开**放置目标隐藏，因此屏幕上只有松开时会生效的那个放置目标。屏幕上每个能接收该引用的输入框都有自己的放置目标，包括在右侧栏中打开的 Session 的 Conversation。放下后，会在草稿最后保留的光标位置插入一个原子 Session 引用。该引用携带 `@` 菜单为该 Session 插入的规范 mention，并以该 Session 的标题作为标签；会话列表中没有它的标题时，以其 id 作为标签。它不替换任何文字：已选中的范围保持不变，引用跟在其后。键盘焦点回到草稿，光标位于引用之后，撤销一次即可移除该引用。放下不会发送任何内容，不改变列表顺序，也不会打开该 Session。

在拖拽开始的那一刻，输入框可见、显示其草稿供编辑，且该草稿能够接收引用时，该输入框提供放置目标：除放置目标外，没有任何内容遮住该输入框的中心，该输入框没有充当工作区已被移除的空白 Session 的工作区选择器，被拖拽的 Session 在会话列表中且不是该输入框自己的 Session，没有正在进行的提交，输入框未被阻塞，并且其 Session 既未被移除，也不是不可继续的 subagent。如果在放下之前草稿不再可编辑或不再显示，或该 Session 已离开列表，该输入框会提示无法引用该 Session，其草稿和焦点保持原状。

### 已发送的文件与目录引用

在已发送消息、排队行和本地回显中，`@path` 或 `@"path"` token 只有在 Session 的文件系统确认该路径存在后才渲染为文件或目录引用。确认之前，以及路径不存在时（例如手写的 `@notes`），原文保持不变；邮箱地址永远不会匹配。在同一 Session、同一次页面加载内从候选中选择并发送的路径视为已确认，因此其回显会立即显示引用。

### 失败行为

某个候选领域不可用或失败时，该领域不产生任何行，另一领域仍正常列出。会话引用准备失败发生在提示词接受后，并会终止该 agent 轮次。

点击输入框中的文件引用，可在右侧栏预览文件当前的内容。带引号路径中的空格会保留，路径按输入框所属 Session 解析。文件夹和 Session 引用保留原有的编辑行为。

可交互文件标签从自身 Session Slot 获取 `useContextMenu`，通过文件引用注册接收路径解析能力。手势发生时按当前工作区根目录解析路径，Session 工作目录不会改变引用含义。只读展示标签不安装菜单处理器，也无需 Markdown Provider。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

该 source 把候选编码保留在注册 effect 内部：`/client` 导出接口只包含插件主体（`apply`/`inject`）。

### 候选流程

对于未加引号的 token，浏览器会同时启动 `fileReferences/list` 与 `sessionReferenceResolver/candidates` Remote 调用，再按文件、当前 Session 的直接 subagent、其他 Session 的确定性顺序排列。各行使用 resolver 的显示标题；subagent 优先使用创建标签，普通 Session 保持投影标题，并渲染在 locale 管理的分组标题下，不显示重复的原始 `reference` source 标题。会话行用宿主会话列表的 `updatedAt` 经该列表相同的相对时间分档标注时间，因此同一个会话在两处读到的时长一致；列表中没有的会话回落到候选自带的创建时间。下钻后的查询会发布一条从工作区根目录到当前目录的面包屑；每一节携带的下钻载荷与文件夹行相同，因此「回到某一步」与「进入某一层」是同一个结果。

候选请求要求客户端已持有该会话，并共用一个临时的 `referenceCandidates` 引用。两个发现调用都等待该会话首次历史打开成功；未持有会话或打开失败时，均不发送 RPC。候选请求的取消信号同时覆盖历史等待和两个调用，查询结束时释放临时引用。

### Session 放置

每个输入框通过 `conversation.input.overlay` 条目注册其卡片，`shell.overlay` 条目则通过文档 portal 为每个提供放置目标的 Session 渲染一个 [`DropZone`](../ui-primitives/README.zh.md#component-catalog)。只有存在已注册的输入框时，才有文档级拖拽监听器，它们随插件一同移除。`dragstart` 时，插件读取 [Session 行](../ui-workspace/README.zh.md)设置的 `application/x-dsh-session` 数据，测量已注册的卡片，并把满足以下条件的卡片提供为放置目标：包含可编辑的 `data-composer-input`，且不计放置目标时是其自身中心处最上层的元素。位于屏幕之外，或处于 `inert` 或隐藏子树内的卡片不会被命中。之所以略过放置目标，一是因为本插件测量时，右侧栏为同一次拖拽提供的[用于打开 Session 的放置目标](../ui-subagent/README.zh.md)已经渲染，并且在右侧栏收起时会延伸到输入框之上；二是因为结束未被捕获的拖拽所留下的放置目标会一直保留到下一次鼠标移动。本插件的放置目标叠放在右侧栏的放置目标之上。放下时先聚焦草稿再插入，因此编辑从草稿保留的光标位置开始，而不是从页面选区开始。浏览器根据会话列表中的行，使用 [session-reference 语法](../../context/session-reference/README.zh.md#mention-syntax)格式化该 mention。宿主根据自己的标题投影为 `@` 候选设置标签，因此对于标题只由该列表携带的 Session，两个标签不同；mention 的 URI 相同。

### 序列化

文件选择把共享 `@path` 语法所定义的自然文本（使用绝对路径）保留为隐藏的序列化与剪贴板形式。会话选择使用规范的 `@[label](dsh-session:…)` mention；序列化永远不会根据可见标题重建身份。

插件还向 [UserText](../ui-conversation/README.zh.md#sent-user-text) 注册文件和目录匹配器，并拥有它们的 `conversation.user.text.node` renderer。每次查询返回原文偏移之后的下一个完整候选引用，不执行文件发现；共享计算器按原文位置裁定重叠。两个节点 renderer 都订阅绑定 Session 的 `pathPresence` 键控 Hook，其背后是 `workspaceFiles/stat`：stat 成功或 `workspace-file/not-regular-file` 失败（目录、无论指向何处的符号链接或其他非普通条目）即确认路径存在，`workspace-file/not-found` 判定不存在，其他失败则保持未确认，由下一个订阅者重试。插件持有这些结果，每个 Session 与路径保留一份，并在卸载时中止未完成的 stat；选定 pick 会把其路径记为已确认。存在性不通过 `useResource` 读取 [`file` 资源](../../api/workspace-files/README.zh.md)：该 provider 在有读取方挂载期间为每个 Session 与路径保持一个 Host 变更订阅，而一次提及只需要一个结果。可交互的文件节点还通过 Injection 接收绑定 Session 的 `openFile`；导航失败时保留引用，提供局部重试／关闭对话框。目录节点仍为标签。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖建议机制、引用 seam 与输入流水线。

- [ui-input-trigger](../ui-input-trigger/README.zh.md)——该 source 注册进的行内建议机制。
- [file-reference](../../context/file-reference/README.zh.md)——`@file` seam 及其提供方约定。
- [session-reference](../../context/session-reference/README.zh.md)——`@session` seam 与准备后快照的语义。
- [Web 输入机器与 slash 流水线](../../../.agents/notes/archived/architecture/2026-07-25-web-input-machine-and-slash-pipeline.md)——引用与命令如何共享输入机器。

-----

<a id="model-experience"></a>
## 模型体验

间接影响模型体验：通过宿主拥有的提供方实现，本包的引用选择把文件指引与会话快照准备委托给它们。

#### KV Cache 影响

浏览候选项不会影响模型。选择文件或会话只会改变新用户消息的后缀，以及紧随该消息、由宿主准备的会话引用上下文；目标会话更早的历史保持不变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明引用 source 何时帮不上忙；它们是当前包约束。

- **候选失败有意保持静默**：Remote 发现调用不可用或失败时，该领域不产生候选行。会话引用准备失败发生在提示词接受后，并会终止该 agent 轮次。
- **浏览器侧不扫描文件**：Web 补全需要挂载宿主 `ctx.fileReferences` 提供方；浏览器无法回退到自身文件系统。
- **已发送引用不跟随文件变化**：路径的确认或不存在结果在一次页面加载内保持不变；之后创建或删除该路径，只有刷新页面后才会改变其引用的渲染。
- **手打的相对引用跟随 Session 的目录**：手打的 `@相对/路径`，以及选中项携带绝对路径之前发出的引用，按 Session 的当前工作目录读取；该目录变化后，它会指向另一个文件或不存在的路径。
- **放置 Session 需要可见的输入框**：窄窗口把会话列表显示为覆盖在对话之上的抽屉时，抽屉遮罩盖住各输入框，它们不提供放置目标。放置目标保持拖拽开始时测得的矩形。
- **会话搜索仍仅使用元数据**：发现流程通过 `ctx.sessionReferenceResolver` 筛选 session id、cwd 与以日志为依据的最新标题；不搜索消息主体或完整 transcript。
- **远程执行主机的文件访问与预览**：选定的 `@` 引用按 Session 所选执行主机（`session.executionWorkingDirectory()`）解析，但 `pathPresence`（`workspaceFiles/stat`）、侧边栏文件预览打开以及文件右键菜单的**添加到对话**当前仍跟随本地 `session.workingDirectory()` 与 `workspaceFiles` 后端。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
