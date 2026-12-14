---
description: "/side 命令在对话最新事件处分支出侧栏对话并在右侧栏打开，作为可选的实验插件。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-sidechat

[English](README.md) | 中文

## 概述

为输入框添加 **/side** 命令。它通过插件自己的 `sidechat.fork` Remote 在最新事件处创建分支，并在当前屏幕上对话的右侧栏中以 tab 打开子对话，包含 Chat 视图、输入框和消息操作。子对话 Session 记录 `origin: 'side'` 及其来源 Session，因此左侧栏不列出它，而来源的会话面板会列出它。默认 profile 不安装此插件。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将插件加入已初始化的 Web profile：

```sh
dsh plugin --profile web add @deepseek-ai/dsh-client-ui-sidechat
```

[补丁](cordis.patch.yml)在 Web 各层之后加入 `ui-sidechat` 行；没有配置项。用 `dsh plugin --profile web remove @deepseek-ai/dsh-client-ui-sidechat` 移除；已创建的 Session 仍可通过普通历史访问。

**/side** 出现在输入框的命令菜单中，并且始终作为命令被消费，因此输入的 `/side` 不会作为消息发给模型。它通过插件的 `sidechat.fork` Remote 分支，该 Remote 在 Host 观察到的最后一个事件处切分：正在运行的回合以其已完成的步骤被继承，并在子对话中由 fork 的合成结果收口，来源中排队的输入在子对话中被取消，来源的任务清单也在子对话中被清空，因此侧栏 tab 在侧栏对话自己写出清单之前不显示任务列表，子对话还会退出来源的 plan mode。Host 拒绝没有已开始回合的对话（例如空会话），插件提示当前会话还没有开始的轮次。子智能体会话会提示不能创建侧栏对话：它的子对话会继承委派的审批策略和 preset，却没有委派关系本身。侧栏对话也会提示同样的拒绝：侧栏对话不嵌套，侧栏对话的来源就是列出它的主对话，Host 同样拒绝这两种来源。每次 `/side` 都创建各自的侧栏对话。侧栏对话作为 tab 在屏幕上对话的右侧栏中打开。**分支到新对话**保持原有行为，并把主区域导航到子对话。

侧栏 tab 以对话图标（与输入框中 Session 引用相同的图标）显示子对话的实时标题，并像 subagent 侧栏聊天一样渲染 Chat 视图、输入框和消息操作；没有 Session 头部和视图切换。tab 打开在分隔线处；首页回溯到标记之前时，继承的消息保持隐藏。子对话自己的消息超过已加载的一页时保留**加载更早**，翻过分隔线后会显示继承的消息。tab 打开期间，在主区域打开同一个子对话也会被折叠。子对话像普通 fork 一样获得带编号的标题。关闭 tab 只关闭当前窗口的 tab；Session 及其历史仍然保存，但左侧栏不列出它们。已保存的 tab 在重新加载后重新打开；无法再保留其 Session 的 tab 会就地显示失败信息。

来源对话的会话面板在「子智能体」之后的「侧栏对话」分区中列出它的侧栏对话，方式与「子智能体」分区列出子智能体相同。每行显示子对话的实时标题，前面在侧栏对话等待审批、计划审阅或回答时为警示点，运行时为加载指示，其余情况显示对话图标；正在运行或等待的排在前面，其余按最近更新排序。不标记未读的完成，因为在 tab 里阅读侧栏对话不会确认已读。列表显示五行，其余的行由收起控件收起，前提是这样能收起两行或更多；悬停一行会显示其完整标题和状态。点击一行会在右侧栏以 tab 打开该侧栏对话，或显示已打开的 tab，并关闭面板的浮层，因此关闭的 tab 可以从这里重新打开。指针悬停在行上或行获得焦点时显示的「更多」按钮，以及行上的上下文菜单手势，会打开插件自己的 `sidechat` 菜单，提供重命名、复制 Session ID、归档和删除，且不显示快捷键提示，因为快捷键作用于主对话。归档会关闭该子对话已打开的侧栏 tab 并移除该行，归档提示只提供撤销，撤销会恢复该子对话并重新打开已关闭的 tab，不显示侧栏筛选操作；正在运行的侧栏对话会先询问是否停止其工作。删除在 Host 的会话存储支持删除且访问权限允许 `workspace/deleteSession` 时以错误色显示在归档之后，唤起 Workspace 的删除确认框和提示；Host 删除期间该行和该子对话已打开的侧栏 tab 会消失，删除失败时该行恢复。对话没有未归档的侧栏对话时该分区隐藏；在记录来源之前创建的侧栏对话不会出现在这里。

