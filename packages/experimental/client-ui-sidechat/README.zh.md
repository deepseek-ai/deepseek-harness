---
description: "/side 命令在对话最新事件处分支出侧边对话并在右侧栏打开，作为可选的实验插件。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-sidechat

[English](README.md) | 中文

## 概述

新增 **/side** 命令、右侧栏开始页的**侧边对话**入口卡片、消息选区悬浮胶囊的**侧边对话**操作，以及 `sidechat.new` 快捷键（macOS 为 `⌥ ⌘ S`，Windows 为 `Ctrl + Alt + S`）。各入口都通过 `sidechat.fork` 在最新事件处创建分支，并在当前屏幕上对话的右侧栏中以 tab 打开子对话，包含 Chat 视图、输入框和消息操作。子对话记录 `origin: 'side'` 及其来源 Session，因此左侧栏不列出它，而来源的会话面板会列出它。默认 profile 不安装此插件。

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

**/side** 出现在输入框的命令菜单中，并且始终作为命令被消费，因此输入的 `/side` 不会作为消息发给模型。在主对话中选中消息文本时，选区悬浮胶囊会在**引用文本**右侧追加**侧边对话**按钮，点击后创建新的侧边对话并将所选文本作为引用块预填到其输入框草稿中。右侧栏开始页在「浏览器」之后提供**侧边对话**卡片，点击后用新子对话 tab 替换开始页 tab；`sidechat.new` 快捷键（macOS 为 `⌥ ⌘ S`，Windows 为 `Ctrl + Alt + S`）则可在页面、输入区或终端焦点下为屏幕上的对话创建分支（聚焦在开始页时替换该 tab，其余情况在仍打开的目标停靠窗格打开）。

各入口都通过插件的 `sidechat.fork` Remote 分支，在 Host 观察到的最后一个事件处切分：正在运行的回合以其已完成的步骤被继承，并在子对话中由 fork 的合成结果收口；来源中排队的输入在子对话中被取消，任务清单与目标被清空，并退出来源的 plan mode，因此侧栏 tab 启动时不继承任务列表或 GoalBar。Host 拒绝没有已开始回合的对话（例如空会话），插件提示当前会话还没有开始的轮次。子智能体会话不能创建侧边对话（避免继承没有委派关系的审批策略和 preset），侧边对话也不支持嵌套创建，因此子智能体与侧边对话内的选区胶囊不显示**侧边对话**按钮，两端也会拒绝这两种来源。每次发起都创建各自的侧边对话并在当前屏幕对话的右侧栏中以 tab 打开，**分支到新对话**则保持将主区域导航到子对话的原有行为。

侧栏 tab 在侧边对话等待审批、计划审阅或回答时显示警示点，运行时显示加载指示，其余情况显示对话图标（与输入框中 Session 引用相同的图标），与会话面板中的行状态一致，后接子对话的实时标题，并渲染 Chat 视图、输入框和消息操作；没有 Session 头部和视图切换。当来源主对话未归档时，侧边对话自身产生的每条已定稿助手回复（位于继承历史分隔线下方）的操作栏都会提供**引用到主对话**，把该回复以引用块写入来源主对话的输入框草稿，并在右侧栏处于全屏状态时退出全屏。tab 打开在分隔线处；首页回溯到标记之前时，继承的消息保持隐藏。子对话自己的消息超过已加载的一页时保留**加载更早**，翻过分隔线后会显示继承的消息。tab 打开期间，在主区域打开同一个子对话也会被折叠。创建侧边对话时，Host 只在该来源自己的侧边对话范围内按当前界面语言为活跃或已记录的侧边对话分配默认初始标题（首条为 `侧边对话`，其后依次为 `侧边对话 (1)`、`侧边对话 (2)`…）。当某条侧边对话在当前窗口的最后一个可见 tab 被关闭，而它还没有产生本会话的消息、轮次、压缩或已记录命令时（包括只有输入框草稿文本、引用块或附件，或重载后被唤醒的情况），插件会在 Host 的 Session 存储支持删除且访问允许 `workspace/deleteSession` 时通过 `sidechat.deleteUnused` 静默永久删除它，不弹 Toast，且未记录的空白对话不再占用标题序号；已发出过消息后关闭 tab 则只关闭当前窗口的 tab，Session 及其历史仍保留在来源的会话面板中。已保存的 tab 在重新加载后重新打开；无法再保留其 Session 的 tab 会就地显示失败信息。

