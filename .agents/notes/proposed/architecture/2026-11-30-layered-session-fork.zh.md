# Agent Note: 分层的 Session fork：对话分支与侧栏对话

Status: proposed

[English](2026-11-30-layered-session-fork.md) | 中文

## 问题

一次 fork 会创建一个新的 Session（子 Session），其事件日志以另一个 Session（来源）已存储的前缀开头。有两个对话功能按 `SessionId` 对 Session 做 fork：对话分支（[`packages/api/session-controller`](../../../../packages/api/session-controller/src/commands.ts) 中的 `session.fork`）与侧栏对话（[`packages/experimental/client-ui-sidechat`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) 中的 `sidechat.fork`）。

`session.fork` 调用 [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts) 与 `agents.createFromData`。仍有三个缺陷：

1. **子 Session 可以继承来源从未存储的事件。** 以只读方式打开崩溃过的 Session 时，会在 `persistedEventCount` 之后于内存中追加 `interrupted` 轮次收尾事件。`SessionCommandController.fork` 在包含这些收尾事件的 `source.events` 上选切点，`ReadonlySessionData.fork` 接受该切点，只用 `Math.min` 调低 `parentSource.endSeq`。子 Session 的 `inheritedEventCount` 因此大于它与来源共享的前缀，差出的部分是只存在于子 Session 中的收尾事件。[一个测试](../../../../packages/api/session-controller/tests/fork-source.host.spec.ts)把这记录为有意的行为。它的代价是：`inheritedEventCount` 与 `parentSource.endSeq` 成了每个后端和每个读取 `inheritedEventCount` 的地方都必须区分的两个值，而且子 Session 会为来源之后可能完成的轮次报告一次崩溃。
2. **`sidechat.fork` 重新实现了 Host fork。** [`forkSideConversation`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) 调用 `buildForkSeed` 与 `ctx.agents.create({ seed, parentSource, inheritedEventCount })`，并重复了 `SessionCommandController.fork` 中的来源观察、沿 `parentSession` 祖先链查找 Workspace、`agentPresets` 组装、默认模型选项与 Workspace 挂接。
3. **两条 Host 路径创建的侧栏对话状态不同。** `session.fork` 接受 `origin: 'side'` 并记录来源，但不清除继承的输入、todo 列表、plan 模式或目标；`sidechat.fork` 四项都清除。本仓库中没有调用方向 `session.fork` 传 `origin`。

## 提案

在 `SessionData` 中修正已存储切点规则，把 `SessionPersistence.create` 接收的完整子日志换成子 Session 自有的事件，并让 `session.fork` 与 `sidechat.fork` 在 Session Controller 中共用一份 Host 实现。本方案不新增包，也不新增 wire 字段，并移除一个请求字段。

### 术语

- **来源与子 Session：** fork 继承其已存储前缀的 Session，以及新建的 Session。
- **切点（`at`）：** 子 Session 继承的最后一个已存储来源事件的包含式 `SessionSeq`。切点为 `9` 表示子 Session 继承事件 `0 .. 9`，`endSeq` 与 `inheritedEventCount` 均为 `10`。
- **续接事件（continuation）：** 子 Session 从 `endSeq` 开始的自有初始事件：`session/end-seed { inherited: true }`，以及切点落在未闭合轮次内时的 `forked` 收尾事件（`tool/result`、`step/end`、`turn/end { reason: { kind: 'forked' } }`）。
- **已存储、已加载、live：** 已存储的 Session 只存在于持久化中。已加载的 Session 在内存中以 `ReadonlySessionData` 或 `SessionData` 持有 header 与事件。live 的 Session 已进入 `ctx.sessions` 并有已发布的 `Agent`。
- **setup：** `agents.createFromData` 在 `Session` 进入 `ctx.sessions` 之后、`Agent` 发布之前执行的工作。

### Host fork 的步骤

