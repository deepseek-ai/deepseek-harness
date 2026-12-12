# Agent Note: 分层的 Session fork：分支、回退、编辑与侧栏对话

Status: proposed

[English](2026-11-30-layered-session-fork.md) | 中文

## 问题

一次 fork 会创建一个新的 Session（子 Session），它的事件日志以另一个 Session（来源）最前面一段事件开头，这些事件或以共享前缀的方式链接，或被复制。有四个对话功能使用 fork：给对话建分支、回退对话、编辑更早的消息，以及打开侧栏对话。

#9063 已经合入了 [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts)、`agents.createFromData` 并移除了 `SessionStore.fork`，同时把 Session Controller 的 [fork 命令](../../../../packages/api/session-controller/src/commands.ts)迁到了新接口上。当前主干代码与在途 PR 中仍存在四个结构性问题：

1. 存储层仍然接收完整的子日志。`ReadonlySessionData.fork` 构造全量 `seed` 数组，经 `SessionDataService.create` 传给 [`SessionPersistence.create`](../../../../packages/session/session-persistence/src/index.ts) 的 `parentSource.events`。SQLite 后端本来就会丢弃前 `endSeq` 个事件并直接链接父 Segment；而 JSONL 后端原样写入 `parentSource.events`，既未排空活跃的父写入方，也未校验父日志是否存在及长度是否足够。
2. Session Controller 之外的调用方（如[侧栏对话 fork](../../../../packages/experimental/client-ui-sidechat/src/fork.ts)）仍绕过 `ReadonlySessionData.fork`，手动切分全量 `seed` 连同 `parentSource` 传给 `agents.create`。
3. `ReadonlySessionData.fork` 仍允许切点指向只读打开时在内存里临时补出的 `interrupted` 收尾事件，导致子 Session 的 `inheritedEventCount` 大于它实际共享的 `parentSource.endSeq`。
4. 持久日志状态继承与 live Agent 运行态交接在多组在途 PR 中混在一起（#9142 与 #9153 的 `sessionForks` 和 `agent/forked`、#9475 与 #9669 的侧栏 setup）。排队输入（issue 9179）等从日志推导的状态必须在已存储、重启恢复与 live 子 Session 之间保持一致；而挂载在 live Agent 上的进程内与非日志资源（持久终端、活跃定时任务、文件变更基线、LiveShare 房间、右侧栏 Tab）位于 Session 日志之外，只在用新 Session 取代原 Session 时才需要迁移（issue 2351）。

## 提案

所有功能在 `SessionPersistence` 与 `SessionData` 上共用同一个冷数据分叉原语；而切点计算、可选的 live Agent 启动（`agents.createFromData`）、持久状态重置事件写入以及创建后的运行态资源交接，均由各功能自己持有。任何共享层都不接收功能名称，也不接收由被继承事件组成的完整 `seed`。

### 术语

- **Session：** 一个 header 加一份事件日志。header 保存固定的事实，例如 id 和工作目录。日志保存编号为 0、1、2……的事件，事件只能加在末尾。
- **来源与子 Session：** 子 Session 从中取头一段事件的 Session，以及新建的 Session。
- **切点：** 子 Session 继承的最后一个来源事件的编号。切点为 9 表示子 Session 继承事件 0 到 9（`endSeq` 为 10）。
- **已存储、已加载、live：** 同一个 Session 的三种状况。已存储的 Session 只存在于持久化中。已加载的 Session 另外在内存里有一个 `SessionData` 对象，保存它的 header 和事件。live 的 Session 另外在 Session store 里有一个 `Session` 对象，并有一个可以运行轮次的 Agent。
- **主 Session 与侧栏对话：** 主 Session 的 header 里没有 `origin`（或为 `origin: 'rewind'`）；侧栏对话的 header 里有 `origin: 'side'`。
- **setup：** 子 Session 在 `agents.createFromData` 内部、`Session` 进入 Session store 之后且 `Agent` 正式发布之前执行的工作，例如挂载 preset、绑定模型选择以及写入持久重置事件。
- **取代交接（supersede handoff）：** 当新建子 Session 取代来源 Session 并变为 live 后，将挂载在来源上的进程内及非日志运行态资源过户给子 Session 的过程。

### 每次 fork 的步骤

