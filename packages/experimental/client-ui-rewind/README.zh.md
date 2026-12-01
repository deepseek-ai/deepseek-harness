---
description: "已发送消息上的撤回操作从该消息之前起，在接替当前对话的新 Session 里继续对话，作为可选的实验插件。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-rewind

[English](README.md) | 中文

## 概述

为每条已发送的消息添加**撤回**操作。它通过插件自己的 `rewind.rewind` Remote 在该消息所在回合之前的已完成前缀处分支对话，按来源为子对话设置标题，打开它，并归档该对话、停止其运行中的工作，由子对话在没有这条消息的情况下接替它继续。子对话是带继承前缀的 Session，`origin: 'rewind'`、以来源为 parent；被撤回的消息及其后的内容仍可在归档的来源中查看。默认 profile 不安装此插件。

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
dsh plugin --profile web add @deepseek-ai/dsh-client-ui-rewind
```

[补丁](cordis.patch.yml)在已发布的 Web 各层之后加入 `rewind` 行；没有配置项。用 `dsh plugin --profile web remove @deepseek-ai/dsh-client-ui-rewind` 移除；回退过和已归档的 Session 仍可通过普通历史和归档列表访问。

**撤回并从此处重来**出现在第一轮之后的每条已发送消息下方的**复制**旁边；第一轮中的消息或不在任何回合中的消息不提供该操作，而后续回合内的 steering 消息会撤回所在回合。只有当前 Peer 能对该 Session 调用 `rewind/rewind` 且 Session 是主对话时才提供它；在子智能体会话或侧栏对话里它不出现，因为 Host 拒绝这些来源。点击后通过 Remote 撤回：撤回进行期间该 Session 的所有撤回控件一起禁用，因此一个 Session 一次只撤回一条，子对话通过 `session.rename` 获得来源当前的标题（与分支操作为其子对话设置标题的方式相同），等 Host 把子对话列入列表后在主区域打开它且输入框为空，与侧栏对话打开其子对话的方式相同；若撤回进行期间主区域已切到别的 Session，则那个 Session 保持打开，子对话只列入列表。被拒绝的撤回在控件旁显示**无法撤回这条消息**直到下一次尝试，同时保持操作行可见，对话保持打开；拒绝原因记入浏览器控制台。Workspace 挂接失败的子对话仍会打开，标题被拒绝时子对话保留继承的标题；当 `sourceArchived` 为 `false` 时，Client 会以 `stopActivity` 重试归档来源，若重试仍失败则记录错误。

`rewind.rewind({ sessionId, retractedUserMessageId })` 指定对话和要撤回的 `user/message`，返回 `{ newSessionId, sourceArchived }`：子对话标识与来源归档是否生效。子对话继承该消息所在回合之前的已完成前缀：到该回合之前最后一个 `turn/end` 为止的日志，加上其后的独立事件，与普通 fork 选取最新已完成前缀的规则相同，因此继承前缀不会以承载被撤回消息的排队插入开头。回合内发送的消息（例如 steering 消息）会撤回承载它的整个回合；不在任何回合里的消息（例如最后一个回合结束后的压缩摘要）不能撤回。来源在更早的回合运行期间排队的消息仍留在继承的队列里，子对话在 setup 之前把它取消，所以被撤回的消息不会再次运行。子对话加入来源的 Workspace，沿用其工作目录和 Agent preset，Chat 不在其中画继承历史分隔线：继承的历史就是这段对话自己的。由调用方为它设置标题并打开，与分支操作为其子对话设置标题的方式相同。子对话发布之后，来源被归档并停止运行中的工作，从而离开侧边栏进入归档列表，可从那里恢复。归档失败记入日志并通过 `sourceArchived: false` 返回，来源仍在列表里、可能还在运行；子对话照常返回。子对话的 `origin: 'rewind'` 和 `parentSession` 指明来源，读者沿它穿过已归档的来源追溯谱系。回退结束后来源可以再次回退。

Host 以 `rewind/in-flight` 拒绝正在回退中的来源，因此两个按钮或两个页面不会同时回退同一来源；以 `session/fork-unavailable` 拒绝不在任何回合中或所在回合之前没有已结束回合的消息；以 `gateway/bad-request` 拒绝子智能体会话或侧栏对话，因为子对话无法接替它们；以 `session/not-found` 拒绝未知的 Session。Workspace 挂接失败的子对话已经发布，以 `session/workspace-attach-failed` 报告，来源不归档。任何拒绝都不会创建子对话。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

[`src/index.ts`](src/index.ts) 是 Host 一半，即 `rewind` Remote 服务；其 `rewind` 通过 [`src/fork.ts`](src/fork.ts) 分支，再通过 Workspace registry 以 `stopActivity` 归档来源，并返回 `{ newSessionId, sourceArchived }`。该 fork 通过 `sessionQuery` 观察来源，拒绝子智能体或侧栏对话作为来源，定位被撤回的 `user/message` 及其之前的 `turn/start`，要求其前存在已结束的 `turn/end` 并把切点延伸到其后的独立事件、在第一条排队输入处停下，沿父谱系解析来源所属的 Workspace，组合 Agent preset，在切点处以 `origin: 'rewind'` 和以来源为 `parentSession` 调用 `SessionData.fork` 分支，再通过 `agents.createFromData` 发布子对话；子对话的 setup 在挂载 preset 之前清空自己的 inbox，因此之后的 `agent/created` 注入得以保留，清空失败则整个创建回滚。生成的 [`/remote`](package.json) 入口携带 Client 插件要挂载的 Remote 定义。[Client 入口](src/client/index.ts)挂载生成的 `rewind` Remote，然后由 [`mount.ts`](src/client/mount.ts) 注册字典和 `conversation.chat.user-actions` 中的[操作](src/client/RetractAction.tsx)，其 owner props 携带消息 id 与解析出的回合号；注入的动作调用 Remote，把子对话改名为 Client 列出的来源标题，在 `sourceArchived` 为 `false` 时重试归档来源，等待 Client 列出子对话，并在主区域仍显示来源或没有 Session 时（从列表的 `mainView` 保留读出）通过 `uiWorkspace.openSession` 打开它；作用域释放之后到达的响应不做任何事。一个 Session 一次只运行一次撤回：`Retraction` 通过作为槽位 hook `retracting` 暴露的 `SnapshotStore` 发布进行中的 Session 集合，对同一 Session 的第二次请求加入进行中的那次撤回而不再调用 Remote，控件从 `useRetracting` 选择状态从而一起禁用，而失败提示留在发起的那个控件旁。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验包](../README.zh.md) — 发布与隔离策略。
- [Chat UI](../../client/ui-chat/README.zh.md) — 操作行以及该操作加入的 `conversation.chat.user-actions` 槽位，以及回退子对话省略的继承历史分隔线。
- [Session Controller](../../api/session-controller/README.zh.md) — 回退切点所遵循的普通 fork 已完成前缀规则与 `data.fork()` 路径。
- [Session](../../core/session/README.zh.md) — `SessionData.fork()` 与 Session origin `rewind`。
- [侧栏对话](../client-ui-sidechat/README.zh.md) — 插件自有 fork 的组合与 setup 前清空 inbox 方式。
- [Workspace](../../workspace/workspace/README.zh.md) — 停止来源运行中工作的归档。

-----

<a id="model-experience"></a>
## 模型体验

无，此插件不添加面向模型的输入：子对话是普通 fork，其继承前缀由 Session fork 记录；被取消的继承输入是 inbox splice，不在模型可见的表面之内。

#### KV Cache 影响

无；此包不修改模型请求。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **没有确认步骤** — 操作立即归档来源并停止其运行中的回合；归档可从归档列表恢复，提示文字说明了这一效果。
- **不回填输入框** — 被撤回消息的文本与附件不会放回子对话的输入框；它们仍可在归档的来源中查看。
- **工作区文件改动留在磁盘上** — 回退只分支 Session 日志，不会回滚被撤回回合期间在文件系统或外部环境产生的副作用。
- **Remote 响应丢失** — 如果 Host 放置子对话之后响应丢失，子对话仍然保存并列出，而页面在离开之前仍显示已归档的来源。
- **切点之后记录的关系留在来源上** — 归档的来源保留记录在它身上的一切；折叠 Session 事件的插件只看到保留在子对话继承前缀中的记录。
- **归档失败时两个 Session 并存** — 子对话发布后若 Host 归档与 Client 重试都失败，来源仍与子对话并列显示、可能还在运行，两次失败都记入日志。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