1. `SessionCommandController.forkSession` 通过 `ctx.sessionQuery.observeSession` 观察来源。冷来源以只读方式打开，不为它启动 `Agent`。来源不存在时报告 `RemoteError('session/not-found')`。
2. 调用方的 `plan(source)` 检查 `source.header`，返回切点、子 header 字段与可选的 setup 钩子。
3. `forkSession` 在写入任何子数据之前，找到来源所属的 Workspace 并组装子 Session 的 Agent preset。
4. `forkSession` 在已存储事件上把切点解析为 `SessionSeq`，并调用 `source.data.fork(childId, { at, meta })`。
5. `ReadonlySessionData.fork` 校验子日志，并在一次提交中存储子 Session。
6. `forkSession` 通过 `ctx.agents.createFromData` 发布子 Session，并把它挂接到 Workspace。

第 5 步的示例：来源在事件 `6 .. 9` 处有未闭合轮次，切点为 `9`：

```text
source                              child
0-5  completed turns                0-5  inherited
6    turn/start                     6    inherited
7    step/start                     7    inherited
8    assistant/message              8    inherited
9    tool/call  (no result yet)     9    inherited
10   ... source continues           10   session/end-seed { inherited: true }
                                    11   tool/result (error: outcome not in the inherited prefix)
                                    12   step/end
                                    13   turn/end { turn, reason: { kind: 'forked' } }
```

事件 `10 .. 13` 即续接事件。

### 各层职责

| 层 | 所属包 | fork 操作 | 职责 | 它不了解的内容 |
|---|---|---|---|---|
| `SessionPersistence` | `packages/session/session-persistence*` | 带 `parentSource.continuation` 的 `create` | 在一次提交中把子 Session 存储为来源的前 `endSeq` 个事件加续接事件 | 轮次、切点选择、功能、Agent |
| `SessionData` | `packages/core/session-data` | `ReadonlySessionData.fork(childId, { at, meta })` | 拒绝未存储的切点，构造子 header 与续接事件，校验完整子日志 | 功能想要哪个切点、`RemoteError`、Agent |
| `Session` 与 `Agent` | `packages/core/session-store`、`packages/core/agent` | 无；`agents.createFromData` 与 `agents.resume` | 让可写的 `SessionData` 变为 live | 数据来自 fork |
| Session Controller | `packages/api/session-controller` | `forkSession(sessionId, plan)` | 观察来源，解析切点，组装 Agent preset，发布子 Session，挂接 Workspace，把失败映射为 `RemoteError` | 功能名称、功能状态 |
| 功能调用方 | `session.fork`、`sidechat.fork` | `plan(source)` | 来源准入、切点选择、子 header 字段、持久重置 | 来源的事件数组、`persistedEventCount`、存储 |

#### SessionPersistence

`create` 接收子 header，以及携带来源 id、继承事件数与续接事件的 `parentSource`。

```ts ignore-check
interface SessionPersistenceCreateOptions {
  readonly signal?: AbortSignal
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    /** Number of leading stored source events that the child inherits. */
    readonly endSeq: SessionLogOffset
    /** The child's own first events; the first one has seq `endSeq`. */
    readonly continuation: readonly SessionEvent[]
  }
}
```

- 传入 `parentSource` 时，`endSeq` 就是继承前缀的长度。同时传入 `inheritedEventCount` 时，两者必须相等。
- 共享来源已存储前缀的后端先等待来源上打开的写入方存储其已接受的事件，拒绝不存在的来源以及已存储事件少于 `endSeq` 的来源，然后链接该前缀。SQLite 目前就是这样做的。
- 复制前缀的后端执行同样的等待和同样的两种拒绝，然后像只读打开那样读取来源已存储的前 `endSeq` 个事件，并把它们写在续接事件之前。
- 前缀与续接事件在一次提交中存储：读取方要么看不到子 Session，要么看到完整的子 Session。
- 存储格式不变。

JSONL 后端写入调用方传入的事件，不读取来源；[它的测试](../../../../packages/session/session-persistence-jsonl/tests/segment-fork-source.spec.ts)把这记录为有意的行为。按这条规则，两个后端接受的请求不同：SQLite 拒绝不存在的来源以及比已存储前缀更长的前缀，JSONL 两者都会存储。`ReadonlySessionData.fork` 拒绝未存储的切点之后，本仓库中没有调用方会发出这两种请求，因此本改动不修正任何已知的已存储日志。它让两个后端接受相同的请求，并使调用方无法表达与已存储前缀不同的前缀。