1. 将来源读取为 `ReadonlySessionData`。来源是 live 时使用它在内存里的数据，否则从持久化只读打开，绝不为来源启动 Agent。
2. 在来源已存储的事件中选定精确切点 `at`。
3. 构造子 Session 的 header 和它的续接事件（`ReadonlySessionData.fork`）。
4. 在一次提交里存储子 Session（`SessionPersistence.create`）。这一步之后，子 Session 就是一个完整的已存储 Session，任何读取方都可以打开它。
5. 可选：用 `agents.createFromData` 让子 Session 变为 live 并运行该功能的 `setup`（或直接关闭已加载的 `SessionData` 让子 Session 保持冷存储）。
6. 可选：功能对子 Session 执行创建后操作（例如发送消息），并对来源执行运行态操作（例如执行取代交接并停止和归档来源）。

第 3 步总是在被继承的事件之后加一个标记事件。如果切点落在一个未结束的轮次里，第 3 步还会加上结束该轮次的事件。示例：来源在事件 6 到 9 处有一个未结束的轮次，切点为 9。

```text
source                              child
0-5  completed turns                0-5  inherited
6    turn/start                     6    inherited
7    step/start                     7    inherited
8    assistant/message              8    inherited
9    tool/call  (no result yet)     9    inherited
10   ... the source continues       10   session/end-seed { inherited: true }
                                    11   tool/result (error: the result is not in the inherited events)
                                    12   step/end
                                    13   turn/end { turn, reason: { kind: 'forked' } }
```

事件 10 到 13 属于子 Session。本 Note 把它们称为续接事件（continuation）。

### 分层职责

| 层 | 它的任务 | 它的 fork 操作 | 它不了解的内容 |
|---|---|---|---|
| `SessionPersistence` | 存储和读取字节 | 带 `parentSource.continuation` 的 `create` | 轮次、功能、Agent |
| `SessionData` | 一个已加载的 Session：header、事件、状态读取 | 在精确已存储切点 `at` 上 `fork` | fork 的原因、哪个切点有用、Agent |
| `dsh-session-fork`（纯 Session 层库） | 观察已存储或 live 来源，在 `cursor` 界定的已存储事件上解析 `SessionForkCut`，以 `session/fork-unavailable` 拒绝不满足的切点，调用 `SessionData.fork` 返回子 `SessionData` | `forkSessionData(ctx, sessionId, plan)` 与纯函数 `resolveForkBoundary(log, cut)` | `Agent`、`agentPresets`、`agentDefaultModel`、工作区、功能名称、取代交接 |
| `Session` 与 Agent | 让已加载的 `SessionData` 变为 live 并运行轮次 | 没有。fork 子 Session 与其他 Session 一样经 `agents.createFromData` 或 `agents.resume` 变为 live | 这个 Session 是 fork 出的子 Session |
| Host API（`dsh-api-session-controller`）与功能调用方 | 来源 `header` 准入校验、声明式 `cut` 选择、live Agent 激活（`composeAgent` 挂载 preset、默认模型路由、`clearInheritedInbox`、`afterPresetMount` 重置）或冷关闭 `child.close()`、工作区挂接与运行态交接 | `session.fork`、`sidechat.fork` 与 `rewind.rewind` 统一调用的 `ctx.sessionController.forkSession(sessionId, plan)` | 原始 `events`、`persistedEventCount`、切点 `seq` 计算与存储后端内部细节 |

#### 第 1 层：SessionPersistence

`create` 接收子 header，以及携带来源 id、被继承事件数（`endSeq`）和续接事件的 `parentSource`。它存储的子 Session 的日志由两部分组成：来源已存储的前 `endSeq` 个事件，以及其后的续接事件。

```ts ignore-check
interface SessionPersistenceCreateOptions {
  readonly signal?: AbortSignal
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    /** Number of leading source events that the child inherits. */
    readonly endSeq: SessionLogOffset
    /** The child's own first events; the first one has seq `endSeq`. */
    readonly continuation: readonly SessionEvent[]
  }
}
```

- 传入 `parentSource` 时，继承前缀长度由 `parentSource.endSeq` 唯一确定（若同时传入 `inheritedEventCount` 则必须等于 `endSeq`；独立的 `inheritedEventCount` 仅保留给不带父来源的 seeded 创建）。
- 后端自己读取或链接来源已存储的事件。SQLite 把子 Session 链接到来源已存储的 Segment 上；JSONL 读取来源已存储的前 `endSeq` 个事件并在其后写入 `continuation`。调用方观察不到这一差别。
- 两个后端都会先等待来源上打开的写入方排空并 flush 已接受的事件，确保内存中刚提交的 live 事件在切点检查前已落盘。
- 被继承的事件和续接事件在一次提交里存储。读取方要么看不到子 Session，要么看到完整的子 Session。
- 来源不存在、排空活跃写入方后来源已存储的事件仍少于 `endSeq`、seeded header 的 `endSeq` 为 0，或子 id 已存在时，`create` 拒绝。
- 后端不会为了找出轮次而检查事件内容，也不接收任何功能名称。

