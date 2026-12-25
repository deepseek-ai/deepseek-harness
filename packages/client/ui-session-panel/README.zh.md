---
description: "会话面板：会话标题栏开关与 Chat 视图侧边层中的悬浮面板，分栏由其他插件注册，用户可以调整顺序，并内置「环境」分栏。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-panel

[English](README.md) | 中文

## 概述

`dsh-client-ui-session-panel` 在会话标题栏加一个开关，用来显示或隐藏一块汇总当前会话信息的悬浮面板。面板只出现在 Chat 视图中：它停靠在正文旁，位置是 Chat 视图的末端留白，或者正文移入起始留白后让出的位置；两者都放不下时，按需浮在对话正文上方。用户可以拖动分栏调整顺序。面板只绘制分栏标题，分栏内容交给注册分栏的插件；本包内置「环境」分栏，并提供 `sessionPanelActivities` 服务，开关显示其中进行中的工作。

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

`@deepseek-ai/dsh-web-app` 套件默认加载本包。开关是会话标题栏的第一个工具按钮，位于共享和计划任务目录之前。它是图标按钮：无障碍名称由面板名称和[会话岛上的运行中工作](#session-island)组成，提示文字说明按下后是显示还是隐藏面板（悬停 500ms 后显示，键盘聚焦时立即显示），`aria-expanded` 表示面板当前是否显示。

<a id="docking"></a>
### 停靠与浮层

正文列到 Chat 外框末端边缘的留白不少于 348px 时，面板停靠：与正文列及其宽度手柄保持 40px 间距，面板最小宽度 300px，外加 8px 边距。停靠时面板宽 300–360px，距末端边缘 8px，位于标题栏下方 12px，止于输入框区域上方，内容在面板内滚动，并为滚动条在距面板末端边缘 2px 处预留一列，因此无论是否滚动，内容宽度都不变。此时按开关会切换所有会话共用的停靠偏好，偏好存放在 `localStorage` 的 `dsh.sessionPanel.pinned` 中；默认停靠。

留白窄于 348px 时，Conversation 主体把正文列和输入框向起始边缘移动，两者宽度不变，直到留白达到 348px，面板以 300px 的最小宽度停靠在其中（[末端预留](../ui-conversation/README.zh.md#end-reserve)）。主体只在停靠偏好开启时移动它们，并且移动后正文列之前至少保留 32px：默认正文宽度下，这要求 Chat 外框约 1068px 宽；正文拖得更宽时需要更宽的外框。用开关关闭停靠偏好后，正文恢复居中。嵌入的 Chat 视图（例如侧边对话）始终不移动正文。

用户的一次按下让面板显示或隐藏时（按开关，或在浮层外按下），面板和正文做同一个动作：面板从末端边缘滑过它与边缘之间的 8px 并淡入，或滑回末端边缘并淡出；正文和输入框在同样的 160ms 内、按同一条曲线 `cubic-bezier(0.4, 0, 0.2, 1)` 移入或移出面板的位置。被隐藏的面板在退出动画结束前留在页面里，期间不响应按下。停靠空间发生变化时，面板和正文立即变化，不做这个动作：切换到另一个会话、刷新页面、缩放窗口，以及拖动正文宽度时都是如此。系统要求减少动态效果时不播放任何动画。

起始留白给不出这段位置时，停靠面板隐藏，保证不遮挡正文。窗口变窄、展开右侧栏、把正文列拖宽都会如此。此时按开关，面板以更强的阴影浮在正文上方，宽 280px，比停靠时窄，以少遮挡正文，距末端边缘 8px，位于输入框区域之上，且不遮挡输入框。浮层可以用开关关闭，也会在按 Esc 时，或在面板、开关和任何已打开的菜单（例如行的上下文菜单）之外按下指针时关闭；焦点原本在面板内时，按 Esc 后焦点回到开关。页面上方有模态框、输入法正在组字，或已有处理程序（例如打开的菜单）接手了这次按键时，Esc 不归浮层；其余情况由浮层先处理，因此浮层打开时，在输入框按下的第一次 Esc 只关闭浮层，不计入停止当前轮次的连按。关闭浮层不改变停靠偏好。同一时间最多一个会话的浮层处于打开状态；面板有位置可以停靠时，以及没有 Chat 视图再显示该会话时（例如切到其他会话或其他视图），浮层都会关闭，切回来也不会重新打开。面板隐藏时如果焦点在面板内，焦点移到开关。

轨迹等其他视图不显示面板。没有 Chat 视图显示该会话时，开关不可用：它留在标题栏中并变淡，悬停提示请用户切换到「对话」视图。

<a id="section-order"></a>
### 分栏顺序

「环境」始终排在第一。用户调整之前，其余分栏按 `order` 升序显示。指针悬停在任意分栏标题行的非拖动手柄区域时，数量徽章之后（无徽章时紧跟标题之后）显示折叠箭头；点击标题行可将分栏折叠为仅剩标题行（折叠后箭头保持可见，再次点击恢复展开）。除「环境」外的每个分栏在悬停时于行末显示拖动手柄（位于各行「更多」按钮所在的一列），不占用标题行空间，并在悬停及拖动期间替代末尾内容。只有拖动手柄本身可拖动（悬停时变为抓手指针）；拖动它时该分栏变淡，指针下方的分栏在上边缘或下边缘显示一条 2px 的线，取决于指针位于它的上半还是下半；松开后被拖动的分栏移到那里。指针在「环境」上方时，线始终在它的下边缘，因为分栏只能落在它之后。「环境」没有拖动手柄。除它之外只显示一个分栏时，该分栏的拖动手柄保持隐藏且不可交互，因为它唯一能落的位置就是现在的位置。

顺序是所有会话共用的一个偏好，保存在浏览器的 `localStorage` 中，键为 `dsh.sessionPanel.sectionOrder`，值是全部有效分栏（包括当前没有内容的分栏）的 id 组成的 JSON 数组。它属于页面所在的源：换一个浏览器、换一个浏览器配置，或访问另一个主机或端口上的 Web 服务，都从注册顺序开始；顺序不会发送到 Host。用户调整之后才注册的分栏，排在按注册顺序位于它前面的那个分栏之后。

<a id="contribute-a-section"></a>
### 贡献分栏

静态环境与工作区上下文分栏（「环境」`order: 0` 与 [forge 套件](../../experimental/client-ui-forge/README.zh.md)的「变更请求」`100`）注册到 `conversation.session.panel.section`：`id` 用于寻址，`order` 在用户[调整分栏顺序](#section-order)之前决定升序排列，必填的 `label` 是标题。分栏组件通过 owner props 收到 `presentation`（`docked` 或 `overlay`）和 `dismissOverlay()`，无内容时不渲染，标题随之隐藏；标题尾部内容注册到以 `id` 为键的 `conversation.session.panel.section.actions`。实时活动分栏——[「子智能体」](../ui-subagent/README.zh.md)（`200`）、实验性[侧栏对话插件](../../experimental/client-ui-sidechat/README.zh.md)的「侧栏对话」（`220`）、[「共享任务」](../ui-agent-team/README.zh.md)（`250`）、[「后台任务」](../ui-jobs/README.zh.md)（`300`）与[自动电脑操作包](../../computer-use/cua/README.zh.md)的「自动电脑操作」（`400`）——改由 [`sessionPanelActivities`](#session-island) 注册，由面板统一渲染列表、标题旁的灰色总计徽章、按权重自动折叠与缩进对齐的纯文本展开收起、自动运行与相对时间计时、跟随主题且展示完整名称的面板左侧悬停详情与悬停显示的二次确认停止。

多个插件共用一个标题时，把行注册到分栏拥有者的行 slot 中。内置「环境」分栏（`id: 'environment'`，`order: 0`）声明 `conversation.session.panel.environment.row`，其中的行与分栏收到相同的 owner props。其 `environment` 条目（`order: -10`）是第一行：一个立方体图标，加上列出本会话的工作区的标题。带有首次使用时自动标题的工作区，按读者的语言显示为默认工作区的名称。悬停 500ms 后出现的提示写明**工作区环境**和这个标题。`useWorkspaceAccess(workspaceId, 'workspace/rename')` 回答 true 时，行末是**编辑工作区**按钮，经 `ctx.uiWorkspace.editProject` 打开该工作区的编辑工作区对话框。这个按钮始终显示；在有悬停指针的设备上，其他行的「更多」按钮只在悬停或键盘聚焦时显示。只有 `uiWorkspace` 服务可用时才注册这个条目；没有工作区列出本会话时，它不渲染任何内容。

`Workspace` 条目（`order: 0`）用一行显示会话的主目录：会话创建时所在的目录，因此工作目录移到 worktree 的会话显示的是它开始时所在的目录。会话列表中没有该会话的目录时，该行依次取 `workingDirectory` 投影记录的当前目录、列出本会话的工作区目录。该行先显示目录名，再以三级文字色显示父目录，放不下时以省略号截断；悬停 500ms 后出现的提示写明**主目录**并给出完整路径。两处都把宿主家目录缩写为 `~`。右键该行或点其名为**主目录操作**的「更多」按钮，会打开针对该目录的共享 `directory` 上下文菜单。列出本会话的工作区的已保存环境里还有其余目录时，该行在父目录的位置显示它们的数量（如 **+2**，用的是活动分栏标题旁数量的 badge），整行是一个按钮：点一下把这些目录列为它下方挂在树状连线上的行，再点一下收起。连线从主目录图标下方沿这些行向下延伸，在最后一行拐向该行。这些行的写法和单目录行相同，提示里写**目录**，并带各自目录的 `directory` 上下文菜单。Host 报告不可用的目录（不存在，或者不是文件夹）显示警告三角，并在父目录的位置显示提醒色的**不可用** badge，主目录行上它在数量之前；它的提示写**主目录不可用**或**目录不可用**。其余目录里有不可用的时，数量的 badge 换成提醒色，按钮的无障碍名称写明有几个不可用。在读者点这一行之前，列表只在其余目录里有不可用的时展开，所以 Host 的答案会把它打开，目录回来后又把它收起；从第一次点击起以读者的选择为准，直到该行重新挂载，跨挂载不记忆。Host 不监视目录：可以调用 `workspace/checkResources` 的读者在这些行挂载、目录列表变化、窗口重新获得焦点时，通过 `ctx.workspaces.checkResources` 询问所显示的目录。条目经自己注入的 hook 从 `ctx.workspaces.environments` 和 `ctx.workspaces.unavailableDirectories` 读取环境和不可用的目录；组合里没有这项服务时只显示主目录，不带标签。forge 套件在 order 20 与 30 处添加检出行与本地变更行。拥有共享分栏的插件用同样方式声明自己的行 slot。

<a id="session-island"></a>
### 会话活动与会话岛

会话岛是开关上说出运行中工作的那部分，名字取自 Apple 的「灵动岛」（Dynamic Island），意思相同：只有此刻正在进行的工作才会出现在这里，状态、已经结束的结果和等待读者处理的条目都不属于它。

插件通过本包提供的 `sessionPanelActivities` 服务上报 Session 的工作。`ctx.sessionPanelActivities.register(activity)` 注册一项 `SessionPanelActivity`（在面板中显示为一个活动分栏，并可选出现在会话岛上），并返回由调用方放进自己的 `ctx.effect` 的释放函数；`id` 已被注册时抛出错误。还有其他贡献的插件在 `ctx.inject(['sessionPanelActivities'], ...)` 里注册，这样其他贡献不必等待面板。每项活动包含 `id`、`title()`、可选的 `order`（默认 `200`）、可选的 `uncounted`、可选的 `showOnIsland`（默认 `true`），以及 `observe(sessionId)`。其 16px 会话岛装饰图标注册到 keyed 插槽 `conversation.session.panel.activity.icon`（`key` 等于 `id`）；可选的单条活动项状态覆盖（如计算机操作应用图标或 `stopping` 等自定义子状态图标）注册到 `conversation.session.panel.activity.item.status`（`key: id`，owner props `{ itemId, status }`，未注册时回退到 `ActivityStatusIcon`）；可选的自定义悬停卡片正文（如等宽命令预览）注册到 `conversation.session.panel.activity.item.details`（`key: id`，owner props `{ itemId }`）；可选展开内容注册到 `conversation.session.panel.activity.item.content`（`key: id`，owner props `{ itemId }`，仅在该项展开时挂载）；可选的行尾控件（如[子智能体](../ui-subagent/README.zh.md)行的「在侧边栏打开」）注册到 `conversation.session.panel.activity.item.actions`（`key: id`，owner props `{ itemId, status, dismissOverlay }`）。该键被占用时，这些控件始终显示在该活动每一行的末端，取代 `goto` 右上箭头，位于停止按钮之后、`expand` 展开箭头之前，并处于整行按下区域之上；其中的普通 `button` 获得 24px 点击区、保持 16px 占位，图标为三级色、悬停时加深；条目对某一项不渲染内容时，该行不显示这一列。`observe` 返回 `ObservableSnapshot<readonly SessionPanelActivityItem[]>`，承载该 Session 当前完整的活动项列表；服务仅在开关或面板保持该 Session 期间订阅。每条活动项包含 `id`、`status`、`text`、可选的 `icon`（图片 URL，例如原生 PNG data URL，以 16px 图标替代默认状态图标；省略时回退到状态插槽或 `ActivityStatusIcon`），以及可选的 `time`（`number` 纪元毫秒以自动展示 `running` 的已运行时间与 `done`／`failed`／`canceled` 带「前」的紧凑相对时间、`string` 直接显示静态尾部文案且不启动计时器、`null` 完全隐藏时间显示，或 `undefined` 回退到首次观察到该状态的时刻以自动计算耗时）、`weight`（可选优先级权重，未指定时默认为 `1`）、`action`（互斥的 `{ kind: 'expand' }` 展开箭头或 `{ kind: 'goto', onClick }` 右上箭头）、`contextMenu`（可选的 `ContextMenuTarget`，绑定该行的右键、Shift+F10 与 ContextMenu 键）、`onStop`（支持悬停的指针设备上悬停显示，点击后变为纯文字「停止」的二次确认；返回的 Promise 未完成且该项仍处于活跃状态期间，行尾时间位置始终显示「正在停止」，即使原本不显示耗时，Promise 结束或该项不再处于活跃状态后即清除；若回调抛出异常、返回 `false` 或被拒绝则显示「无法停止」）与悬停 `details`。活跃项按 `attention`（展示文案为「需要处理」／“Action required”）→ `running` → `waiting` 排在已结束项（`done`、`failed`、`canceled`、`inactive`，按最近更新倒序）之前，组成单一平铺列表。通过标题收起的分栏不计入 10 项预算；手动展开已折叠分栏只展开该分栏被折叠的条目，不改变预算或其他分栏的折叠状态。当计入预算的活动项总数不超过 10 时，各计入预算的分栏全部展开且不显示折叠控件；超过 10 项时，面板检查在最多显示四条活跃项后至少可隐藏两项（保留活跃项 `> 5` 的阈值并避免单行折叠）的分栏，按被折叠项总权重由低到高依次折叠（权重相同时优先折叠面板中靠下的分栏），直到计入预算的可见项不超过 10 或没有可折叠分栏为止。被折叠的分栏最多显示四条活跃项，并在列表下方显示带前置折叠箭头的紧凑型「展开」／「收起」切换按钮，图标与文字分别与上方条目的图标列和名称列对齐（过长名称在行内以省略号截断并在悬停卡片中完整显示，展开内容与所属行之间留有 2px 间距）：

| 状态 | 活动 |
|---|---|
| `running` | 正在运行 |
| `attention` | 需要人工关注或处理 |
| `waiting` | 正在等待触发条件、依赖或计划 |
| `done` | 已正常完成或执行完毕 |
| `failed` | 以失败结束 |
| `canceled` | 已取消或应要求停止 |
| `inactive` | 空闲或尚未开始：既不在运行，也不在等待 |

图标、标题、列出哪些活动项以及每项的状态由各活动自己决定。会话岛只统计 `running` 或 `attention` 的活动项，其余不显示。每个活动在会话岛上的部分排在对应分栏在用户[分栏顺序](#section-order)中的位置，没有面板分栏的活动按注册顺序排在后面。设置了 `uncounted` 的活动上报没有数量可报的工作（例如单个进程），它的部分不显示数量。[子智能体](../ui-subagent/README.zh.md)和[后台任务](../ui-jobs/README.zh.md)注册了随包发布且默认显示在会话岛上的活动。

只要有显示在会话岛上的活动存在进行中的工作，就有一段与文字同色的光晕沿开关的边框循环移动。面板可用且处于隐藏状态时，会话岛把面板图标换成若干部分：每个有进行中工作的活动占一部分，显示该活动的图标和数量（如有），各部分之间有分隔线。只有一个活动有进行中的工作时，图标和数量之间还显示它的标题；窗口宽度小于 768px 时不显示标题，因此没有数量的部分可能只剩图标。面板打开时本身就列着这些工作，而在 Chat 视图之外开关不可用时会话岛也隐藏，因此这两种状态下开关都在光晕下保持原图标。会话岛为没有进行中工作的活动保留一个收起的部分，因此所有变化都由样式表完成过渡：开关变宽或变窄，留下的部分滑到新位置，变化了的数量先放大再弹回原大小。系统设置为减少动态效果时，变化立即完成，边框保持静止。开关的无障碍名称包含每个标题和数量，例如「会话面板 子智能体 3，后台任务 2」。开关不绘制其他标记。

各行共享同一外观，但不共享组件。分栏的组件或「环境」分栏的行条目自己写行的标记并标出各个部分，由面板的样式表统一排版，因此不同包的图标、文字与尾部区域对齐，而行里放什么由各包自己决定。

| 标记 | 部分 |
|---|---|
| `data-session-panel-row` | 行：占 28px 一行。带操作或菜单的行在悬停时以及其菜单打开期间整行高亮。 |
| `data-row-part="body"` | 图标与文字。用 `<button>` 作为 body 时，它就是这一行的操作，点击区域覆盖整行；尾部区域与菜单仍是位于其上的独立控件。可见文字不足以说明操作时，给按钮一个以可见文字开头的 `aria-label`。 |
| `data-row-part="icon"` | body 内的 16px 装饰图标，沿用行文字颜色；需标记 `aria-hidden`。 |
| `data-row-part="content"` | body 内的单行文字，溢出时以省略号截断。 |
| `data-row-part="lines"` | 两行的行里，body 内包住 content 与 detail 的容器。 |
| `data-row-part="detail"` | content 下方的第二行，使用较小的三级文字并以省略号截断，例如某个状态的后果或要运行的命令。行变为两行：图标留在第一行旁，尾部区域与菜单在整行上居中。 |
| `data-row-part="trailing"` | body 之后的数值或控件。 |
| `data-row-part="menu"` | 行操作（例如「更多」按钮），位于 16px 宽的一列，中心距行末端 14px。其中的普通 `button` 有 24px 点击区和三级文字色图标，悬停时图标变深、没有底色，因此不需要自己的 tooltip。鼠标悬停在行上、焦点在行内或其菜单打开时显示，没有悬停能力的设备上始终显示。 |

行没有的部分就不要写：有 `<button>` body 或菜单部分的行才会高亮。没有渲染任何内容的菜单部分（例如目标没有菜单项时的共享菜单按钮）视同不存在：不占位置，行也不会因它高亮。每条针对某个部分的规则只有一个类的优先级，因此行自己的类可以调整它。

列表可能很长的分栏会把它收起：只显示列表（或列表里每个分组）的前五行，然后以收起控件作为最后一行，用来显示其余的行或再次收起。只有这样做能收起两行及以上时才收起，因为控件自己也占一行；列表按顺序排列，使被收起的是最不需要看的行。插件把这个控件作为 Component Factory `conversation.session.panel.fold` 提供：`renderFactorySlot('conversation.session.panel.fold', { expanded, label, name, onToggle })` 渲染一个标记为 `data-session-panel-row="fold"` 的行，body 就是按钮，使用分栏计数的 12px 三级文字，图标列里是 14px 的箭头，还有行被收起时朝下，全部显示后朝上。`label` 是当前状态的可见文字，例如「显示其余 14 个」或「收起」；`name` 是无障碍名称，以 `label` 开头并说明列表里是什么。收起状态由分栏保存，显示哪些行也由分栏决定；在注册上声明 store 可以让这个选择在面板隐藏期间保留。

单行显示会截断名称，或放不下负责人、状态、度量的行，把这些内容放进悬停卡片。插件把卡片内容作为 Component Factory `conversation.session.panel.details` 提供：用 `HoverCard`（传入 `side="start" gap={16} surface="theme"`，使其以应用的浅色或深色主题底面打开在面板左侧 8px 处）包住行，并把 `renderFactorySlot('conversation.session.panel.details', { title, status, lines, facts })` 作为它的 `content`。所有属性都是可选的数据，按该顺序渲染。`title` 是行的完整名称，可以换行；名称可能很长（例如命令）而行自己的视图会完整显示它时，不要传。`status` 包含可选的 `StateDot` `state`、状态文字 `label` 与可选时间 `time`。`lines` 是负责人等次要描述行，每行最多显示六行。`facts` 是排在一行里的用量度量，每种 `kind` 最多一个：`tokens` 前面是数据库图标，`duration`（仅在已结束活动中显示）前面是时钟图标，各带自己的 `label`。卡片内容使用应用的主题文字 token，随浅色和深色主题切换。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

面板是 [`dsh-client-ui-chat`](../ui-chat/README.zh.md#scroll-ownership) 中 `conversation.chat.aside` 的占位组件，因此只渲染在 Chat 视图中。开关与面板是两个独立的 Slot 条目，共享一份插件持有的状态：持久化的停靠偏好、打开了浮层的会话，以及每个已挂载的面板和每个会话是否有停靠空间。停靠空间由样式表决定。侧边层把末端留白发布为 `--dsh-chat-aside-gutter`。停靠探针在自身上推导出一个已注册的 0px 或 1px 阶跃值 `--dsh-session-panel-reserve-room`。它的样式表让侧边层成为 inline-size 查询容器，并把该层宽度取整到最近整像素，即 `round(nearest, 100cqw, 1px)`，与主体发布的整数像素滚动容器宽度一致。静止时侧边层的宽度是外框内容宽加上负外边距所伸过的末端内缩量；进入和退出动画期间，外框因内边距退出而变宽的量，正好等于该外边距收缩的量。因此无论在静止时还是整个动画期间，侧边层的宽度都是滚动容器经 DOM 取整为整像素之前的 `clientWidth`。阶跃值再从其中减去内容宽、输入区侧边间距、16px，以及停靠尺寸（间距 40px、边距 8px、最小宽度 300px）。这是对主体 `--dsh-chat-end-reserve-max` 的镜像计算，而不是由主体向下发布：当它是 Conversation 主体上的继承阶跃值时，每翻转一次都会让 Chromium 重算整个主体子树，包括 transcript。只有主 Conversation 主体的探针声明这个阶跃值；嵌入的实例永远不让位，保持注册的初始值 0px。没有其他读者读取这个阶跃值，它也不继承。停靠宽度和一个零高度的停靠探针由留白、阶跃值和这组尺寸推出。留白放得下最小宽度的面板（从 348px 起），或者最大预留覆盖这段留白时，探针宽 1px，否则宽度为 0。面板始终渲染探针，并通过注入的 `createProbeRef` 挂接它；插件只用 `ResizeObserver` 观察这一个元素，所以只在停靠判断翻转时收到通知，窗口在阈值同一侧缩放、拖动正文宽度或正文增长时都不会。探针宽度达到 1px 即有停靠空间；会话的任一探针有空间时该会话就有停靠空间，没有探针的会话表示没有 Chat 视图在显示它。面板读取自己的探针，开关读取所在会话，两者用同一个纯函数决定呈现方式，因此开关状态始终与面板一致；打开、关闭或停靠面板也不会让 Chat 视图重新渲染。没有 `ResizeObserver` 时任何探针都不会获得空间，面板只以浮层显示。侧边层还从滚动容器继承输入框区域与视口高度。

停靠偏好开启时，面板通过 `markConversation` 回调给 Conversation 主体加上 `data-session-panel-reserve`，这个回调由持有该元素的 Chat 提供给[侧边层的占位组件](../ui-chat/README.zh.md#scroll-ownership)；面板的样式表据此在该主体上把 `--dsh-chat-end-reserve` 设为 348px，主体随即按所缺的留白给滚动容器的末端加上内边距（[末端预留](../ui-conversation/README.zh.md#end-reserve)）。探针的第二项推导的是最大预留而不是内边距，因此正文移动前后它的结果相同：正文让出的位置不会反过来改变提出让位的那项判断。

面板把上一次渲染时显示的内容与现在比较。显示与否变了而停靠空间没变，就是用户的一次按下造成的：面板给自己加上 `data-session-panel-motion`（`enter` 或 `exit`），给探针加上 `data-session-panel-moving`，并通过同一个回调给 Conversation 滚动容器加上它，直到面板的动画结束；在此期间，滚动容器与探针所在的 Chat 侧边层以相同的时长和曲线把 transcript 移入或移出面板所需的位置；主体和滚动容器上的标记由同一个 layout effect 一起更改，它的清理函数只在卸载时运行，因此任何测量都不会看到位置已经变化而移动标记还没加上；移动标记不在 Conversation 主体上发布任何时长或曲线；同一次按下在动画开始时一次性设置或清除的预留请求，才会改变随后参与缓动的滚动容器内边距。面板挂载后在第一帧得知自己的停靠空间，这属于空间变化，因此它直接显示，不播放进入动画。

面板将自定义分栏插槽的实时注册（`entriesOfSlot`，因此同 `id` 且优先级更高的注册会替换已发布的分栏）与已注册的 `sessionPanelActivities` 活动合并投影为 `{ id, label, kind }` 条目，并按用户保存的顺序排列，只在台账版本、已注册活动、语言版本或该顺序变化时重新计算。自定义分栏用 `renderSlot(..., { only: id })` 渲染，正文为空时由 CSS 隐藏（即使还留有空的 [list 行根](../../../docs/subsystems/slots.zh.md#list-item-roots)；「环境」分栏的所有行都未渲染内容时同样隐藏）。活动分栏为空时直接省略，非空时由 `ActivitySection` 统一渲染。

`sessionPanelActivities` 服务保存已注册的活动，并为每个由已挂载开关或面板保持的 Session 保存从各活动快照最近一次读出的列表，并在首次观察时补齐回退时间戳。保持按 Session 计数，因此同一 Session 的多个已挂载视图对每项活动只共用一次 `observe` 调用与订阅；某项活动在 Session 被保持期间注册或离开时，只订阅或取消订阅它自己。会话岛的快照在读取时由这些列表推导，在某个部分的标题或数量变化之前保持同一引用，因此不改变数量的状态变化不会引起重绘。

| 文件 | 作用 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 字典、`sessionPanelActivities` 服务、开关、面板、「环境」分栏及其环境行与主目录行 |
| [`src/client/slots.ts`](src/client/slots.ts) | Slot 声明与组件 props |
| [`src/client/visibility.ts`](src/client/visibility.ts) | 呈现方式、共享可见性状态、停靠探针与每个会话的停靠空间 |
| [`src/client/sections.ts`](src/client/sections.ts) | 统一分栏名单投影、用户保存的顺序（「环境」固定第一），以及改变它的移动操作 |
| [`src/client/SessionPanel.tsx`](src/client/SessionPanel.tsx) | 面板、停靠探针、可折叠分栏标题与仅手柄拖动排序、按权重折叠预算，以及 Esc 处理 |
| [`src/client/ActivitySection.tsx`](src/client/ActivitySection.tsx) | 统一实时活动列表渲染、按权重自动折叠选择、自动计时、停止确认，以及悬停、抽屉与行尾控件接线 |
| [`src/client/ActivitySection.module.css`](src/client/ActivitySection.module.css) | 活动行排版、停止胶囊显隐、行尾控件列、折叠切换对齐与展开内容间距 |
| [`src/client/ActivityStatusIcon.tsx`](src/client/ActivityStatusIcon.tsx) | 七态活动状态图标组件（`running`、`attention`、`waiting`、`done`、`failed`、`canceled`、`inactive`） |
| [`src/client/ActivityStatusIcon.module.css`](src/client/ActivityStatusIcon.module.css) | 语义状态图标颜色 |
| [`src/client/SessionPanelToggle.tsx`](src/client/SessionPanelToggle.tsx) | 标题栏开关与会话岛的标记 |
| [`src/client/glow.ts`](src/client/glow.ts) | 边框光晕的圆角矩形轨迹、缩放重映射与 Web Animation 控制器 |
| [`src/client/activities.ts`](src/client/activities.ts) | `sessionPanelActivities` 服务、结构去重、回退时间戳与按会话条目缓存 |
| [`src/client/island.ts`](src/client/island.ts) | 按分栏顺序推导的会话岛快照与引用稳定的进行中计数 |
| [`src/client/SessionPanel.module.css`](src/client/SessionPanel.module.css) | 面板的几何、停靠探针、向正文申请位置的规则、分栏标题控件与带标记的行的样式规则 |
| [`src/client/ProjectRow.tsx`](src/client/ProjectRow.tsx) | 主目录行 |
| [`src/client/ProjectEnvironmentRow.tsx`](src/client/ProjectEnvironmentRow.tsx) | 环境行：工作区名称和编辑工作区按钮 |
| [`src/client/PanelFold.tsx`](src/client/PanelFold.tsx) | 被收起自定义列表的收起控件，以 Component Factory 提供 |
| [`src/client/PanelDetails.tsx`](src/client/PanelDetails.tsx) | 行的悬停卡片里的详情，以 Component Factory 提供 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Web Client Slots](../../../docs/subsystems/slots.zh.md)——分栏依赖的 list、keyed 与 owner props 语义。
- [`dsh-client-ui-chat`](../ui-chat/README.zh.md#scroll-ownership)——`conversation.chat.aside` 图层及其 `--dsh-chat-aside-gutter` 属性。
- [`dsh-client-ui-conversation`](../ui-conversation/README.zh.md#end-reserve)——会话标题栏工具区与主体的末端预留。
- [`dsh-client-ui-primitives`](../ui-primitives/README.zh.md#component-catalog)——`Button`、`Tooltip`、图标，以及模态层与输入法组合的判断。
- [`dsh-client-ui-workspace`](../ui-workspace/README.zh.md#workspace-folders)——环境行的按钮打开的编辑工作区对话框。

-----

<a id="model-experience"></a>
## 模型体验

无。本包为用户展示客户端已有的信息，不涉及任何 prompt、消息、schema、流或工具结果。

#### KV 缓存影响

无；本包从不组装或发送模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下限制定义的是当前包的约束，而非任务待办清单。

- **窄外框使用浮层而非停靠**——正文不会为面板变窄，因此默认正文宽度下 Chat 外框窄于约 1068px，或者正文被拖得很宽时，面板只以浮层显示。
- **嵌入的 Chat 视图不让位**——嵌入的正文跟随外框宽度，因此面板在其中只在留白本身放得下时停靠。
- **没有运行环境行**——客户端没有区分本机、SSH 主机或沙箱模式的会话级信息，因此「环境」分栏只显示工作区和会话的主目录。
- **工作区的其余目录在这里只读**——「环境」分栏把它们列在主目录行之后，并带目录菜单；添加、移除和调整顺序在该工作区的编辑工作区对话框里进行。
- **目录是否可用靠询问，不靠监视**——**不可用**标签反映 Host 最近一次的答案，在这些行挂载、目录列表变化或窗口重新获得焦点时取得。
- **不能隐藏分栏**——所有有内容的分栏都会显示；用户可以调整分栏顺序，但不能隐藏某个分栏。
- **调整顺序需要鼠标**——拖动使用浏览器的拖放，触摸不会触发拖放，面板也不提供用键盘调整顺序的方式。
- **分栏顺序只保存在一个浏览器里**——它存放在 `localStorage` 中，不会随用户到另一个浏览器或设备。
- **不能从其他视图切回 Chat**——`dsh-client-ui-conversation` 没有向插件开放视图选择，因此轨迹视图中的开关无法替用户切换到 Chat 视图。
- **浮层会出现在其会话的每个 Chat 视图中**——每个 Chat 视图实例（主正文区或嵌入的）都会渲染侧边层，因此同一会话同时显示在主正文区和嵌入的对话中时，两处都会显示浮层。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作语境——点击展开</summary>

无。

</details>
