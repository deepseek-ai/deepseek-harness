---
description: "/side 命令在对话最后一个已完成回合处分支出侧栏对话并在右侧栏打开，作为可选的实验插件。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-sidechat

[English](README.md) | 中文

## 概述

为输入框添加 **/side** 命令。它通过普通的 Session fork 在最后一个已完成回合处创建分支，并在当前屏幕上对话的右侧栏中以 tab 打开子对话，包含 Chat 视图、输入框和消息操作。子对话 Session 记录 `origin: 'side'` 及其来源 Session，因此左侧栏不列出它，而来源的会话面板会列出它。默认 profile 不安装此插件。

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

**/side** 出现在输入框的命令菜单中，并且始终作为命令被消费，因此输入的 `/side` 不会作为消息发给模型。它像普通 fork 省略切点一样分支，由 Host 选取最后一个已完成的回合及其后的独立事件；正在运行的回合留在来源中。Host 拒绝没有已完成回合的对话（例如空会话或仍在第一个回合中的会话），插件提示当前会话没有已结束的轮次。子智能体会话会提示不能创建侧栏对话：它的子对话会继承委派的审批策略和 preset，却没有委派关系本身。侧栏对话也会提示同样的拒绝：侧栏对话不嵌套，侧栏对话的来源就是列出它的主对话，Host 同样拒绝这两种来源。每次 `/side` 都创建各自的侧栏对话。侧栏对话作为 tab 在屏幕上对话的右侧栏中打开。**分支到新对话**保持原有行为，并把主区域导航到子对话。

侧栏 tab 以分支图标显示子对话的实时标题，并像 subagent 侧栏聊天一样渲染 Chat 视图、输入框和消息操作；没有 Session 头部和视图切换。tab 打开时显示继承历史分隔线以下子对话自己的消息；上方的**加载更早**把继承的历史翻页载入。子对话像普通 fork 一样获得带编号的标题。关闭 tab 只关闭当前窗口的 tab；Session 及其历史仍然保存，但左侧栏不列出它们。已保存的 tab 在重新加载后重新打开；无法再保留其 Session 的 tab 会就地显示失败信息。

来源对话的会话面板在「子智能体」之后的「侧栏对话」分区中列出它的侧栏对话，方式与「子智能体」分区列出子智能体相同。每行显示分支图标、子对话的实时标题，运行时显示加载指示；正在运行的排在前面，其余按最近更新排序。列表显示五行，其余的行由收起控件收起，前提是这样能收起两行或更多；悬停一行会显示其完整标题以及是否在运行。点击一行会在右侧栏以 tab 打开该侧栏对话，或显示已打开的 tab，并关闭面板的浮层，因此关闭的 tab 可以从这里重新打开。对话没有侧栏对话时该分区隐藏；在记录来源之前创建的侧栏对话不会出现在这里。

创建失败时在窗口顶部显示短暂通知；来源对话保持不变。编号标题设置失败的子对话仍会打开。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

[`src/index.ts`](src/index.ts) 是惰性的 Host 发现入口；插件不添加 Host 服务、Remote 或 Session 事件。[Client 入口](src/client/index.ts)通过 `commandUi` 注册 `/side` 命令、`shell.overlay` 中的根失败通知、`sidechat` 资源提供者、`sidechat` 侧栏 tab 类型及其正文和标题，并在 `uiSession.sessionStatus` 服务存在时注册[会话面板分区](src/client/section.tsx)，它读取注册时绑定的、插件自己的[侧栏分组](src/client/side-groups.ts)里本 Session 的条目，并通过 `sidebarRight.openResource` 打开其中一行。分组从第一次就绪的 Session 列表填充；之后 `/side` 创建的子对话立即加入其来源，Host 通过 `api-session/added` 宣布的侧栏对话随之加入，被移除的 Session 通过 `api-session/removed` 离开。新连接会整体替换列表而不重放这些事件，因此 `connection/reset` 时分组会从重连刷新发布的每一份列表重新填充，Host 离线时被移除的成员也由此回来。于是一个面板只读一个分组而不是整个列表，分组在成员变化之前保持同一引用。[控制器](src/client/control.ts)不传切点、以 `origin: 'side'` 和 `increaseTitle` 调用 `sessions.fork`，Host 因此把来源记录为子对话的 `parentSession`，然后对用户操作时屏幕上的 Session 调用 `sidebarRight.openResourceIn`；若该主 Session 的 store 已释放，打开操作不做任何事，源对话的会话面板仍列出该子对话。[资源提供者](src/client/resource.ts)在 tab 生命周期内带 `conversation` facet 保留子 Session，并对格式错误的地址或获取失败产生失败帧。[tab 正文](src/client/views.tsx)通过 `SessionProvider` 绑定保留的引用，并以 `embedded` 变体、固定 Chat 视图且不显示 Hero 渲染 [`ui-conversation`](../../client/ui-conversation/README.zh.md) 的 `conversation.content` Factory。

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

无，此插件不添加面向模型的输入：子对话是普通 fork，其继承前缀已由 Session fork 记录。

#### KV Cache 影响

无；此包不修改模型请求。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **窗口本地 tab** — 打开的侧栏 tab 属于当前窗口保存的侧栏布局；连接同一 Host 的另一个窗口不显示子对话。
- **更早的侧栏对话不被列出** — 在 header 记录来源之前创建的侧栏对话没有 `parentSession`，因此没有会话面板列出它；关闭其 tab 后，没有入口能回到它。
- **fork 响应丢失** — 如果 Host 创建子对话后响应丢失，子对话仍然保存，但没有打开的 tab 和左侧栏行，通知会报告失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