相对当前接口的改动是用 `parentSource.continuation` 取代 `parentSource.events`（完整的子日志）。存储格式不变。

#### 第 2 层：SessionData

`ReadonlySessionData.fork` 接收精确切点 `at` 和可选的子 header 字段。

```ts ignore-check
interface ReadonlySessionData {
  fork(childId: SessionId, options: { at: SessionSeq, meta?: SessionForkMeta }): Promise<SessionData>
}
```

它依次执行四步：

1. 校验 `at` 是当前 Session 已存储或已接受存储的连续事件（`at < (this.persistedEventCount ?? this.seq)`）。指向只读打开时在内存中合成的 `interrupted` 收尾事件的切点会以 `SessionForkError`（`INVALID_BOUNDARY`）拒绝，从而保证 `inheritedEventCount` 与 `parentSource.endSeq` 恒等于 `at + 1`。
2. 由 `meta` 构造子 header（未传 `meta.cwd` 时继承 `source.header.cwd`）并设置 `isSeeded: true`。
3. 构造续接事件：`at + 1` 处的 `session/end-seed { inherited: true }`，以及切点落在未结束轮次内时原因为 `forked` 的 `openTurnClosers`。
4. 校验生成的子日志并通过 `SessionDataService.create` 落盘（只向 `SessionPersistence.create` 传递 `continuation`），随后把子 Session 作为可写的 `SessionData` 返回。

这一层的唯一职责是让切出来的日志本身合法闭合：它只补 `session/end-seed { inherited: true }` 以及未闭合轮次的 `forked` 收尾事件（合成 `tool/result`、`step/end`、`turn/end { reason: { kind: 'forked' } }`），因为合法日志的规则归 [session 包](../../../../packages/core/session/src/repair.ts)所有，绝不触碰任何业务状态（`inbox`、`todo` 或 `plan`），也不对调用方所选 `at` 产出的对话内容或 UI 展示效果（例如是否显示为空会话）做任何保证。若不在创建落盘时原子写入 `forked` 收尾事件，后续冷启动打开该子 Session 时会把未结束轮次误判为崩溃并永久写入 `interrupted`。

#### 第 3 层：纯 Session 层分叉库（`dsh-session-fork`）

`@deepseek-ai/dsh-session-fork`（`packages/session/session-fork`）紧贴在 `SessionData` 之上，作为无状态纯 Session 层库（`forkSessionData` 与 `resolveForkBoundary`）工作。它不启动 `Agent`，也不依赖 `dsh-agent`、`dsh-agent-default-model`、`dsh-agent-preset-registry` 或 `dsh-workspace`。

在 `forkSessionData(ctx, sessionId, plan)` 中，`ctx.sessionQuery.observeSession(sessionId)` 打开冷或热的只读观察（来源缺失映射为 `session/not-found`），`plan(source)` 在读取事件前先检查 `source.header` 与 `source.projections` 并返回 `{ cut, meta }`。`plan(source)` 返回后，`forkSessionData` 按与 `source.projections` 同一观察切面的 `source.cursor + 1` 读取 `source.data.readEvents(0, source.cursor + 1)`，在 `persistedEventCount` 界定的已存储前缀内（排除只读内存补出的 `interrupted` 事件）解析 `cut`，不满足时直接抛出 `RemoteError('session/fork-unavailable', detail, { sessionId })`，满足时调用 `source.data.fork(childId, { at, meta })` 返回可写的子 `SessionData` 与 `source.header`：