#### SessionData

`ReadonlySessionData.fork` 的签名不变，有两处改动：

1. 它以 `SessionForkError`（`INVALID_BOUNDARY`）拒绝 `at >= persistedEventCount`。只读打开时在内存中补出的 `interrupted` 收尾事件因此永远不会被继承，`inheritedEventCount` 恒等于 `parentSource.endSeq`。切在崩溃轮次内部的 fork 仍然成功，子 Session 以 `forked` 闭合该轮次。
2. `sessionData` 的 provider 仍像现在一样在内存中校验完整子日志，但只把 `endSeq` 之后的事件传给 `SessionPersistence.create`。

`SessionData` 写入让切出的日志合法的事件，即 `session/end-seed` 与 `forked` 收尾事件，因为这些规则归 [session 包](../../../../packages/core/session/src/repair.ts)所有。它不写入任何功能状态。

#### Session 与 Agent

`packages/core/session-store` 与 `packages/core/agent` 没有 fork 操作。`CreateAgentOptions.parentSource` 保留：[`dsh-subagent`](../../../../packages/subagent/subagent/src/manager.ts) 中的 fork subagent 向 `agents.create` 传 `seed` 与 `parentSource`，把切点选为调用方给定上界之前的最后一个 `turn/end`，并在来源没有已完成轮次时创建不继承事件的子 Session。该调用方不在本 Note 范围内。

#### Session Controller

`forkSession(sessionId, plan)` 是 `SessionController` 服务（`ctx.sessionController`）的进程内方法，由 `SessionCommandController` 实现。它包含 `SessionCommandController.fork` 与 `forkSideConversation` 目前共有的代码，不含任何针对功能的分支。

```ts ignore-check
type ForkCut =
  | { readonly kind: 'exact', readonly seq: SessionSeq }
  | { readonly kind: 'latest-completed-turn' }
  | { readonly kind: 'latest-started' }
  | { readonly kind: 'message-before', readonly messageId: MessageId }

interface ForkPlan {
  readonly cut: ForkCut
  readonly meta?: Pick<SessionForkMeta, 'origin' | 'parentSession'>
  /** Runs first in setup, before the Agent preset mounts. */
  readonly beforePresetMount?: AgentSetup
  /** Runs last in setup, after the Agent preset mounts. */
  readonly afterPresetMount?: AgentSetup
}
```

Session Controller 中的一个纯函数在来源的已存储事件（即观察到的、位于 `persistedEventCount` 之前的事件）上解析 `ForkCut`：

| 切点 | 解析出的 `at` | 拒绝条件 |
|---|---|---|
| `exact` | `seq` | `seq` 不是已存储事件 |
| `latest-completed-turn` | 最后一个 `turn/end`，并向后延伸到下一个 `turn/start`、追加型 `user/message` 或 `agent/inbox/spliced` 之前 | 没有已存储的 `turn/end` |
| `latest-started` | 最后一个已存储事件 | 没有已存储的 `turn/start` |

被拒绝的切点报告为 `RemoteError('session/fork-unavailable')`。前两条规则就是 `SessionCommandController.fork` 中的 `latestCompletedPrefixBoundary` 与 `atSeq` 检查；第三条是 `client-ui-sidechat` 中的 `latestStartedBoundary`。“切在指定消息之前的切点”一节给出 `message-before` 的规则。

`forkSession` 用两个调用方目前使用的错误码报告失败：`session/not-found`、`session/fork-unavailable`、携带子 id 的 `session/workspace-attach-failed`，以及 `gateway/internal`。它传入 Session Controller 其他激活路径都使用的 Agent 选项，这些选项在每次访问时从 `agentDefaultModel` 读取 provider、模型与推理强度；`session.fork` 目前只复制一次 provider 与模型，并且不带推理强度。

#### 功能调用方

