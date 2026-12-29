---
description: "dsh Web 客户端的 Client 工具展示插件：完整调用树的组合、按工具名称键控的视图 slot，以及内置原子工具卡片。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-tool

[English](README.md) | 中文

## 概述

`dsh-client-ui-tool` 是 dsh Web 客户端的 Client 工具展示插件：它渲染对话中的每一次工具调用。`ui-conversation` 通过 `conversation.chat.node` 的匹配 key 分发每个已排序的 `tool-call` Conversation Node；本包渲染其中的 root 及其 PTC dispatch 子调用，并把每个原子调用通过 keyed slot `tool.call.toolview` 分发。没有注册的工具名称使用通用卡片。业务 UI 包只注册 wire 工具名称和原子视图——它们不配对会话事件、不重建 transcript（文本记录），也不拥有 root/subcall 拓扑，因为运行时仍对 call/result 配对、生命周期与递归 `subCalls` 投影拥有最终决定权。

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

工具调用在对话中显示为卡片：一个根调用树带其嵌套子调用，每个原子调用由所属视图渲染。程序调用（`run_code`、`cua_run_code`）显示为一行。发起第一个子调用之前，该行显示程序的描述。此后该行依次显示子调用所属的活动、子调用数量（有多个子调用时以文字接在活动名之后，如“读取文件 ×2”）和描述：多数内置工具都属于一个活动，活动名是固定的简短短语，不随数量变化（如“读取文件”“运行命令”“操作电脑”），因此读取一个文件和一张图片的程序显示“读取文件”，并使用该活动的图标。操作电脑与操作浏览器两个活动都使用光标图标。子调用属于不同活动，或使用没有任何活动覆盖的工具时，显示“工具调用”。标题、图标和数量在程序运行期间随子调用变化。该行初始折叠；工作步骤展示设为“完全展开”时始终展开，不能折叠。调用失败时在描述之后显示“失败”，调用被中断时显示“已停止”；行宽不足时截断描述，其余部分保持完整。展开该行后先列出“源代码”行，它可展开查看程序源码和输出，并在调用失败时显示第一行错误，其后是各子调用。子调用超过 24 个时只列出前 20 个，其后是一个说明折叠数量的“显示更多”行。每次点击该行，列出的数量翻倍（20、40、80，依此类推），直到全部列出。程序调用折叠后再展开时（包括工作步骤展示切换导致的收起和展开），恢复为只列出前 20 个，每个子调用行都以默认样式显示。所有生命周期状态都保留工具的普通业务图标；失败与中断仍通过冻结调用／结果状态、无障碍状态文本和失败摘要明确表达。用户可通过宿主回调打开文件或检查调用。折叠的 `web_fetch` 行把其 http(s) URL 显示为链接，在新浏览器标签页中打开；带有已分类网络故障错误码的失败抓取以本地化的原因和建议作为失败摘要，其输出保留记录的消息。控制工具回执显示记录的调用所提供的智能体名称，历史调用则显示智能体 ID。`session_send_message` 回执展示记录中的目标会话 ID、已接收状态、消息正文和消息 ID，不表示对方已回复。智能体列表以紧凑间距在上方展示完整描述，下方展示名称（历史记录为 ID），并保留记录中的状态。两行均按需换行，不带展开箭头；没有描述时只显示名称。

`list_agents` 摘要显示调用时记录的子智能体数量。根智能体 `lead` 保留在展开列表中，不计入子智能体数量。非空结果中没有标明根智能体时，摘要显示智能体总数。

已结束的前台命令若返回非零退出码、终止信号，或明确记录为无退出码，描述保持普通灰色，后面紧接带红点的中性胶囊。胶囊仅显示记录的退出码、信号或本地化的“未正常退出”状态，并保持在同一行；描述超出可用宽度时显示省略号，为胶囊预留空间。运行中、成功和后台调用不显示胶囊。通用执行错误与停止摘要仍保留错误色和警告色，悬停时也不改变。