- **精确事件（`{ kind: 'exact', seq }`）：** 调用方指定的 `SessionSeq`。仅在来源无已存储事件或 `seq` 越出 `0 .. persistedLength - 1`（含只读内存补出的 `interrupted` 收尾事件）时以指明最后已存储 `seq` 的 `session/fork-unavailable` 拒绝；`seq` 处未闭合的步骤或轮次统一按结构补 `forked` 收尾事件，语义完整性与 UI 展示结果（包括切在可见消息前是否渲染为空会话）由调用方自行负责。
- **最新完成轮次（`{ kind: 'latest-completed-turn' }`）：** 按轮次粒度取已存储前缀内最后一个已完成轮次的结尾（`turn/end`），加上其后直至下一个 `turn/start`、追加型 `user/message` 或 `agent/inbox/spliced` 之前的非轮次独立元数据事件；不存在已完成轮次时以 `session/fork-unavailable` 拒绝。
- **消息之前（`{ kind: 'message-before', messageId }`）：** 回退与编辑共用的统一切点，切在已存储前缀内轮次中的目标 `user/message` 紧前面（消息 ID 不存在、如轮次后压缩摘要般落在所有轮次之外、或仅在 `inbox` 排队尚未成为 `user/message` 时均拒绝）：若 `messageId` 是第 `T` 轮第 1 步的首条输入 `user/message`，则在该轮 `turn/start` 之前取第 `T - 1` 轮的已完成前缀（丢弃第 `T` 轮开头的 `turn/start` / `step/start` 空壳，`T === 1` 无前序已完成轮次时以 `session/fork-unavailable` 拒绝）；若 `messageId` 是第 `T` 轮后续步骤 `k > 1` 的首条插话（位于第 `k - 1` 步 `step/end` 之后），则切在第 `k - 1` 步的 `step/end`（含第 `k` 步 `step/start` 或 `agent/inbox/spliced` 之前的独立事件），完整保留第 `T` 轮此前已完成的步骤与工具结果并由 `ReadonlySessionData.fork` 以 `forked` 收尾；若同一步骤 `k` 内在 `messageId` 之前已有更早的输入 `user/message`，则切在步骤 `k` 中 `messageId` 之前的最后一个非 `runtime-context` 事件处，保留同一步内更早的消息并以 `forked` 闭合步骤 `k` 与第 `T` 轮。
- **最新已开始事件（`{ kind: 'latest-started' }`）：** 至少存在一个 `turn/start` 时取来源最后一个已存储事件（live 来源取 `seq - 1`，只读打开来源取 `persistedEventCount - 1`）；空白或仅有非轮次元数据而未开始首轮的会话以 `session/fork-unavailable` 拒绝。对 live 来源按 `cursor` 界定的内存日志末尾截断而非尚未刷盘的磁盘计数，避免切进内存中已完成、写缓冲尚未 flush 的轮次；第 1 层在链接或复制前会先排空 live 写入方。

#### 第 4 层：Session 与 Agent

`packages/core/session-store` 与 `packages/core/agent` 没有 fork 操作。`agents.createFromData(child, { mode: 'create', agentOptions, setup })` 让任意已加载的 `SessionData` 变为 live：构造 `Session`、放入 Session store、运行 `setup` 并发布 `Agent`。创建时不变为 live 的子 Session 直接关闭 `SessionData` 句柄，之后与普通已存储 Session 一样通过 `agents.resume` 变为 live。`SessionStore.fork` 已在 #9063 中移除，`agents.create` 上的 `CreateAgentOptions.parentSource` 一并移除（`seed` 仅保留给非 fork 的历史导入与测试回放）。

#### 第 5 层：Host API 激活（`dsh-api-session-controller`）与功能调用方

`dsh-session-fork` 之上不另建 `agent-fork` 包，也不设带状态的 `ctx.sessionForks` 服务：把子 `SessionData` 变为 live Agent 只是普通的 Host Agent 激活，而 `@deepseek-ai/dsh-api-session-controller`（`ApiSessionAgentController`）本来就是解析并挂载 `agentPresets`（`composeAgent`）、绑定 `installModelSelection` 与 `agentDefaultModel` 以及协调工作区挂接的唯一归属方。

`ctx.sessionController.forkSession(sessionId, plan)` 将第 3 层纯数据分叉与 Host 激活、工作区挂接串联起来：先执行调用方的 `plan(source)`，在 `forkSessionData` 落盘子会话前通过 `ApiSessionAgentController` 解析子 `agentPreset`，随后对冷分叉（`activate: false`，要求已挂载 `sessionPersistence`）直接关闭返回的 `SessionData`（`await child.close()`），或对 live 分叉通过 `ctx.agents.createFromData` 激活（在 preset 挂载前执行 `clearInheritedInbox`，挂载后执行可选的 `afterPresetMount`），最后将子会话挂接到来源所属的工作区（必要时沿 `parentSession` 向上回溯）。所有对话分叉入口统一向 `ctx.sessionController.forkSession` 传声明式参数，不再自行读取 `events`、`persistedEventCount` 或 `resolveForkBoundary`：