- **`session.fork`：** 省略 `atSeq` 时选 `latest-completed-turn`，数字 `atSeq` 选 `exact`。它的 `allowMigration` 检查保留在该调用之前。请求不再接受 `origin`；该字段从 `SessionForkRequest` 和 Client 的 `sessions.fork` 选项中移除。
- **`sidechat.fork`：** `plan(source)` 拒绝 `side` 与 `subagent` 来源，返回 `latest-started`、`{ origin: 'side', parentSession }`、取消继承输入并记录初始标题的 `beforePresetMount`，以及清除继承的 todo 列表、plan 模式与目标的 `afterPresetMount`。两个钩子都从收到的子 `Agent` 读取继承的状态（其日志含有继承的前缀），而不是从来源的事件读取。标题编号以及写在来源上的记录留在 `client-ui-sidechat` 中。

### 切在指定消息之前的切点

`{ kind: 'message-before', messageId }` 切在某个轮次内一条 `user/message` 的紧前面。`session.fork` 与 `sidechat.fork` 都不选它；它供 `forkSession` 的进程内调用方使用。它按 `messageId` 在已存储事件中的位置解析：

| `messageId` 在已存储事件中的位置 | 解析出的 `at` | 结果 |
|---|---|---|
| 不存在、落在所有轮次之外（例如 `turn/end` 之后的压缩替换消息），或仍排在 `agent/inbox/spliced` 中 | 拒绝 | 目标不是已被接纳进某个轮次的 `user/message` |
| 第 `T` 轮第 `1` 步的首条输入消息 | 第 `T` 轮 `turn/start` 之前的已完成前缀；其前没有 `turn/end` 时拒绝 | 第 `T` 轮的 `turn/start` 与 `step/start` 不被继承 |
| 第 `T` 轮第 `k > 1` 步的首条输入消息，即第 `k - 1` 步结束后被接纳的插话 | 第 `k - 1` 步的 `step/end`，并向后延伸到第 `k` 步的 `step/start` 或某个 `agent/inbox/spliced` 之前 | 第 `1 .. k - 1` 步及其工具结果被继承；`SessionData` 以 `forked` 闭合第 `T` 轮 |
| 同一步骤 `k` 内的第二条或更晚的输入消息 | 步骤 `k` 中位于 `messageId` 之前、且不是 `runtime-context` 消息的最后一个事件 | 步骤 `k` 内更早的消息被继承；`SessionData` 以 `forked` 闭合步骤 `k` 与第 `T` 轮 |

### 继承的状态

所有投影对任何 `header.origin` 都用同一套转移规则折叠继承的事件。`inbox` 投影不跳过继承的 `agent/inbox/spliced` 事件：否则，之后记录了带 `removedCount` 的 splice 的子 Session 会在回放时以 `invalid persisted inbox splice` 失败，从侧栏对话再 fork 出的分支会恢复侧栏对话已丢弃的输入，而回放同一批事件的 Client 插话历史会丢失其标记。

要丢弃继承状态的功能在 setup 中追加事件。`SessionPersistence` 与 `SessionData.fork` 不追加任何此类事件。

| 状态 | 分支 | 侧栏对话 |
|---|---|---|
| 消息、压缩摘要、请求 header、工具历史 | 继承 | 继承 |
| 模型选择、Agent preset、权限 preset、沙箱模式、审批策略、工作目录 | 继承 | 继承 |
| 标题 | 继承；Client 可以为分支重命名 | 在 setup 中替换为带编号的侧栏标题 |
| 排队输入（`inbox`） | 按切点时刻继承。`latest-completed-turn` 停在最后一轮之后排队的输入之前 | 在 setup 中由 `agent.inbox.clear()` 取消，它记录 `outcome: 'canceled'` 的 `agent/inbox/spliced` |
| todo 列表、plan 模式、目标 | 继承；目标的自动续跑初始为未激活，与每个新建的 `Agent` 相同 | 继承前缀使其中某项生效时，在 setup 中由 `todo/write`、`plan/mode` 与 `goal/change` 事件清除 |
| 尚未开始的步骤已认领的输入 | 不继承；`session/end-seed` 清除该认领 | 相同 |
| worktree 记录、未回答的提问、action card、Team 模式 | 由所属投影按 `inheritedEventCount` 划定范围 | 相同 |