派发前，模型已给出名称的调用显示为不可展开的一行，使用工具自己的图标与标题。通用行显示为 `工具调用 · <工具名>`。read/write/edit 在 `file_path` 闭合且解码无误后显示可打开的路径；write/edit 从内容到达起在该路径后显示 `NKB`，执行中和成功后仍保留，位于差异统计之前。N 按解码后输入的 UTF-16 长度除以 1024 向上取整，edit 合计新旧文本长度；它不是文件字节数。失败和停止的行省略大小与差异统计。命令行显示流入中的描述。`tool/call` 才启用既有调用展示；参数块结束本身不代表开始执行。

`subagent` 与 `subagent_fork` 的创建行逐步显示 `description` 的首行，执行中、创建完成后和展开时均保留。准备阶段结束后，缺少描述的调用回退到 `prompt` 的首个非空行；参数不可用时仅显示工具标题。两个工具与 `list_subagent_models` 均使用 Agents 图标；`subagent_fork` 使用独立标题“派生子智能体”。创建回执显示已启动状态、作为智能体任务描述的完整 `description`、智能体名称，以及完整任务指令。当前回执从结果 metadata 读取 `kind: activation` 与 `name`。含有 `subagentId` 的历史 metadata 还会显示智能体 Session id；仅缺少 metadata 的历史结果使用文本解析。metadata 无效时保留通用结果视图。同步返回的 agent 回复仍放在结果正文中；失败时保留错误摘要。

文件和 URL 工具视图 Slot 直接获取 `useContextMenu`，向 `ToolRow` 提供已绑定的 `fileContextMenuProps` 或 `urlContextMenuProps`；文件行还为补丁的每个文件链接提供 `fileTargetContextMenuProps`。触发手势时，文件行从已打开的 Session 绑定读取执行主机和目录。没有执行主机时使用列表中的本地目录。`ToolCallTree` 向普通 `GenericToolCard` fallback 显式提供文件适配函数，包含嵌套调用。无需 Markdown Provider。鼠标和键盘手势保留捕获的路径、行号、URL 与 Session，不会展开工具行或打开文件。

### 注册业务工具视图

拥有该视图的业务包将其 wire 工具名称注册进 `tool.call.toolview`：

```text
ctx.slots.inject('tool.call.toolview', () =>
  ctx.slots.register({
    name: 'tool.call.toolview',
    key: '<wire tool name>',
  }, BusinessToolRow))
```

owner 载荷为 `ToolCallOwnerProps`：`callId`、`toolName`、`phase` 判别字段及对应阶段的 `block`、可选 `cwd` 与 `home`、经 Gateway 授权的 `loadImage` loader（供结果携带持久图像的视图使用），以及普通的 `openFile`/`inspect` 回调。PTC dispatch 块保留事件的 `parentCallId`；根会话调用没有该字段，因此后代调用都走同一条按 key 分发路径：已注册视图的调用（如 `read_image`、`web_search`、`web_fetch`）也会在嵌套处渲染对应卡片，未注册的后代调用则保持通用压平形式。路径摘要先相对会话 cwd 缩短，再把剩余的 POSIX Host home 写成 `~`；`filePath` 与 Host 打开优先使用操作发生时记录的绝对结果路径，显示标签仍保留原始参数。成功的旧根调用结果继续回退到原参数；运行中的相对路径等待结果。注册项会收到常规的会话 slot 运行时共享数据，但不会收到 React 节点或运行时服务。 通用结果输出保留块的顺序，并以附件名称或 ID、尺寸和字节数展示图片引用。

### 注册调用注解

拥有调用相关信息（例如 Auto 模式的审查结果）的包向 `tool.call.annotation` 列表 slot 注册条目，即可在每个调用的行上显示该信息，而无需替换调用的视图：

```text
ctx.slots.inject('tool.call.annotation', () =>
  ctx.slots.register({
    name: 'tool.call.annotation',
    id: '<annotation id>',
  }, CallAnnotation))
```

owner 载荷为 `ToolCallAnnotationOwnerProps`：该调用的 `callId` 和 `toolName`。调用树为每个调用（根调用或嵌套调用）渲染一次该 slot，并通过 `DisclosureAccessoryProvider` 基础组件把结果提供给该调用的视图。程序调用（`run_code`、`cua_run_code`）的注解显示在其标题行上；该标题行展开后的源代码行不显示注解，各子调用行显示各自的注解。基于 `DisclosureRow` 的视图（包括所有使用本包共享行的视图和通用行）无需放置任何内容即可显示这些注解：它们紧随摘要行，位于其展开触发区域和运行高光之外，并排在该行自身提供的附属内容之前。不基于 `DisclosureRow` 的视图不显示注解。每个调用的摘要行都止于自身内容，该行剩余的空白处与摘要行一样可以展开该行，因此有注解和没有注解的调用对相同的点击作出相同响应；点击注解不会展开该行。过长的摘要会在注解之前被截断。条目只渲染不高于该行的紧凑行内元素或不渲染。