创建失败时在窗口顶部显示短暂通知；来源对话保持不变。编号标题设置失败的子对话仍会打开。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

[`src/index.ts`](src/index.ts) 是 Host 一半，即 `sidechat` Remote 服务。它的 `fork`（[`src/fork.ts`](src/fork.ts)）复制了 Session Controller 的 fork 并改为 side 语义：通过 `sessionQuery` 观察来源，拒绝子智能体或侧栏对话作为来源，在已有 `turn/start` 时切在最后一个已存储事件处（冷读在内存里补的收口事件不进入继承前缀），构建 fork seed，解析来源的 Workspace，组合 Agent preset，并以 `origin: 'side'` 和来源作为 `parentSession` 创建子对话；子对话的 setup 在挂载 preset 之前清空自己的 inbox 以保留随后的 `agent/created` 注入，挂载后再检查 `todos` 与 `plan` 投影（以及更早轮次留下的未完成 `todo/write`），仅在继承历史使其中之一仍生效时追加空的 `todo/write` 或非活动的 `plan/mode`，setup 失败则整个创建回滚。Host 持有每个创建出的子对话的 AgentHandle：Session 删除时的 `workspace/session-release` 会先排空该侧栏对话的子智能体后代再释放其 Agent，从而在删除预留 Session 之前关闭写句柄；挂载到 Workspace 失败的子对话在错误返回前被释放，卸载插件时也会释放仍持有的 Agent。它还注册 `sideConversations` [投影](src/projection.ts)，并在侧栏对话的 Agent 首次创建时（`agent/created` 且来源为 `startup`；恢复、清空或压缩宣布的是已记录过的侧栏对话）向来源 Session 追加一条 `plugin:client-ui-sidechat/forked` 记录——来源驻留时立即追加，来源为冷会话时先通过 Session Controller 恢复它——因此来源的日志是其侧栏对话唯一的持久记录；记录在创建返回之后追加，已经列出该侧栏对话的来源不再写入，无法恢复的来源会记入日志，其侧栏对话则不被列出。每条记录写明自己的来源，投影只折叠来源是本 Session 的记录，所以对话的普通 fork（随日志一起继承了这些记录）不会列出来源的侧栏对话；投影值通过普通的投影通道到达客户端：Session 列表行的 summary 块和控制流的帧。[Client 入口](src/client/index.ts)挂载生成的 `sidechat` Remote，然后由 [`mount.ts`](src/client/mount.ts) 通过 `commandUi` 注册 `/side` 命令、`shell.overlay` 中的根通知与[行操作对话框](src/client/dialogs.tsx)、[`ui-context-menu`](../../client/ui-context-menu/README.zh.md) 上由 `remoteAccess` 控制且不绑定快捷键 `commandId` 的 `sidechat` 目标菜单项（重命名、复制 Session ID、归档和删除；删除还要求 `sessionDelete` 能力，并调用 `uiWorkspace.requestSessionDelete`）、`sidechat` 资源提供者、`sidechat` 侧栏 tab 类型及其正文和标题，并在 `uiSession.sessionStatus` 服务存在时注册[会话面板分区](src/client/section.tsx)，它从 `projectionsBySession` 读取自己 Session 的 `sideConversations` 值，只按值选取这些成员的行、状态与归档标记，因此无关 Session 的变化不会让它重渲染，通过 `sidebarRight.openResource` 打开其中一行，并以同一个 opener id 把 `sidechat` 上下文菜单目标绑定到每一行的操作按钮与「更多」按钮上，使菜单关闭后焦点回到行按钮并在菜单打开期间保持悬浮卡片关闭。在插件加载之前就被持有的 Session 收到的投影没有这个键，所以 Client 入口在加载时把每个被持有的 Session 的投影再读一次。[控制器](src/client/control.ts)调用 `sidechat.fork`，通过 `session.rename` 按来源标题为子对话编号并跳过 Host 列出的标题已用的编号，然后对用户操作时屏幕上的 Session 调用 `sidebarRight.openResourceIn`；它还通过 `session.rename` 执行重命名、复制 Session ID，监听 `workspaces.list` 与 `sidebarRight.openTabs`（以微任务推迟关闭，使外层布局提交先完成）自动关闭已归档或正在删除的子对话打开的侧栏 tab，并通过 `uiWorkspace` 归档或恢复侧栏对话，遇到 `workspace/session-active` 时打开停止并归档确认框，并在归档成功后发布不带侧栏筛选按钮的撤销通知，撤销时同时重新打开已关闭的 tab。[资源提供者](src/client/resource.ts)在子对话已归档时跳过保留并以微任务关闭该 tab，其余情况在 tab 生命周期内带 `conversation` facet 保留子 Session，通过 [Conversation 绑定](../../client/ui-conversation/README.zh.md#inherited-history-fold)折叠其继承历史直到释放，并对格式错误的地址或获取失败产生失败帧。[tab 正文](src/client/views.tsx)通过 `SessionProvider` 绑定保留的引用，并以 `embedded` 变体、固定 Chat 视图且不显示 Hero 渲染 [`ui-conversation`](../../client/ui-conversation/README.zh.md) 的 `conversation.content` Factory，同时铺上输入框遮罩所渐隐到的 base 背景并隔离自身的层叠上下文，使浮动面板的缩放角柄保持在输入框之上。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验包](../README.zh.md) — 发布与隔离策略。
- [Conversation UI](../../client/ui-conversation/README.zh.md) — 侧栏 tab 渲染的 `conversation.content` Factory。
- [会话面板](../../client/ui-session-panel/README.zh.md) — 侧栏对话列表使用的分区、行标记和收起控件。
- [右侧栏](../../client/ui-sidebar-right/README.zh.md) — tab 类型、资源地址与保存的窗口布局。

-----

<a id="model-experience"></a>
## 模型体验

无，此插件自身不注册工具、提示词段或模型消息：子对话的继承前缀与合成收口结果与普通 fork 一致，空的 `todo/write` 记录是不进入模型的日志状态，非活动的 `plan/mode` 记录仅在来源处于 plan mode 时由 `plan-mode` 自己的状态提示段读取，追加到来源的 `plugin:client-ui-sidechat/forked` 记录则是模型可见表面之外的可忽略插件记录。

#### KV Cache 影响

来源不在 plan mode 时无影响；退出来源活动的 plan mode 时，子对话系统提示词中 `plan-mode` 的状态段会随之更新。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **窗口本地 tab** — 打开的侧栏 tab 属于当前窗口保存的侧栏布局；连接同一 Host 的另一个窗口不显示子对话。
- **更早的侧栏对话不会列出** — 在本 Host 一半把侧栏对话记录到来源之前创建的侧栏对话，在来源上没有记录，因此没有会话面板会列出它；关闭其 tab 之后没有回到它的入口。
- **没有任何界面列出已归档的侧栏对话** — 归档会关闭它已打开的侧栏 tab，会话面板不再列出它，左侧栏也从不列出侧栏对话，因此只有归档提示中的撤销能恢复它并重新打开关闭的 tab；Session 及其历史仍然保存。
- **fork 响应丢失** — 如果 Host 创建子对话后响应丢失，子对话仍然保存，但没有打开的 tab 和左侧栏行，通知会报告失败。
- **在已打开的页面上启用插件** — Host 不会把新注册的投影推送给已连接的客户端，所以 Client 入口在加载时把每个被持有的 Session 的投影再读一次。启用插件之前页面已经完整读取过投影的 Session（例如打开过其子智能体切换菜单的会话）会沿用那次读取，要刷新页面之后才列出它的侧栏对话。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