两个功能都不把终端、定时任务或其他进程内资源移到子 Session。分支不向来源追加任何内容；`sidechat` 在子 Session 首次被使用后把它的 id 追加到来源上。

### 顺序与失败

- `plan(source)`、Workspace 查找、preset 组装或切点解析失败时，不存储任何内容。
- 若 `SessionPersistence.create` 在提交之前失败，不存储子 Session。每次失败的 create 都会释放子 Session 的写句柄。
- 若子 Session 已存储后 `agents.createFromData` 失败，它会关闭子 Session 的写句柄。子 Session 仍是一个完整的已存储 Session，错误为 `gateway/internal`。
- 若 Workspace 挂接失败，子 Session 已是 live，错误为携带子 id 的 `session/workspace-attach-failed`。侧栏对话 Client 会打开该子 Session。

### 与其他记录的关系

- [Session 构造消费 Session 数据](../../implemented/architecture/2026-12-04-session-construction-over-data.zh.md)把 fork 放在 `ReadonlySessionData` 上。本 Note 保留这一点，并收窄它接受的切点。
- [侧栏对话把来源记录为 `parentSession`](../../implemented/architecture/2026-11-26-side-conversation-source.zh.md)定义了 `origin: 'side'` 与 `parentSession`。本 Note 不改这两个 header 字段，并让 `sidechat.fork` 成为它们唯一的写入方。
- [Session 能力协议](2026-09-10-session-capability-protocols.zh.md)提案把 `fork` 放在返回 live Session 的服务上。本 Note 把数据 fork 留在 `ReadonlySessionData` 上，把 Agent 激活留在 Session Controller 中。

### PR 顺序

| 步骤 | 改动 | 类型 | 依赖 |
|---|---|---|---|
| 1 | `ReadonlySessionData.fork` 拒绝 `at >= persistedEventCount`；`SessionCommandController.fork` 在已存储事件上选切点 | 行为 | 无 |
| 2 | 新增支持四种切点的 `SessionCommandController.forkSession`；`session.fork` 与 `sidechat.fork` 调用它；从 `SessionForkRequest` 和 Client 的 `sessions.fork` 选项中移除 `origin` | 重构与 wire 改动 | 第 1 步 |
| 3 | `SessionPersistence.create` 接收 `parentSource.continuation`；JSONL 读取来源前缀 | 接口 | 第 1 步 |

第 2 步与第 3 步互不依赖。

## 考虑过的替代方案

**由持久化构造 `forked` 收尾事件，或先存储切点再由上层追加。** 否决。收尾事件及其给模型看的措辞归 `@deepseek-ai/dsh-session` 所有。分第二次写入追加会留下一个带未闭合轮次的已存储子 Session，写打开会把它以 `interrupted` 闭合。

**为切点解析单独建 `@deepseek-ai/dsh-session-fork` 包。** 目前否决。它唯一的调用方是 `forkSession`。切点规则要读 `agent/inbox/spliced`，该事件由 `@deepseek-ai/dsh-agent` 声明，因此这个包会依赖它本应保持独立的 Agent 包。等出现第二个不经过 Session Controller 却需要同一套规则的调用方时，建包才有价值；fork subagent 是候选，而它带上界的切点不在这四种之内。

**`message-before` 指向插话时丢弃整个所在轮次。** 否决。开启第 `k > 1` 步的插话是在第 `1 .. k - 1` 步及其工具结果已在日志中完成之后才被接纳的。切在第 `k - 1` 步的 `step/end` 可以保留这些工作，并以 `forked` 闭合该轮次。

**在 `session.fork` 上保留 `origin: 'side'` 并让它清除继承的输入。** 否决。这会留下两条创建侧栏对话的 Host 路径，其中只有一条清除 todo 列表、plan 模式与目标，并且会把一条侧栏对话规则放进 Session Controller，而它[只承载通用编排](../../../../docs/defensive-patterns/remote-and-api.zh.md)。

**只存储子 Session 而不启动 `Agent` 的冷 fork。** 未纳入。本 Note 的两个功能都不需要它：两者都把子 Session 发布为 live 的 `Agent`。由于不存在 Session 删除，从未被打开的已存储子 Session 也会一直留在持久化中。