### 内置视图

每个注册视图都接收[工具 slot 类型](src/client/contract/slots.ts)声明的显式 `preparing`、`start` 和 `result` props。所有块都提供 `name` 和懒计算的 `args` 读器，原有 `argsRaw` 和 result 的 `call` 字段仍可使用。行模型统一选择标题，并组合通用工具名前缀与已有参数摘要，不按生命周期阶段改变前缀；专用标题不附带英文名。write/edit 和 Bash 在各阶段共用组件。自定义 renderer 可保留独立准备态分支；依赖参数的组件接收 `StartedToolCallViewProps`。

文件工具行优先使用完整的 `file_path`；其他通用行（包括搜索和未注册的工具）优先使用非空 `description`，再回退到各自类别的参数摘要。应在渲染或构造视图时读取 `args`：准备态读器原地增长，后续仅在已观察答案变化时重新发布块。

本包拥有 generic fallback，以及 shell/pwsh、read、read_image、write/edit、`apply_patch`、运行中的 `str_replace_editor` `create`／`str_replace`、grep/glob、web、todo、question、程序源代码（`run_code`、`cua_run_code`）、Office（`document_render`、`document_convert`、`document_recalculate`，以及旧 Session 中的旧名 `office_render`、`office_convert`、`office_recalculate`）与 PTC dispatch 的内置展示。Office 行点击路径摘要打开输入文件，展开后只显示结果的文本块，不显示渲染图片；没有文本块的结果使用压平的通用输出。`apply_patch` 行复用 write/edit 组件与“编辑”标题。`input` 完整到达后，摘要列出 `dsh-fs-patch` 的 `parsePatch` 从补丁读出的文件，移动显示为 `源 → 目标`；格式不合法的补丁没有摘要。单个新增或修改的文件是一个可打开路径。成功结果中有多个文件或含移动时，每个新增、修改或移动目标文件各是一个链接，移动源与被删除文件保持纯文本；运行中与失败的行显示纯文本列表。该行运行态不推导 diff，完成态展示 `meta.diffs` 中已应用的 hunk，元数据标记为停止的结果按错误呈现，并在已知 diff 旁保留失败文本。结构化卡片直接从第一方原始 event 字段派生；Host `presentCall` 与 `presentResult` 值不会进入 Client。运行中的原子工具行以同一道高光从左到右扫过标题、分隔符、摘要与后缀；已完成行保持静态。运行中与已完成的前台标准 `bash`/`pwsh` 和 `terminal_send` 调用，无论位于根还是 PTC dispatch 子调用中，都在通过相同的参数、结果和错误检查后使用 terminal 卡片。持久 `bash`/`pwsh` 调用仅在运行中使用 terminal 卡片。以已识别的 spill 策略提示结尾的 shell 输出，在 shell 行中使用可展开的 generic 输出，在 Details 中使用 generic 输出；位置被改变或被省略的退出标记无法证明成功。前台 `bash`/`pwsh` 结果若以超过超时并继续作为后台任务运行的命令的标记结尾，则在 shell 行中使用可展开的 generic 输入与输出：调用返回时该命令仍在运行，因此结果不携带退出状态。已完成的持久 shell 结果保持 generic 展示，因为 reset 与部分输出诊断不一定描述单个进程的退出状态；根调用的持久 shell 结果可展开。合法的主动后台 `bash`／`pwsh` 调用使用 terminal Start 展示；成功启动回执后，静态仅命令卡片保留 command 和 cwd，不显示输出或执行状态。启动失败保留通用参数与错误展示，后台 `terminal_send` 仍为 generic。Inspect 保留原始参数及回执，后续 job 输出不接回此卡片。展开的终端命令与后台输入按可用宽度自动折行，保留原有换行和可选文本；终端输出保持按列对齐的排版。仅横向溢出时添加具名的键盘聚焦目标。提供 Inspect 时也可使用。回执不表示后台任务的退出状态。带有 Auto 模式 结果码的原生或 PTC dispatch 失败会在折叠行保留调用摘要，展开时显示一行归一化后的“未执行”理由或原因：`AUTO_REVIEW_DENIED`（被 Auto 模式 拒绝）、`AUTO_REVIEW_STOPPED`（已允许，但因同一回复中的其他调用被拒绝而停止；该行使用停止状态）、`AUTO_REVIEW_USER_REJECTED`（审查无法运行后被用户拒绝）和 `AUTO_REVIEW_FAILED`（审查无法运行）；原因缺失或只有空白时使用本地化 fallback 文案。`ui-skill` 展示了业务包自行拥有的 `skill` 注册项。