- **`session.fork`（普通分支，位于 `dsh-api-session-controller` 内）：** 传入 `{ kind: 'latest-completed-turn' }` 或 `{ kind: 'exact', seq }` 以及 `activate`（通用 RPC 显式请求时一并支持 `origin: 'side'`）。
- **`sidechat.fork`（`dsh-client-ui-sidechat`）：** 在 `plan(source)` 中拒绝非主会话来源，传入 `cut: { kind: 'latest-started' }`、`meta: { origin: 'side', parentSession }`、`clearInheritedInbox: true` 及清理继承 `todo` / `plan` 的 `afterPresetMount`。
- **`rewind.rewind` 与编辑（`dsh-client-ui-rewind`）：** 在 `plan(source)` 中拒绝不允许的来源，向 `ctx.sessionController.forkSession` 传入 `cut: { kind: 'message-before', messageId }`、`meta: { origin: 'rewind', parentSession }` 与 `clearInheritedInbox: true`，随后在功能代码中执行发布后的取代交接与来源归档。

### 持久日志状态继承与 live Agent 运行态资源

fork 区分对待两类状态：从 Session 事件日志折叠出的持久状态，以及挂载在 live Agent 或 `SessionId` 上的进程内与外部活跃资源。

#### 持久日志状态

被继承的事件是子日志的一部分，所有投影都用与 `header.origin` 无关的同一套纯转移规则折叠它们。投影不在内部根据 `origin` 跳过 `< inheritedEventCount` 的事件：跳过继承前缀里的 `agent/inbox/spliced` 插入事件会让后续记录了 `removedCount` 的已有侧栏日志回放报错，会在从侧栏对话再建普通主分支时让已丢弃的排队输入重新回到队列，会抹掉 Client 对话视图里依赖 `agent/inbox/spliced` 识别的历史插话（steering）标记，也会阻碍主父会话与侧栏子会话共享 Segment 检查点。

一切业务状态重置都 100% 归属 Agent 创建层（`agents.createFromData` 的 `setup`、`agent/created` 及后置编排），存储层与 `SessionData.fork` 完全不碰：唯一可能保持冷存储的普通分支原本就完整保留继承状态、无需写入任何重置事件；而所有需要清空 `inbox` 或重置 `todo`/`plan` 的功能都会启动 live Agent，并在各自的 `setup` 中按需写入显式的持久事件（`agent.inbox.clear()` 写入 `agent/inbox/spliced { outcome: 'canceled' }`、`todo/write []`、`plan/mode false`）：

| 持久状态 | 主 Session 子代（分支、回退、编辑） | 侧栏对话（`origin: 'side'`） |
|---|---|---|
| 消息、压缩（compaction）摘要、请求 header、系统提示词分节、工具历史 | 继承 | 继承 |
| 模型选择、Agent preset、权限 preset、沙箱模式、审批策略、工作目录 | 继承 | 继承（默认模型路由含动态 `reasoningEffort` 回退） |
| 标题、token 用量、统计、轮次大纲 | 继承 | 继承 |
| worktree 记录 | 继承，并标记为非子 Session 创建 | 相同 |
| 排队输入（`inbox`） | 普通分支继承；回退与编辑通过持久的 `canceled` `agent/inbox/spliced` 事件清空 | 通过写入持久的 `outcome: 'canceled'` `agent/inbox/spliced` 事件清空 |
| todo 列表与 plan 模式 | 继承（todo 在子代首轮开始时清空） | 按需写入持久的 `todo/write []` 与 `plan/mode false` 事件重置（#9669） |
| 目标（goal） | 日志中继承；进程内自动续跑在用户恢复前保持未激活 | 未激活（通过读取 `header.origin` 的运行时上下文注入侧栏提示） |
| 未开始步骤已认领的输入（`session/end-seed`）、重试计数、未回答提问、action card、团队任务 | 不继承（仅统计自有事件 `>= inheritedEventCount` 或在 `session/end-seed` 处重置） | 不继承 |

#### live Agent 运行态与外部资源

以 `SessionId` 关联的进程内句柄与非会话存储——交互式 PTY 终端（`terminal-controller`）、定时跟进任务（`schedule`）、文件变更基线（`workspace-changes`）、LiveShare 房间（`liveshare`）、右侧栏 Tab 布局，以及活跃 Agent 正在运行的轮次——不属于 `SessionData`。