**保留 `parentSource.events`，只给 JSONL 增加来源检查。** 否决。调用方仍可传入与已存储前缀不同的前缀，后端必须读取来源并逐事件比较才能发现。读取前缀的代价是同一次读取，并且去掉了第二份副本。

**继续继承只读打开时补出的 `interrupted` 收尾事件。** 否决。它能让崩溃后从未重新打开的 Session 的默认 fork 继续成功并包含崩溃的那一轮，这是本方案放弃的。代价是每个 `SessionPersistence` 后端都必须存储继承数大于共享前缀的子 Session，而每个按 `inheritedEventCount` 划定范围的投影都把来源从未存储的收尾事件当作继承事件。

**在折叠中按 `header.origin` 跳过继承的 `inbox` 事件。** 否决，原因是“继承的状态”一节列出的三种失败：之后带 `removedCount` 的 splice 回放失败，从侧栏对话再 fork 出的分支恢复已丢弃的输入，以及 Client 丢失插话标记。

## 验收标准

- `ReadonlySessionData.fork` 以 `SessionForkError`（`INVALID_BOUNDARY`）拒绝 `at >= persistedEventCount`，且没有任何 fork 子 Session 的 `inheritedEventCount` 与它和来源共享的前缀不同。
- 对只被只读打开过的崩溃 Session 执行默认的 `session.fork` 时只继承已存储的事件：它选取最后一个已存储的 `turn/end`，没有时以 `session/fork-unavailable` 拒绝。期望继承 `interrupted` 收尾事件的那个测试随之修改。
- `client-ui-sidechat` 既不调用 `buildForkSeed` 也不调用 `ctx.agents.create`；`session.fork` 与 `sidechat.fork` 都运行 `SessionCommandController.forkSession`。
- `SessionForkRequest` 没有 `origin` 字段，任何 `session.fork` 请求都不会创建 `origin: 'side'` 的子 Session。
- 侧栏对话子 Session 的输入队列为空，没有 todo 列表、没有生效的 plan 模式、没有目标，并保留带编号的初始标题。分支子 Session 保留来源在切点时刻的队列。
- `message-before` 把其规则表的每一行解析为所述的切点或拒绝；切在插话之前时保留所在轮次此前已完成的步骤，并以 `forked` 闭合该轮次。
- 带 `parentSource` 的 `SessionPersistence.create` 接收 `{ sessionId, endSeq, continuation }`。SQLite 与 JSONL 存储相同的子日志，JSONL 拒绝不存在的来源以及已存储事件少于 `endSeq` 的来源。
- 以只读或写方式打开新的 fork 子 Session，都不会追加 `interrupted` 收尾事件。

## 风险

- **崩溃过的 Session 在重新打开之前，默认分支会少掉最后一轮。** `interrupted` 收尾事件只存在于内存中时，默认的 `session.fork` 继承到上一个已完成轮次，不含崩溃的那一轮；目前它包含该轮。崩溃的那一轮是唯一一轮时，fork 以 `session/fork-unavailable` 被拒绝；目前它会成功。写打开存储了收尾事件之后，同一请求又会包含该轮。`latest-started` 始终包含崩溃的那一轮，并以 `forked` 闭合它。
- **JSONL 创建 fork 时要读取来源。** 每次 fork 增加一次对来源前缀的顺序读取，日志被压缩时还要解压；冷来源在观察时读一次，在 create 时再读一次。已存储日志无法读取的 live 来源会使 fork 失败，而目前这种 fork 凭内存中的事件成功。
- **`message-before` 在本方案中没有调用方。** 在有功能选用它之前，切点函数的测试是它唯一的覆盖。它的同步骤规则会把步骤 `k` 内更早的消息留在一个已闭合且没有 assistant 回复的轮次里，直到子 Session 运行下一个轮次。
- **从 `session.fork` 移除 `origin` 是 wire 改动。** 通过 `session.fork` 创建侧栏对话的外部调用方必须改调 `sidechat.fork`，该改动需要升级指南。