问题行按 id 配对问题与答案；答案来自工具结果，迟到回答则来自 `userQuestions` 投影。可回答的调用提供按钮以重新打开面板。迟到回复进入 agent Inbox 后，问题行显示已提交的答案；等待准入期间，「查看回答」展开只读的行内记录。带有答案的已结算调用则以只读方式打开面板。没有答案的已关闭调用和无效记录不提供按钮。已取消和已中断的行显示裁决，不虚构答案。若面板提供方不接受按钮操作，点击会展开该行。不受支持或含糊的输入回退为压平的工具文本。

回答面板按钮归问题 renderer 所有。它使用 `DisclosureRow` 组合自己的操作与 transcript；通用 `ToolRow` 不选择或派发问题操作。

文件与 URL 控件通过作用域内的 Markdown 委托声明右键菜单目标。鼠标和键盘手势的文件目标都携带记录的路径与行号。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

通用与 Bash 回退的 IN/OUT 卡片跨分区共用标签列，并保留输入、输出各自独立的滚动。

本包实现一条分派规则：原子工具视图按 wire 工具名称键控、由所属业务包注册；本包只渲染树与回退。

### 渲染约定

`ToolCallTree` 接收一个 Tool 节点、会话 `cwd` 和导航回调。每个分支接收稳定的 block，并缓存显式阶段 props，因此一个子调用变化不会重渲染未变化的兄弟分支。它通过 `tool.call.toolview` 按工具名分发。已派发的根调用保留递归 `subCalls`，准备阶段没有子调用。调用的 `subCalls` 渲染在 `data-subcalls` 容器内。子调用超过 `SUB_CALL_LIST_LIMIT` 个时，容器只挂载前 `SUB_CALL_LIST_INITIAL` 个分支，其后是一个 `data-subcalls-omitted` 按钮行；被省略的调用不分发工具视图。每次激活该行，挂载的数量翻倍，直到全部挂载。该数量是 `data-subcalls` 容器的本地状态，因此容器重新挂载时会重置。工具的行变体为 `code` 的调用渲染一个 `data-program-call` 标题行，该属性的值是 wire 工具名称，同时带有 `data-state`。`sharedSubCallActivity` 按内置工具名称的硬编码映射和 `subagent_` 名称前缀给出该调用的直接子调用共同所属的活动，标题行的标题和图标取自该活动；其他工具名称不属于任何活动。该行默认折叠，展示策略的 `programCallsOpen` 为真时始终展开且没有开合控件；只在展开时挂载调用自身的工具视图及其 `data-subcalls` 容器，因此折叠的程序调用不分发任何工具视图；准备阶段的程序调用不可展开。折叠的程序调用除标题行外不挂载任何行：标题行的标题、图标和数量就是对程序正在做什么的完整实时说明，其后按调用顺序以 `inline` 小图显示嵌套的 `read_image` 调用返回的图片和嵌套的 `web_search` 结果里的图片，小图不属于该行的展开区域。容器宽度不超过 580px 时，失败或中断的程序调用不显示小图，使状态文字保持完整。描述的剩余宽度不足 32px 时，描述连同它前面的分隔点一起不显示。展开的程序调用由各嵌套行显示图片。程序工具自身的行 `SourceCodeRow` 不显示描述，因为描述已由标题行显示。标题行与其他行使用同一个 `useDisclosure` Hook，并随所属 Turn 重置。每个根调用和已挂载的子调用包装层都保留 `data-chat-anchor-key="call:<id>"` 与 `data-chat-call-id` DOM 约定，供分页和选择使用。Tool 节点在三个阶段保持同一个 callId。