- **并存型分叉（分支、侧栏对话）：** 父子会话独立并存，不从来源迁移任何运行态资源，也不向无关插件广播 fork 事件。
- **取代型分叉（回退、编辑）：** `agents.createFromData` 发布替代子代后，由功能执行显式的取代交接（例如 `session/superseded`），让终端、定时任务、文件变更、LiveShare 与 UI Tab 归属方改绑到子 Session，随后停止来源上的活跃工作并归档来源。

### 四个功能

| 功能 | 来源 | 切点 | 子 header | 子 Session 存储之后 | 对来源的影响 |
|---|---|---|---|---|---|
| 分支 | 已存储或 live | 最新完成轮次（`{ kind: 'latest-completed-turn' }`），或调用方指定的精确 `seq`（`{ kind: 'exact', seq }`） | `cwd`、`agentPreset` | 变为 live（冷 fork 时保持已存储）并挂接到来源工作区；Client 赋予带编号标题 | 无 |
| 回退 | 已存储或 live；主 Session（后续扩展支持侧栏对话） | 被撤回消息紧前面（`{ kind: 'message-before', messageId }`） | `cwd`、`agentPreset`、`origin: 'rewind'`（支持侧栏回退后保留 `origin: 'side'`）、`parentSession` | 变为 live（`setup` 取消继承 `inbox`），挂接工作区（标题不带编号），执行取代交接，停止并归档来源，打开子 Session | 停止活跃工作并归档；日志不变 |
| 编辑 | 同回退 | 与回退共用 `{ kind: 'message-before', messageId }` 切点 | 同回退 | 同回退，将撤回草稿回填至输入框或直接提交编辑后的消息 | 同回退 |
| 侧栏对话 | 已存储或 live；是主 Session | 最新已开始存储事件（`{ kind: 'latest-started' }`：live 取 `seq - 1`，只读打开取 `persistedEventCount - 1`） | `cwd`、`agentPreset`、`origin: 'side'`、`parentSession` | 变为 live（`setup` 取消继承 `inbox` 并按需重置 `todo` / `plan`），挂接工作区，记录到来源，在右侧栏打开 | 来源为 live 或解析后记录该侧栏对话 id |

### 顺序与失败

`ReadonlySessionData.fork` 从不修改来源。任何针对来源的记录、资源过户或归档都在子 Session 已落盘之后（对 live 功能则在 `agents.createFromData` 成功之后）执行。

- 若校验或 `SessionPersistence.create` 在子 Session 存储前失败，不会创建任何产物，也不泄漏写句柄。
- 若 `ReadonlySessionData.fork` 成功后 `agents.createFromData` 失败，子 Session 作为完整的已存储 Session 保留在磁盘上，写句柄被关闭，错误指明子 id。
- 若发布后的步骤失败（如挂接工作区或归档来源），子 Session 保持 live，错误指明子 id（归档容错路径记告警并返回子代）。

### 与在途工作及其他记录的关系

- #9063 已落地 `SessionData`、`SessionDataService`、`ReadonlySessionData.fork`、`agents.createFromData`、Session Controller 分支迁移及 `SessionStore.fork` 移除（取代 #8534）。
- #9142 引入了带功能 `kind` 分支与 `agent/forked` 通知的有状态 `ctx.sessionForks` 服务；在本设计中 `@deepseek-ai/dsh-session-fork` 是零 `Agent`、`preset` 与工作区依赖的纯 Session 层库（`forkSessionData` 与 `resolveForkBoundary`），`@deepseek-ai/dsh-api-session-controller`（`ctx.sessionController.forkSession`）持有共享的 Host Agent 激活、preset 挂载与工作区挂接，回退（#9153）在功能代码中自己持有发布后的取代交接与来源归档。
- #9475 与 #9669 在创建/setup 阶段通过持久事件清理侧栏对话继承的排队输入、todo 与 plan 模式，在 `client-ui-sidechat` 迁至 `ReadonlySessionData.fork` 和 `agents.createFromData` 后与上文的持久重置规则完全一致。
- #9535–#9543 正在建设 `SessionCatalog` 与可选的 `forkSource` header 字段（#9536）。由于 `ReadonlySessionData.fork` 透传 header 元数据且 `ctx.sessionQuery.observeSession` 已能统一读取冷/热来源，下述数据层去 `seed` 重构不被 `SessionCatalog` 阻塞。
- [Session 能力协议](2026-09-10-session-capability-protocols.zh.md)提案把 `fork` 放在返回 live Session 的服务上；本 Note 把数据 fork 放在 `ReadonlySessionData` 上，并将 live Agent 生命周期与之分离。