侧边对话发出消息、开始轮次、执行已记录命令或开始压缩后，来源对话的会话面板会在「子智能体」之后的「侧边对话」活动分区（`id: 'sidechat'`、`order: 220`）中列出未归档的已使用侧边对话（尚未使用的空白 tab 不列出），由面板根据本包注册的 [`sessionPanelActivities`](../../client/ui-session-panel/README.zh.md#session-island) 活动渲染（等待审批、计划审阅或回答时为 `attention`，运行时为 `running`，其余为 `done`），运行中或待处理的侧边对话会在顶栏会话岛中按用户的分栏顺序展示对话图标与数量。活跃对话排在已结束记录之前并按最近更新排序；不标记未读的完成，因为在 tab 里阅读侧边对话不会确认已读。每行显示状态指示、子对话的实时标题与行尾右上跳转箭头；悬停一行会显示其完整标题、状态与时间。点击一行会在右侧栏以 tab 打开该侧边对话，或显示已打开的 tab，并关闭面板的浮层，因此关闭的 tab 可以从这里重新打开。行上的上下文菜单手势会打开插件自己的 `sidechat` 菜单，提供重命名、复制 Session ID 和删除，且不显示快捷键提示，因为快捷键作用于主对话。菜单不提供归档，因为没有列表显示已归档的侧边对话，归档后的侧边对话既无法恢复也无法删除。删除位于分隔线之后的独立分组，使用错误色，仅在 Host 的 Session 存储支持删除且访问允许 `workspace/deleteSession` 时提供；它会打开 Workspace 的删除确认与通知，确认框询问“是否删除此侧边对话？”并说明来源主对话不受影响；Host 删除期间该行及该子对话已打开的侧栏 tab 都会消失，删除失败则恢复该行。对话没有未归档的已使用侧边对话时该分区隐藏；在记录来源之前创建的侧边对话不会出现在这里。

创建失败时在窗口顶部显示短暂通知；来源对话保持不变。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

[`src/index.ts`](src/index.ts) 是 Host 一半，即 `sidechat` Remote 服务。它的 `deleteUnused`（[`src/unused.ts`](src/unused.ts)）跳过已归档或正在删除（`workspaceRegistry.isSessionBlocked`）以及存储不支持删除 Session 的侧边对话，在 Host 观察侧边对话分支后的事件区间，当不存在分支后轮次、用户消息、已记录命令、压缩或用户收件箱提交（`isSideUsageEvent`）时（忽略冷恢复写入的 `session/end-seed` 标记、切换模型、重命名与非用户注入），调用 `workspaceRegistry.deleteSession` 将其删除；被其他进程占用的侧边对话保持不变。它传入的 `precondition` 在写入删除标记的同一次注册表写操作中重新检查阻塞状态与使用事件并询问 `workspace/session-activity`，因此删除等待期间出现的使用、运行中的工作或归档都会让该侧边对话保留。它的 `fork`（[`src/fork.ts`](src/fork.ts)）复制了 Session Controller 的 fork 并改为 side 语义：按来源 Session 串行执行分支，通过 `sessionQuery` 观察来源，拒绝子智能体、侧边对话以及正在删除的来源（`session/deleting`），在返回该拒绝之前删除在删除冻结集合之后发布的子对话，在已有 `turn/start` 时切在最后一个已存储事件处（冷读在内存里补的收口事件不进入继承前缀），构建 fork seed，解析来源的 Workspace，按该来源已记录与未归档驻留的侧边对话数量分配统一的初始标题（首条为 `titlePrefix`，其后为 `${titlePrefix} (n)`），组合 Agent preset，并以实时的 `agentDefaultModel` getter（`provider`、`model`、`reasoningEffort`）、`origin: 'side'` 和来源作为 `parentSession` 创建子对话。子对话的 setup 在挂载 preset 之前清空自己的 inbox 并通过 `sessionTitle.rename` 写入初始标题以保留随后的 `agent/created` 注入，挂载后再检查 `todos`、`plan` 与 `goal` 投影（以及更早轮次留下的未完成 `todo/write`），仅在继承历史使其中之一仍生效时追加空的 `todo/write`、非活动的 `plan/mode` 或 `clear` `goal/change`；setup 失败则整个创建回滚。Host 持有每个已创建子对话的 Agent handle：`forkSideConversation` 在 Workspace 挂接完成之前通过 `onCreated` 报告已发布的子对话，`workspace/session-release` 会清理该侧边对话的子智能体后代并释放其 Agent，使写句柄在删除预留该 Session 之前关闭；挂接失败的子对话在错误返回前被释放，`agent/disposed` 会移除在别处释放的 handle，插件卸载时释放所有仍持有的 handle。[`src/policy.ts`](src/policy.ts) 紧跟 `PLAN_POLICY` 之后注册 `sidechat:policy` 系统提示词分段，仅当 `session.header.origin === 'side'` 时输出默认只读指引，使 `dsh-system-prompt` 在侧边对话首轮接纳一次增量消息、在普通主对话从侧边历史分支出来时撤回指引，并在插件卸载时发送停用说明。

Host 一半还注册 `sideConversations` [投影](src/projection.ts)，并在侧边对话首次记录分支后使用事件（`turn/start`、`user/message`、`command/run`、`compaction/*` 或用户 `agent/inbox/spliced`）时向来源 Session 追加一条 `plugin:client-ui-sidechat/forked` 记录——来源驻留时立即追加，来源为冷会话时先通过 Session Controller 恢复它——使未使用的空白 tab 不出现在会话面板中，且来源日志成为已使用侧边对话唯一的持久记录。写入按来源串行，已列出该子对话的来源不再重复写入，无法恢复的来源记入日志且其子对话不被列出。卸载时先取消订阅 `session/event` 并停止接纳新的 `fork` 与 `deleteUnused`，排空在途分支与待写入的来源记录，最后释放投影。每条记录写明自己的来源，投影只折叠来源是本 Session 的记录，因此普通 fork 虽继承日志但不会列出来源的侧边对话；投影出的 id 列表通过 Session 列表 summary 与控制流帧送达客户端。

[Client 入口](src/client/index.ts)挂载生成的 `sidechat` Remote，然后由 [`mount.ts`](src/client/mount.ts) 通过 `commandUi` 注册 `/side` 命令、`sidechat.new` 快捷键、`shell.overlay` 中的根通知与[重命名对话框](src/client/dialogs.tsx)、[`ui-context-menu`](../../client/ui-context-menu/README.zh.md) 上由 `remoteAccess` 控制且不绑定快捷键 `commandId` 的 `sidechat` 目标菜单项（重命名、复制 Session ID 和删除；删除还需 `sessionDelete` 能力并调用 `uiWorkspace.requestSessionDelete`）、`sidechat` 资源提供者、`sidechat` 侧栏 tab 类型（含 `order: 40` 的开始页条目与 [`SidechatGuideArtwork`](src/client/guide.tsx)）及关闭处理器、`sidebar.right.tab.guide.entry` 中的 [`SidechatGuideEntry`](src/client/guide.tsx)、tab 正文和标题、`conversation.chat.assistant-actions` 中的 `sidechat.insert` 条目、`conversation.chat.selection-actions` 中的 `sidechat.selection` 条目（仅在主对话展示），以及 `conversation.session.panel.activity.icon` 中的 [`SidechatActivityIcon`](src/client/section.tsx)（`key: 'sidechat'`）。在 `uiSession.sessionStatus` 与 `sessionPanelActivities` 服务存在期间，它注册 [`sidechat` 活动](src/client/section.tsx)（`order: 220`），将各 Session 在 `projectionsBySession` 中未归档的 `sideConversations` 与实时状态投影为 `SessionPanelActivityItem` 行，其缓存的 `goto` 回调通过 `sidebarRight.openResource` 打开子对话，`contextMenu` 目标绑定 `sidechat` 菜单。由于插件加载前已被持有的 Session 缺少该投影键，Client 入口在加载时会为每个已持有 Session 刷新一次投影。

[控制器](src/client/control.ts)带当前界面语言的 `title` 前缀调用 `sidechat.fork`（转发来自 [`SidechatGuideEntry`](src/client/guide.tsx) 的开始页 tab 替换选项，并在 `forkFromTarget` 子对话准备打开时重新核对停靠窗格目标是否有效），等待子对话出现在客户端 Session 列表，携带选区初始引用时短暂持有 `connection: false` 引用把引用块写入子对话草稿并在 `sidebarRight.openResourceIn` 同步建立 tab 引用后立即释放，按需将主区域切回来源主对话以将已定稿回复引用到其输入框草稿并退出右侧栏全屏，通过 `session.rename` 执行重命名、复制 Session ID，以微任务监听 `workspaces.list` 与 `sidebarRight.openTabs` 自动关闭已归档或正在删除的子对话的侧栏 tab，并在侧边对话于当前窗口最后一个可见 tab 关闭时请求 `sidechat.deleteUnused` 静默删除未使用的侧边对话。[资源提供者](src/client/resource.ts)在子对话已归档时跳过保留并以微任务关闭该 tab，其余情况在 tab 生命周期内带 `conversation` facet 保留子 Session，通过 [Conversation 绑定](../../client/ui-conversation/README.zh.md#inherited-history-fold)折叠继承历史直到释放，并对非法地址或获取失败产生失败帧。[tab 正文](src/client/views.tsx)通过 `SessionProvider` 绑定保留的引用，以 `embedded` 活动态、固定 Chat 视图且不显示 Hero 渲染 [`ui-conversation`](../../client/ui-conversation/README.zh.md) 的 `conversation.content` Factory，贡献回复引用与选区胶囊按钮，并铺上输入框遮罩渐隐到的 base 背景、隔离自身层叠上下文以使浮动面板的缩放角柄保持在输入框之上。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验包](../README.zh.md) — 发布与隔离策略。
- [Conversation UI](../../client/ui-conversation/README.zh.md) — 侧栏 tab 渲染的 `conversation.content` Factory。
- [会话面板](../../client/ui-session-panel/README.zh.md) — 侧边对话列表使用的 `sessionPanelActivities` 服务与统一活动渲染器。
- [右侧栏](../../client/ui-sidebar-right/README.zh.md) — tab 类型、资源地址与保存的窗口布局。

-----

<a id="model-experience"></a>
## 模型体验

### 侧边对话策略系统提示词

#### 模型看到什么

[`src/policy.ts`](src/policy.ts) 注册 `sidechat:policy`，仅在 `session.header.origin === 'side'` 时返回提示文本。侧边对话运行首轮时，`dsh-system-prompt` 将该分段作为 `system/message` 增量消息接纳一次（在不支持对话中途系统消息的路线上渲染为 `<system-reminder>`）；当普通主对话从已接纳 `sidechat:policy` 的历史分支出来时，`dsh-system-prompt` 输出下方的自然语言撤回说明（若后续又从该主对话再次开启侧边对话，则抑制通用替换前缀），卸载插件则输出解除默认只读约束的停用说明（`todo/write`、`goal/change` 与 `plugin:client-ui-sidechat/forked` 始终位于模型请求之外，非活动的 `plan/mode` 仅在来源处于 plan mode 时由 `plan-mode` 的状态段读取）。

##### 生效中的 `sidechat:policy` 分段

```markdown
This is a side conversation forked from the main conversation at the point above.
Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.
Answer the user's side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.
```

##### 非侧边分支上的撤回说明

```markdown
The earlier side-conversation read-only default no longer applies; handle requests under this session's normal permissions and instructions.
```

##### 插件卸载时的停用说明

```markdown
The earlier side-conversation read-only default no longer applies; handle requests under this session's normal permissions and instructions.
```

#### Token 影响

在普通对话中以及侧边对话运行首轮之前均为零 token；一旦接纳，该增量消息保留在侧边对话历史中，后续每次切出 side origin 或卸载插件只追加一条简短的撤回或停用说明。

#### KV Cache 影响

仅追加；`sidechat:policy` 的首次接纳、普通分支上的撤回以及插件卸载时的停用都在继承的可复用请求前缀之后追加系统增量消息，不改写已有指令前缀（退出来源活动的 plan mode 同样只在该轮追加 `plan-mode` 的状态更新）。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **窗口本地 tab** — 打开的侧栏 tab 属于当前窗口保存的侧栏布局；连接同一 Host 的另一个窗口不显示子对话，在一个窗口关闭未使用侧边对话的当前窗口最后一个可见 tab 会将其删除并关闭另一窗口为该子对话打开的 tab，且 Host 重启后仍处于冷持久化状态的未使用侧边对话不参与下一条初始标题编号计数。
- **更早的侧边对话不会列出** — 在本 Host 一半把侧边对话记录到来源之前创建的侧边对话，在来源上没有记录，因此没有会话面板会列出它；关闭其 tab 之后没有回到它的入口。
- **没有任何界面列出已归档的侧边对话** — 归档 Workspace 的全部会话，以及旧版本的行归档或关闭未使用 tab，都会归档侧边对话；会话面板不列出它们，左侧栏也从不列出侧边对话，因此没有入口可以恢复或删除它们，而其 Session 及历史仍然保存。
- **不支持删除的存储会保留未使用的侧边对话** — Host 的 Session 存储不能删除 Session 时，关闭未使用侧边对话的最后一个 tab 会让它继续保存且不被列出，其行菜单也不提供删除。
- **fork 响应丢失** — 如果 Host 创建子对话后响应丢失，子对话仍然保存，但没有打开的 tab 和左侧栏行，通知会报告失败。
- **在已打开的页面上启用插件** — Host 不会把新注册的投影推送给已连接的客户端，所以 Client 入口在加载时把每个被持有的 Session 的投影再读一次。启用插件之前页面已经完整读取过投影的 Session（例如打开过其子智能体切换菜单的会话）会沿用那次读取，要刷新页面之后才列出它的侧边对话。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