Tool 所有者属性将 Chat 注入的稳定 `useDisclosure` 钩子传给根调用及嵌套调用。工具行在拥有展开正文的位置调用它，程序调用的分支也因渲染该行及其展开正文而调用它；其余中间 renderer 不订阅。每次调用拥有独立展开状态，外层轮次收起时重置该状态，不替换 React 身份。展示模式切换保留该状态。程序调用行在工作步骤展示策略的 `programCallsOpen` 为真或其自身开合状态为展开时展开，因此离开完全展开后恢复用户的选择。


Tool Definition 拥有[懒计算参数视图](../../util/values/README.zh.md)。工具行通过读器选择字段和更新粒度，不另设订阅或注册。delta 追加时不扫描；按帧合批的发布会刷新已观察答案，仅在答案变化时替换块引用。需要完整派发参数的卡片模型继续读取 `argsRaw`。

### 卡片


每张卡片都直接在调用树中查看；选中调用后不会再显示第二个全高视图。行 renderer 为 terminal、read、diff、search 和 web 卡片各复用同一个纯 card model，image 卡片的图库经由工具自有 `tool.call.images` slot 渲染，其下显示完整的记录路径以及每张附件图片的像素尺寸（缩小时附原图尺寸）和字节数。图片行折叠时，同一个 slot 在行尾以 `inline` 小图显示这些图片，小图不属于该行的展开区域；没有插件填充该 slot 时，该行保持纯文字。折叠的 `web_search` 行在卡片有可加载的图片时以同样方式显示它们，经由 root 作用域的 `conversation.images.content` Factory 渲染：每张小图就是对应图块加载的图片，以图块标题命名并链接到来源页。程序发起的 `web_search` 或 `web_fetch` 调用在其 dispatch 记录带有展示 metadata 时使用同样的 web 卡片和预览；read、search 与 diff 卡片仍只用于根调用。只以会话里的图片为输入的搜索，摘要显示为「会话里的图片」，因为调用是用内容 id 或只读路径指代这张图片的。这些 model 校验原始调用参数、结果内容、失败状态、持久 metadata、PTC dispatch 的 `parentCallId` 与会话路径信息。不受支持或格式错误的输入使用压平的工具结果文本。文件路径摘要经属主的 `openFile` 打开文件，chat 视图把它路由到右侧 Sidebar 的文本预览；`inspect` 打开轨迹视图；该视图不可用时不提供此回调，卡片随之隐藏 Inspect。terminal、diff、read、search 与 web 卡片的上限与 fallback 规则仍由 [ui-primitives README](../ui-primitives/README.zh.md) 负责；image 卡片的 fallback 规则由本包内的 card model 自行承载。

搜索卡片将值恰好为空字符串的 `include` 视为省略；类型错误、仅含空白的值、否定过滤器和逗号分隔列表仍使用通用显示。

Chat diff 卡片在折叠前保留九行，足以容纳文件标题、一对删除与新增行及两侧各三行上下文。工具行显示原语提供的精确或粗粒度替换统计；展开卡片包含差异正文，不显示底部统计。悬停工具标题行时，新增数量显示绿色、删除数量显示红色；卡片展开期间保留这两种颜色。

Auto 模式结果优先于按工具名选择的专门视图。其通用行以错误或停止状态保留调用的标题和摘要，把展开内容替换为一行本地化输出，并且只在显示时归一化存储的理由：去除首尾空白，把行分隔符折叠为空格（停止的调用所列出的被拒绝调用之间改用 `; `），结果为空时使用本地化通用理由。程序调用的标题行保留其描述，并与其他程序调用一样显示“失败”或“已停止”；其源代码行即该通用行。Session 与 SDK 错误详情保留原始理由。