### PR 顺序

| 步骤 | 改动 | 类型 | 依赖 |
|---|---|---|---|
| 1 | `SessionPersistence` 将 `parentSource.events` 改为 `parentSource.continuation`（两后端均先排空活跃父写入方并自行读取/链接前 `endSeq` 个已存储事件；`inheritedEventCount` 由 `endSeq` 推导），且 `ReadonlySessionData.fork` 拒绝未落盘的只读内存修复切点 | 接口 | 无（#9063 已合入） |
| 2 | 将 `client-ui-sidechat` 及剩余经 `agents.create` 分叉的调用方迁至 `ReadonlySessionData.fork` 和 `agents.createFromData`；`CreateAgentOptions` 移除 `parentSource` | 重构 | 第 1 步 |
| 3 | 抽离纯 Session 层无状态库 `@deepseek-ai/dsh-session-fork`（`forkSessionData` 与 `resolveForkBoundary`，含声明式 `SessionForkCut`——`exact`、`latest-completed-turn`、`latest-started` 与 `message-before`——及切点级 `session/fork-unavailable` 拒绝），在 `ctx.sessionController.forkSession` 上提供 Host 激活与工作区挂接（支持 `activate: false` 冷分叉与 `clearInheritedInbox`），并将 Session Controller、侧栏对话与回退统一路由至该入口 | 行为 | 第 2 步 |
| 4 | 回退与编辑：保留来源类型的子 header、取代运行态交接与来源归档 | 功能 | 第 3 步 |

## 考虑过的替代方案

**由持久化结束未结束的轮次，或提供一个结束轮次的操作。** 否决。结束轮次的事件及其给模型看的措辞是 session 包的规则；否则每个后端都要重复实现并解析事件内容。

**持久化在切点处 fork 且不带续接事件，由上层随后追加收尾事件。** 否决。在两次写入之间，读取方可以打开一个停在未结束轮次里的子 Session；下一次写打开会将其误判为崩溃并写入 `interrupted`。

**在带状态的单一 `SessionCatalog.fork` 或 `ctx.sessionForks` 服务中集中所有功能的业务规则与运行态交接。** 否决。每个功能有各自的来源 `origin` 准入条件、`setup` 重置事件与创建后的运行态交接。让 `@deepseek-ai/dsh-session-fork` 保持为仅解析日志结构切点 `SessionForkCut`（`exact`、`latest-completed-turn`、`latest-started`、`message-before`）并产出子 `SessionData` 的纯 Session 层库，由 `ctx.sessionController.forkSession` 处理 Host Agent 激活并由各功能的 `plan(source)` 提供准入校验与 `setup` 回调，既避免向下传递功能名称，也避免向上层业务暴露原始 `events` 或 `persistedEventCount`。

**另建独立的 `agent-fork` 包，或在 `dsh-session-fork` 内部直接启动 Agent。** 否决。将分叉出的 `SessionData` 变为 live 只是普通的 Agent 激活（`agents.createFromData`），并非 Agent 层的分叉原语。`@deepseek-ai/dsh-api-session-controller`（`ApiSessionAgentController`）本就统一持有 Host 会话的 `composeAgent`（`installModelSelection` 与 `agentPresets`）及 `agentDefaultModel`，且已是 `client-ui-sidechat` 与 `client-ui-rewind` 的依赖；把 Agent 激活塞进 `dsh-session-fork` 会让 `packages/session/` 反向耦合 `Agent`、`preset` 与工作区包，另建 `agent-fork` 包则会重复实现 `ApiSessionAgentController.composeAgent`。

**当 `message-before` 指向轮内插话（steering）时一律丢弃整个所在轮次。** 否决。开启后续步骤 `k > 1` 的插话 `user/message` 发生在前 `1 .. k - 1` 步及其工具调用已在日志中完成之后。切在第 `k - 1` 步的 `step/end`（或同一步内第二条输入 `user/message` 紧前面）、以 `forked` 闭合当前轮次并在 `setup` 中取消继承的 `inbox` 排队项，即可只撤回目标消息及其后的步骤，而不会丢弃该轮已完成的步骤与工具结果。