记录结果的工具详情覆盖目标和定时任务工具、Cordis 检查、Session 事件／搜索／轨迹查询、Agent 与 teammate 控制、后台作业、持久终端以及 LSP 导航。展开内容读取成功的记录结果，为失败或不支持的数据保留通用输入／输出，并保留 Inspect。日期包含查看者的时区，状态反映调用结果而非当前会话状态。Agent 控制回执显示记录的目标智能体名称，历史调用则显示 Session id。`wait_agent` 的行标题仅显示等待中、已结束或已超时，不重复追加摘要；历史 `noProgress` 结果保留记录中的说明。Session 轨迹保留后代的缩进。LSP 结果通过 Host 回调打开文件系统路径，其他 URI 则显示为文本。浏览器适配器消费已记录的 producer 文本与 JSON；Host service 对象和 presenter 回调不会进入 Client。

展开后的状态圆点和文字使用静态语义色。目录失败状态使用本地化标签。Team 任务卡片对 `owner` 字段进行本地化；Cordis 检查保留提供方自有的字段名。操作回执和任务输出的标题保持中性色，展开时省略标题中的状态。中断回执仅确认已发出中断请求。

终端提示标签使用结果记录的 `cwd`。Bash 或 PowerShell 调用省略 `description` 时，若结果中的 `cwd` 为绝对路径，则按一次性命令展示。否则沿用通用结果展示，以免为持久 shell 推断退出状态。成功的旧根 shell 调用回退到原始工作区与调用参数中的 workdir；运行中的调用只有在 workdir 为绝对路径时才显示目录。终端发送不会根据 Session 推测进程目录。

terminal model 使用浏览器安全入口 `@deepseek-ai/dsh-spill-policy/notice` 的 `hasSpillNotice`，而非独立的 UI 匹配规则。[spill-policy README](../../spill/spill-policy/README.zh.md#shared-notice-ownership) 负责提示文本的格式化与识别。该检查保守地选择通用输出；匹配的文本无法证明其来源，回放也不改变已记录的结果字节。

### 声明的可选能力

本包声明可选的 `UserQuestionPanels` 能力；`ui-user-questions` 提供它。`reveal(sessionId, callId)` 打开可回答的面板，`review(sessionId, callId, record)` 以只读方式打开已记录的答案。行通过 `ctx.get('userQuestionPanels')` 读取此能力；未组合问题 UI 时仍保留文本记录。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖对话宿主、视图 slot 与卡片模型。

- [ui-conversation](../ui-conversation/README.zh.md)——把 `tool-call` 节点分派给本包的聊天界面。
- [ui-primitives](../ui-primitives/README.zh.md)——内置视图所拼装的输出卡片原子组件。
- [ui-skill](../ui-skill/README.zh.md)——`skill` 工具的业务自有注册。
- [ui-user-questions](../ui-user-questions/README.zh.md)——`ask_user_question` 行重新打开的提问面板。
- [Auto 模式](../../experimental/auto-review/README.zh.md)——结构化拒绝身份与用户可见原因的 owner。
- [Conversation 子系统](../../../docs/subsystems/conversation.zh.md)——业务自有功能如何注册 Conversation node。
- [Web Client Slots](../../../docs/subsystems/slots.zh.md)——keyed slot 背后的组合模型。

-----

<a id="model-experience"></a>
## 模型体验

无。该包渲染流式工具身份与已记录调用，不改变模型上下文。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义分派深度与视图归属；它们是当前包约束。

- **子调用活动是硬编码映射**——`sub-call-activity.ts` 按活动列出内置工具名称，并匹配 `subagent_` 名称前缀。MCP 资源、工作树和加载依赖这三类工具不属于任何活动，插件或 MCP 服务器添加的工具也不属于，使用它们的程序调用显示“工具调用”；工具不能注册自己的活动。
- **Host 不把 `run_code` 暴露为 PTC mode 程序 binding**：生产事件只产生一层分发；递归的运行时/UI 约定支持嵌套。
- **历史嵌套相对位置**——缺少展示元数据的旧 PTC dispatch 不推断相对文件目标或命令目录；绝对调用路径仍可使用。
- **第一方工具视图集中在本包**：它们可以通过 keyed slot 独立迁移到各自所属的业务包。
- **Web 工具链接总是打开新标签页**：折叠的 `web_fetch` URL 与展开的 web 卡片链接不遵循 `ui-chat` 的链接打开方式设置，因为工具视图没有外部链接回调。
- **工具文案复用 `ui-conversation` locale namespace**：工具标题、行 chrome 与无 Cordis 的 primitive label 使用该字典；展示转换器模型保留 locale key 或数据，而不是已渲染文案。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