**在 `inbox` 折叠中按 `header.origin` 跳过继承事件，而不写入持久的 `canceled` 事件。** 否决。跳过 `< inheritedEventCount` 的插入事件会让后续记录了 `removedCount` 的既有侧栏日志回放抛错，会在从侧栏对话再建普通主分支时让已丢弃的排队输入复活，会抹掉 Client 视图从 `agent/inbox/spliced` 推导的历史插话标记，也会阻碍父子共享 Segment 检查点。在子日志自有事件中记录显式的 `canceled` splice 可同时避免这四类缺陷。

**对 live 来源把 `'latest'` 定义为磁盘上尚未 flush 的事件计数。** 否决。live 持久化写句柄异步缓冲已接受的事件；按磁盘已刷盘计数截断可能切进内存中已发出 `turn/end` 的已完成轮次，并为已完成轮次合成错误的 `forked` 工具报错。取 live 内存末尾并由第 1 层排空活跃写入方即可保留完整轮次。

**用通用的 `agent/forked` 事件广播每次 fork 以决定持久状态继承。** 就持久状态而言否决。瞬态事件只能到达 fork 当刻在线的监听器，导致冷存储或重启后恢复的子 Session 与在线子 Session 状态不一致。运行态事件（如 `session/superseded`）仅用于回退或编辑取代原会话时迁移非日志活跃资源。

**通过从来源删除事件来回退。** 否决。日志是仅追加的，且其他子 Session 可能共享来源的 Segment。

## 验收标准

- 带 `parentSource` 的 `SessionPersistence.create` 只接收 `{ sessionId, endSeq, continuation }`（不从调用方接收被继承事件），先排空来源的活跃写入方，并在 SQLite 与 JSONL 上产出相同的子日志。
- `ReadonlySessionData.fork` 拒绝位于或超过 `persistedEventCount` 的切点（只读内存修复事件），使 `inheritedEventCount` 恒等于 `parentSource.endSeq`。
- 读取方在任何时刻打开 fork 子 Session，看到的要么是不存在，要么是完整平衡的日志；首次打开新 fork 子 Session 不会追加原因为 `interrupted` 的收尾事件。
- `SessionData` 之外没有任何生产调用方构造 fork `seed`：`client-ui-sidechat`、`client-ui-rewind` 与 Session Controller 全部通过 `ReadonlySessionData.fork` 分叉，`CreateAgentOptions.parentSource` 不存在。
- `@deepseek-ai/dsh-session-fork` 不依赖任何 `Agent`、`agentPresets`、`agentDefaultModel` 或工作区包；语义切点（`latest-completed-turn`、`latest-started`、`message-before`）不存在满足条件的已存储切点时在 `@deepseek-ai/dsh-session-fork` 内部统一以 `session/fork-unavailable` 拒绝，显式 `exact` 切点仅校验已存储下标范围 `0 .. persistedLength - 1`，`client-ui-sidechat` 与 `client-ui-rewind` 统一通过 `ctx.sessionController.forkSession` 完成 Host 分叉激活。
- 回退/编辑（`message-before`）与侧栏对话子代记录持久取消/重置事件，使待处理输入队列为空（从其二次创建的分支也保持为空），而普通分支子代保留来源在切点处的队列；撤回轮内插话会保留该轮此前已完成的步骤并以 `forked` 闭合该轮。
- 对侧栏对话执行回退或编辑保留 `origin: 'side'` 与 `parentSession`；对 live Session 执行回退或编辑在停止并归档来源前通过取代交接迁移非日志运行态资源。

## 风险

- 最后一个轮次因崩溃中断、仅靠只读内存补出 `interrupted` 收尾事件的来源，不再允许直接切在这些合成事件上：完成轮次切点会选上一个已完成轮次，而 `'latest'` 切在 `persistedEventCount - 1`，由子代写入 `forked` 收尾事件而非继承合成的 `interrupted` 事件。
- JSONL 后端创建 fork 时会在排空活跃父写入方后从父句柄/文件顺序读取前 `endSeq` 个已存储事件，增加一次本地顺序读，换取 SQLite 侧免除全量前缀内存传递以及两后端父校验语义完全一致。
- 冷存储且从未变为 live 的子 Session 会留在持久化中，直至持久化与目录支持删除操作。
- 第 1、2 步与在途 PR #9142、#9153、#9475、#9669 触及同一批接口；先落地第 1、2 步可为这些功能提供无 `seed` 与 `parentSource` 负担的共享数据分叉底座。
