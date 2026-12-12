# Agent Note: 分层的 Session fork：对话分支与侧栏对话

Status: proposed

[English](2026-11-30-layered-session-fork.md) | 中文

## 问题

一次 fork 会创建一个新的 Session（子 Session），其事件日志以另一个 Session（来源）已存储的前缀开头，通过 Segment 引用共享或按字节复制。当前 `master` 上有两个对话功能按 `SessionId` 分叉会话：对话分支（[`packages/api/session-controller`](../../../../packages/api/session-controller/src/commands.ts) 中的 `session.fork`）与侧栏对话（[`packages/experimental/client-ui-sidechat`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) 中的 `sidechat.fork`）。

#9063 引入了 [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts) 与 `agents.createFromData` 并迁移了 `SessionCommandController.fork`；#9832 移除了 `SessionStore.fork`。当前 `master` 仍存在四个结构性缺陷：

1. **[`SessionPersistence.create`](../../../../packages/session/session-persistence/src/index.ts) 的双后端行为不一致。** `PersistedSessionDataService.create` 在内存中校验完整子日志后，将 `parentSource.events`（完整子日志）传给 `persistence.create`。[`SQLite` 后端](../../../../packages/session/session-persistence-sqlite/src/sqlite.ts)会先排空活跃父写入方、校验父会话存在且至少已落盘 `endSeq` 个事件、丢弃 `events.slice(0, endSeq)` 并直接链接父会话已存储的 Segment；而 [`JSONL` 后端](../../../../packages/session/session-persistence-jsonl/src/index.ts)既不排空活跃父写入方，也不校验磁盘上父会话是否存在或是否已落盘 `endSeq` 个事件，而是原样写入调用方传入的 `parentSource.events`，导致两后端前置条件与落盘前缀可能不一致，且 JSONL 写入中途失败时可能残留半成品子目录。
2. **`ReadonlySessionData.fork` 允许切在未落盘的冷读内存修复事件上。** 只读打开（`mode: 'read'`）崩溃会话时会在 `persistedEventCount` 之后合成仅存在于内存的 `interrupted` 收尾事件。`SessionCommandController.fork` 直接在未裁剪的 `source.events` 上计算切点，`ReadonlySessionData.fork` 也未拒绝 `at >= persistedEventCount`（仅用 `Math.min` 截断 `parentSource.endSeq`），导致子会话的 `inheritedEventCount` 大于 `parentSource.endSeq` 或触发 SQLite 已落盘前缀长度报错。
3. **`client-ui-sidechat` 仍手拼 `seed` 并重复实现 Host 编排。** [`forkSideConversation`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) 仍直接调用 `buildForkSeed` 与 `ctx.agents.create({ seed, parentSource, inheritedEventCount })`，与 `SessionCommandController.fork` 重复实现来源观察、沿祖先链查找工作区、`agentPresets` 组装、默认模型绑定及工作区挂接，并在业务代码中手算 `SessionSeq` 切点。
4. **`session.fork` 对 `origin: 'side'` 的队列清理不一致且缺少 `'latest'` 与冷分叉。** `SessionCommandController.fork` 支持传入 `origin: 'side'`，却未像 `sidechat.fork` 那样在子会话 `setup` 中取消继承的待处理 `inbox`，形成两条队列语义不一致的侧栏创建路径；同时 `session.fork` 缺少 `'latest'` 切点与只落盘不启动 live `Agent` 的冷分叉选项（`activate: false`，供 LiveShare 访客分叉等按需延迟启动 `Agent` 的场景使用）。

## 提案

自底向上分为五层，将纯 Session 日志切点解析与数据分叉同 Host 侧 `Agent` 激活及业务持久状态重置彻底解耦：`SessionPersistence` 只接收 `endSeq` 之后的子会话自有 `continuation`；`ReadonlySessionData.fork` 强制校验 `at < (persistedEventCount ?? seq)` 并补齐结构闭合事件；`@deepseek-ai/dsh-session-fork` 直接在 `ReadonlySessionData` 上解析声明式 `SessionForkCut`（`exact`、`latest-completed-turn`、`latest-started`、`message-before`），零 `sessionQuery`、`RemoteError`、`Agent`、`preset` 或 `Workspace` 依赖；`@deepseek-ai/dsh-api-session-controller`（`ctx.sessionController.forkSession`）统一持有 `observeSession`、`RemoteError` 映射、`ApiSessionAgentController` 的 preset 组装、live `agents.createFromData` 激活（或冷分叉 `child.close()`）与工作区挂接，供 `session.fork` 与 `sidechat.fork` 共用。

### 术语

- **Session：** 一份不可变 header 加一份仅追加、按 `0, 1, 2, …` 编号的事件日志。
- **来源与子 Session：** 提供已存储事件前缀的源 Session，以及分叉新建的子 Session。
- **切点（`at`）：** 子 Session 继承的最后一个已存储来源事件的包含式 `SessionSeq`。切点为 `9` 表示继承事件 `0 .. 9`（`endSeq` 与 `inheritedEventCount` 均为 `10`）。
- **续接事件（`continuation`）：** 子 Session 从 `endSeq` 开始的自有初始事件——固定以 `session/end-seed { inherited: true }` 开头，当 `at` 落在未闭合轮次内时紧跟原因为 `forked` 的收尾事件（`tool/result`、`step/end`、`turn/end { reason: { kind: 'forked' } }`）。
- **已存储、已加载、live：** 已存储 Session 仅存在于持久化中；已加载 Session 在内存中持有 `ReadonlySessionData` 或 `SessionData`；live Session 已进入 `ctx.sessions` 并在 `ctx.agents` 中发布了 `Agent`。
- **主 Session 与辅助 Session：** 主 Session 的 header 中 `origin` 为 `undefined`；辅助 Session 的 header 携带 `origin: 'side'`（侧栏对话）或 `origin: 'subagent'`（委派子代理，不可作为侧栏对话的来源）。
- **setup：** `agents.createFromData` 在 `Session` 进入 `ctx.sessions` 之后、`Agent` 正式发布之前执行的预发布初始化（`installModelSelection`、`agentPresets.mount` 及持久重置事件写入）。

### Host 对话分叉的完整步骤

1. `ctx.sessionController.forkSession` 通过 `ctx.sessionQuery.observeSession(sessionId)` 观察来源（冷来源只读打开，绝不启动源 `Agent`），缺失来源映射为 `RemoteError('session/not-found')`。
2. 调用方的 `plan(source)` 回调校验 `source.header` 准入条件（如侧栏对话拒绝 `side` 与 `subagent` 来源），返回声明式 `SessionForkCut`、激活模式与 `setup` 钩子，不读取 `source.events` 也不手算 `SessionSeq`。
3. `sessionController` 解析来源所属的 `Workspace`（必要时沿 `parentSession` 祖先链回溯），并在已挂载 `agentPresets` 时先通过 `ApiSessionAgentController` 线性解析子会话的 `agentPreset`。
4. `@deepseek-ai/dsh-session-fork` 的 `forkSessionData` 读取截至 `source.cursor + 1` 的来源事件，在 `persistedEventCount` 范围内解析 `SessionForkCut`（不满足时抛 `SessionForkError`，由 `sessionController` 映射为 `RemoteError('session/fork-unavailable')`），随后调用 `source.data.fork(childId, { at, meta })`。
5. `ReadonlySessionData.fork` 在内存中校验完整子日志（`[0..at]` + `continuation`），经 `SessionDataService.create` 向 `SessionPersistence.create` 仅传递 `parentSource.continuation` 原子落盘，返回可写子 `SessionData`。
6. 冷分叉（`activate: false`）直接关闭子 `SessionData` 句柄（`await child.close()`）；live 分叉（默认 `activate: true`）通过 `ApiSessionAgentController`（`composeAgent`、`agentOptions`、可选 `clearInheritedInbox` 与 `afterPresetMount`）调用 `ctx.agents.createFromData` 发布 live `Agent`，最后将 `childId` 挂接到目标 `Workspace`。

第 5 步在未闭合轮次（事件 `6 .. 9`，切点 `9`）上的续接示例：

```text
source                              child
0-5  completed turns                0-5  inherited
6    turn/start                     6    inherited
7    step/start                     7    inherited
8    assistant/message              8    inherited
9    tool/call  (no result yet)     9    inherited
10   ... source continues           10   session/end-seed { inherited: true }
                                    11   tool/result (error: tool outcome not in inherited prefix)
                                    12   step/end
                                    13   turn/end { turn, reason: { kind: 'forked' } }
```

事件 `10 .. 13` 即子会话自有的 `continuation`，与 `0 .. 9` 父前缀在同一次持久化提交中落盘。

### 五层职责边界

| 层 | 所属包 | 职责 | fork 操作 | 它不了解的内容 |
|---|---|---|---|---|
| 1. `SessionPersistence` | `packages/session/session-persistence*` | 排空活跃父写入方，校验已落盘 `endSeq` 个父事件，原子链接或复制 `[0..endSeq)` 与 `continuation` | 带 `parentSource.continuation` 的 `create` | 轮次、切点策略、业务功能、`Agent` |
| 2. `SessionData` | `packages/core/session-data` | 校验 `at < (persistedEventCount ?? seq)`，构造子 header 与 `continuation`，在内存中校验完整子日志并经 `SessionDataService.create` 落盘 | `ReadonlySessionData.fork(childId, { at, meta })` | 哪种切点有业务意义、`RemoteError`、`Agent` |
| 3. `dsh-session-fork` | `packages/session/session-fork` | 直接在 `ReadonlySessionData` 上将 `SessionForkCut` 纯解析为 `SessionSeq`（不满足抛 `SessionForkError`）并调用 `source.fork` | `forkSessionData(source, childId, options)` 与 `resolveForkBoundary(log, cut)` | `sessionQuery`、`RemoteError`、`Agent`、`agentPresets`、`agentDefaultModel`、`Workspace`、功能名称 |
| 4. `Session` 与 `Agent` | `packages/core/session-store`、`packages/core/agent` | 将任意可写 `SessionData` 激活为 live `Session` 与 `Agent` | 无（通用 `agents.createFromData` / `agents.resume`） | 该 `SessionData` 是否来自 fork |
| 5. Host API 与功能调用方 | `packages/api/session-controller`、`packages/experimental/client-ui-sidechat` | 按 `SessionId` 观察来源，将 `SessionForkError` 映射为 `RemoteError('session/fork-unavailable')`，组装 `agentPreset`，激活 live `Agent`（或冷关闭），执行 `setup` 重置并挂接 `Workspace` | `session.fork` 与 `sidechat.fork` 共用的 `ctx.sessionController.forkSession(sessionId, plan)` | 原始 `events`、`persistedEventCount`、切点 `seq` 计算、存储后端内部细节 |

#### 第 1 层：SessionPersistence

`SessionPersistence.create` 接收子 header，以及仅携带 `{ sessionId, endSeq, continuation }` 的 `parentSource`，不再从调用方接收被继承事件数组。

```ts ignore-check
interface SessionPersistenceCreateOptions {
  readonly signal?: AbortSignal
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    /** Number of leading stored source events that the child inherits. */
    readonly endSeq: SessionLogOffset
    /** The child's own first events; `continuation[0].seq` equals `endSeq`. */
    readonly continuation: readonly SessionEvent[]
  }
}
```

- 存在 `parentSource` 时，继承前缀长度由 `parentSource.endSeq` 唯一确定（若同时传入 `inheritedEventCount` 则必须等于 `endSeq`；独立的 `inheritedEventCount` 仅保留给不带父来源的 seeded 创建）。
- SQLite 与 JSONL 均先等待本进程内打开的 `parentSource.sessionId` 写句柄 flush 已接受的事件，再校验父会话存在且已持久化至少 `endSeq` 个事件。
- SQLite 将子会话链接到父会话前 `endSeq` 个事件的 Segment 上，并将 `continuation` 写入子会话首段；JSONL 从父会话磁盘文件顺序读取（含按父日志压缩格式解压）前 `endSeq` 个已存储事件，连同 `continuation` 一并写入子会话文件，若提交前失败则清理已创建的子句柄与目录状态。
- 父会话不存在、JSONL 父日志处于待迁移格式、排空写句柄后父事件数仍少于 `endSeq`、seeded header 的 `endSeq === 0` 或子 id 已存在时，`create` 直接拒绝。磁盘存储格式不变。

#### 第 2 层：SessionData

`ReadonlySessionData.fork` 接收精确 `SessionSeq` 切点 `at` 与可选 `SessionForkMeta`：

```ts ignore-check
interface ReadonlySessionData {
  fork(childId: SessionId, options: { at: SessionSeq, meta?: SessionForkMeta, signal?: AbortSignal }): Promise<SessionData>
}
```

1. 校验 `0 <= at < (this.persistedEventCount ?? this.seq)` 且 `events[at]?.seq === at`。指向 `persistedEventCount` 及之后（只读打开时在内存合成的 `interrupted` 收尾事件）的 `at` 直接抛 `SessionForkError`（`INVALID_BOUNDARY`），无需 `Math.min` 截断即可保证 `inheritedEventCount === parentSource.endSeq === at + 1`。
2. 由 `meta` 构造子 header（未传 `meta.cwd` 时继承 `source.header.cwd`）并标记 `isSeeded: true`。
3. 构造 `continuation`：`at + 1` 处的 `session/end-seed { inherited: true }`，以及 `[0..at]` 存在未闭合轮次时原因为 `forked` 的 `openTurnClosers`。
4. 在 `SessionDataService.create` 内存中完成完整子日志（`[0..at]` + `continuation`）校验后，仅取 `log.events.slice(parentSource.endSeq)` 作为 `continuation` 传给 `SessionPersistence.create`，返回可写 `SessionData`。

第 2 层仅负责让切出的日志结构合法且原子写入 `forked` 收尾（避免后续冷启动误判为崩溃并写入 `interrupted`），不触碰任何业务状态（`inbox`、`todos`、`plan`、`goal`），也不对调用方显式所选 `at` 的对话内容或 UI 展示效果做任何保证。

#### 第 3 层：纯 Session 层分叉库（`dsh-session-fork`）

`@deepseek-ai/dsh-session-fork`（`packages/session/session-fork`）运行时仅依赖 `@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-session-data` 与 `@deepseek-ai/dsh-util-values`（外加 `@deepseek-ai/dsh-llm` 的纯类型 `MessageId`）。由于它直接接收 `ReadonlySessionData` 并抛 `SessionForkError`，不引入 `ctx.sessionQuery`（从而不传递依赖 `session-store`、`session-title`、`tool-todo`）也不引入 `RemoteError`（`dsh-typert-protocol`），任何持有 `ReadonlySessionData` 的非 HTTP 调用方同样可以直接复用。

`resolveForkBoundary(log, cut)` 在 `stored = events.slice(0, persistedEventCount)`（排除只读内存补出的 `interrupted` 收尾事件）上解析 `SessionForkCut`；`forkSessionData(source, childId, { cut, toSeqExclusive, meta, signal })` 读取 `source.readEvents(0, toSeqExclusive)`（受 `source.persistedEventCount` 约束），切点不满足时抛 `SessionForkError`，满足时委托 `source.fork(childId, { at, meta, signal })`：

- **`{ kind: 'exact', seq }`：** 调用方显式指定的 `SessionSeq`。仅在 `stored` 为空或 `seq` 越出 `0 .. stored.length - 1` 时拒绝；未闭合步骤或轮次按结构补 `forked` 收尾事件，语义与 UI 展示结果（包括切在可见 `user/message` 之前是否渲染为空对话）由调用方自行负责。
- **`{ kind: 'latest-completed-turn' }`：** 按轮次粒度取 `stored` 中最后一个 `turn/end`，顺延纳入其后的非轮次独立元数据事件（`session/title`、轮次间压缩替换消息、`compaction/end`），并在下一个 `turn/start`、追加型 `user/message` 或 `agent/inbox/spliced` 前停下；`stored` 中无 `turn/end` 时拒绝。
- **`{ kind: 'latest-started' }`：** `stored` 中至少存在一个 `turn/start` 时取 `stored.at(-1)!.seq`；空日志或仅有非轮次元数据的未开始会话拒绝。对 live 来源（`persistedEventCount === undefined`），`toSeqExclusive` 按观察切面的内存游标截断而非未刷盘磁盘计数，配合第 1 层排空写句柄，避免切进内存中已结束的轮次。
- **`{ kind: 'message-before', messageId }`：** 切在 `stored` 内某个轮次中目标 `user/message` 紧前面的日志结构切点原语，供按消息定位的分叉/撤回场景复用：

| `messageId` 在 `stored` 中的位置 | 解析出的切点 `at` | 说明 |
|---|---|---|
| 不存在、落在所有轮次之外（如 `turn/end` 之后的压缩替换消息），或仅存在于 `agent/inbox/spliced` 尚未入轮 | 拒绝（`SessionForkError`） | 目标不是轮次内已接纳的 `user/message` |
| 第 `T` 轮第 `1` 步的首条输入 `user/message` | 第 `T` 轮 `turn/start` 之前第 `T - 1` 轮的已完成前缀（`T === 1` 无前序 `turn/end` 时拒绝） | 丢弃第 `T` 轮开头的 `turn/start` / `step/start` 空壳 |
| 第 `T` 轮后续步骤 `k > 1` 的首条输入 `user/message`（位于第 `k - 1` 步 `step/end` 之后的轮内插话） | 第 `k - 1` 步的 `step/end`（含第 `k` 步 `step/start` 或 `inbox/spliced` 前的独立事件） | 保留第 `T` 轮前 `1 .. k - 1` 步已完成的回复与工具结果，由第 2 层补 `forked` 收尾 |
| 同一步骤 `k` 内的第 2 条或更晚输入 `user/message` | 步骤 `k` 中位于 `messageId` 之前的最后一个非 `runtime-context` 事件 | 保留步骤 `k` 内更早的用户消息并以 `forked` 闭合步骤 `k` 与第 `T` 轮（在发起新轮次前，该前序消息不会自动获得模型回复） |

#### 第 4 层：Session 与 Agent

`packages/core/session-store` 与 `packages/core/agent` 不设 fork 方法。`ctx.agents.createFromData(child, { mode: 'create', agentOptions, setup })` 将可写 `SessionData` 激活为 live `Agent`；创建时冷关闭的子会话后续通过 `ctx.agents.resume` 激活。（`master` 上唯一非对话分叉的 `CreateAgentOptions.parentSource` 调用方 `dsh-subagent` 不在本 Note 范围内。）

#### 第 5 层：Host API 激活（`dsh-api-session-controller`）与功能调用方

`dsh-session-fork` 之上不另建 `agent-fork` 包，也不设带状态的 `ctx.sessionForks` 服务：把子 `SessionData` 变为 live `Agent` 只是普通的 Host Agent 组装，本就由 [`ApiSessionAgentController`](../../../../packages/api/session-controller/src/agent.ts) 唯一持有（`composeAgent` 负责 `installModelSelection` 与 `agentPresets`，`agentOptions` 通过动态 getter 从 `agentDefaultModel` 读取含 `reasoningEffort` 在内的默认模型路由）。

`ctx.sessionController.forkSession(sessionId, plan)` 线性串联 Host 流程：经 `ctx.sessionQuery.observeSession` 观察 `source` → 调用 `plan(source)` → 未挂载 `sessionPersistence` 时拒绝 `activate: false`（`RemoteError('session/fork-unavailable')`）→ 沿 `parentSession` 祖先链解析所属 `Workspace` → 通过 `ApiSessionAgentController` 线性解析 `agentPreset` → 调用 `forkSessionData(source.data, childId, { cut, toSeqExclusive: source.cursor + 1, meta })`（捕获 `SessionForkError` 映射为 `RemoteError('session/fork-unavailable', error.message, { sessionId })`）→ 冷分叉（`activate: false`）直接 `await child.close()`，live 分叉调用 `ctx.agents.createFromData`（在 `agentPresets.mount` 前执行 `clearInheritedInbox`，挂载后执行可选的 `afterPresetMount`）→ 将 `childId` 挂接到 `Workspace`。

- **`session.fork`（对话分支，位于 `dsh-api-session-controller`）：** 省略 `atSeq` 映射为 `{ kind: 'latest-completed-turn' }`，`atSeq: 'latest'` 映射为 `{ kind: 'latest-started' }`，数字 `atSeq` 映射为 `{ kind: 'exact', seq }`；支持主会话冷分叉 `activate: false`（供 LiveShare 访客分叉或后台建分支按需延迟启动 `Agent`）。当 `session.fork` 显式传入 `origin: 'side'` 时，强制要求 `activate !== false`、拒绝 `side` 与 `subagent` 来源、记录 `{ origin: 'side', parentSession }` 并启用 `clearInheritedInbox: true`，避免通用 RPC 产出残留父队列的侧栏子会话。
- **`sidechat.fork`（侧栏对话，位于 `dsh-client-ui-sidechat`）：** 在 `plan(source)` 中拒绝 `side` 与 `subagent` 来源，向 `ctx.sessionController.forkSession` 传入 `cut: { kind: 'latest-started' }`、`meta: { origin: 'side', parentSession }`、`clearInheritedInbox: true`、带编号的初始侧栏标题（`initialSideTitle` 经 `sessionTitle.rename` 写入）以及在 `afterPresetMount` 中按需写入 `todo/write []`、`plan/mode { active: false }` 与 `goal/change`（`operation: 'clear'`）的清理钩子。

### 持久日志状态继承

所有投影都用与 `header.origin` 无关的同一套纯转移规则折叠继承前缀（`seq < inheritedEventCount`）。投影绝不在内部按 `origin` 跳过继承的 `agent/inbox/spliced` 事件：跳过 `< inheritedEventCount` 的插入会让后续记录了 `removedCount` 的日志回放报错，会在从侧栏对话再建普通主分支时让已丢弃的排队输入复活，会抹掉 Client 视图里的历史插话标记，也会阻碍父子会话共享 Segment 检查点。

因此一切业务状态重置都只能在 live `Agent` 的 `setup` 中显式追加持久事件，`SessionPersistence` 与 `SessionData.fork` 绝不写入业务重置事件：

| 持久状态 | 主 Session 分支（`origin: undefined`） | 侧栏对话（`origin: 'side'`） |
|---|---|---|
| 消息、压缩摘要、请求 header、系统提示词分节、工具历史 | 继承 | 继承 |
| 模型选择、Agent preset、权限 preset、沙箱模式、审批策略、`cwd` | 继承（默认模型路由含动态 `provider` / `model` / `reasoningEffort` 回退） | 继承（同左动态默认模型回退） |
| 标题、token 用量、统计、轮次大纲 | 继承（Client 可对新建分支重命名） | token 用量与大纲继承；`sidechat.fork` 在 `setup` 中写入带编号的初始侧栏标题 |
| worktree 记录 | 继承，并标记为非子 Session 创建 | 相同 |
| 排队输入（`inbox`） | `latest-completed-turn` 停在轮次后 `agent/inbox/spliced` 之前；显式 `exact` 切点保留该时刻队列（冷/热分支日志一致） | `sidechat.fork` 与 `session.fork({ origin: 'side' })` 均在 `setup` 中写入持久的 `canceled` `agent/inbox/spliced` 事件（`agent.inbox.clear()`）清空 |
| todo 列表、plan 模式与目标（goal） | 日志中继承（进程内 goal 自动续跑在恢复前保持未触发；todo 在下一轮开始时重置） | `sidechat.fork` 在 `setup` 中按需写入持久的 `todo/write []`、`plan/mode { active: false }` 与 `goal/change`（`operation: 'clear'`）清空；`session.fork({ origin: 'side' })` 仅清空 `inbox` |
| 未开始步骤已认领的输入（`session/end-seed`）、重试计数、未回答提问、action card、subagent 目录、团队任务 | 不继承（仅统计自有事件 `>= inheritedEventCount` 或在 `session/end-seed` 处重置） | 不继承 |

对话分支与侧栏对话均为父子并存型分叉：两者都不修改或归档来源 Session 的日志，也不从来源迁移持久终端、定时任务、文件变更基线或 LiveShare 房间等进程内资源（`sidechat` 仅在子代发布后异步向来源追加侧栏会话 id 记录）。

### 顺序与失败保证

- 若 `plan(source)`、preset 解析、切点解析（`SessionForkError`）或 `SessionPersistence.create` 在提交前失败，磁盘上不残留任何子会话文件或空目录，也不泄漏写句柄。
- 若 `forkSessionData` 落盘成功后 `ctx.agents.createFromData` 失败，`createFromData` 关闭子 `SessionData` 写句柄；子会话作为完整平衡的已存储 Session 保留在磁盘上。
- 若发布后（或冷关闭后）`workspace.attachSession(childId)` 失败，以 `RemoteError('session/workspace-attach-failed', ..., { sessionId: childId, workspaceId })` 报告子会话与工作区 id。

### 与既有记录的关系

- #9063 已落地 `SessionData`、`SessionDataService`、`ReadonlySessionData.fork`、`agents.createFromData` 及 `SessionCommandController.fork`；#9832 已移除 `SessionStore.fork`。
- [Session 能力协议](2026-09-10-session-capability-protocols.zh.md)提案把 `fork` 放在返回 live Session 的服务上；本 Note 将数据分叉放在 `ReadonlySessionData` 上（切点解析位于纯 Session 层 `@deepseek-ai/dsh-session-fork`），并将 Host live Agent 激活留在 `@deepseek-ai/dsh-api-session-controller`。

### PR 顺序

| 步骤 | 改动 | 类型 | 依赖 |
|---|---|---|---|
| 1 | `SessionPersistence.create` 将 `parentSource.events` 改为 `parentSource.continuation`（SQLite 与 JSONL 均排空活跃父写入方、校验前 `endSeq` 个已存储事件并清理失败残留），且 `ReadonlySessionData.fork` 拒绝 `at >= persistedEventCount` | 接口 | 无（#9063 与 #9832 已合入） |
| 2 | 新增纯 Session 层包 `@deepseek-ai/dsh-session-fork`（基于 `ReadonlySessionData` 的 `resolveForkBoundary` 与 `forkSessionData`，支持 `exact`、`latest-completed-turn`、`latest-started`、`message-before`），在 `ctx.sessionController.forkSession` 提供 Host 激活与工作区挂接（支持 `atSeq: 'latest'`、`activate: false` 冷分叉、动态 `reasoningEffort` 默认模型回退及 `origin: 'side'` 队列清理），并将 `client-ui-sidechat` 迁至该入口 | 行为 | 第 1 步 |

## 考虑过的替代方案

**由 `SessionPersistence` 合成 `forked` 收尾事件，或先无 `continuation` 落盘再由上层追加收尾事件。** 否决。轮次闭合规则与给模型看的合成工具报错措辞归 `@deepseek-ai/dsh-session` 所有，不应下沉到存储后端；分两步写入则会在两次写入之间暴露未闭合轮次，一旦被写打开就会误判为崩溃并写入 `interrupted`。

**在第 3 层引入 `ctx.sessionQuery`、`RemoteError`、`Agent` 激活、`agentPresets`，或另建 `agent-fork` 包。** 否决。`dsh-session-query` 依赖 `session-store`、`session-title` 与 `tool-todo`，`RemoteError('session/fork-unavailable')` 属于 API 协议层；让 `@deepseek-ai/dsh-session-fork` 严格建立在 `ReadonlySessionData` 与 `SessionForkError` 之上可保证 `packages/session/` 零 API、`Agent`、`preset` 与工作区依赖，而直接复用 `dsh-api-session-controller` 中的 `ApiSessionAgentController` 则无需在额外的 `agent-fork` 包中重复实现 `composeAgent`。

**当 `message-before` 指向轮内插话（steering）时一律丢弃整个所在轮次。** 否决。开启后续步骤 `k > 1` 的插话 `user/message` 发生在前 `1 .. k - 1` 步及其工具结果已在日志中完成之后；切在第 `k - 1` 步的 `step/end` 并以 `forked` 闭合当前轮次，可完整保留该轮已完成工作。

**在 `inbox` 投影折叠中按 `header.origin` 跳过继承事件，而不写入持久的 `canceled` 事件。** 否决。跳过 `< inheritedEventCount` 的插入会让后续带 `removedCount` 的日志回放报错，会在从侧栏对话再建普通主分支时让已丢弃的排队输入复活，会抹掉 Client 视图的历史插话标记，也会阻碍父子共享 Segment 检查点。

**对 live 来源把 `{ kind: 'latest-started' }` 定义为磁盘上尚未 flush 的事件计数。** 否决。live 写句柄异步缓冲已接受事件；按磁盘已刷盘偏移截断可能切进内存中已发出 `turn/end` 的已完成轮次。按观察切面的内存游标截断并由第 1 层排空活跃写入方即可保留完整轮次。

## 验收标准

- 带 `parentSource` 的 `SessionPersistence.create` 仅接收 `{ sessionId, endSeq, continuation }`，在 SQLite 与 JSONL 上均先排空活跃父写入方并校验前 `endSeq` 个已存储事件，失败时不残留子会话文件或目录，两后端产出的子日志一致。
- `ReadonlySessionData.fork` 以 `SessionForkError`（`INVALID_BOUNDARY`）拒绝 `at >= persistedEventCount`，使 `inheritedEventCount` 恒等于 `parentSource.endSeq`。
- `@deepseek-ai/dsh-session-fork` 不依赖 `session-query`、`typert-protocol`、`Agent`、`agentPresets`、`agentDefaultModel` 或 `Workspace` 包；不满足条件的语义切点（`latest-completed-turn`、`latest-started`、`message-before`）及越界 `exact` 切点统一抛 `SessionForkError`，由 `ctx.sessionController.forkSession` 映射为 `RemoteError('session/fork-unavailable')`。
- `client-ui-sidechat` 不再调用 `buildForkSeed` 或 `ctx.agents.create({ seed, parentSource })`；`session.fork` 与 `sidechat.fork` 均经由 `ctx.sessionController.forkSession` 与 `@deepseek-ai/dsh-session-fork` 完成分叉。
- `session.fork` 支持 `atSeq: 'latest'` 与主会话 `activate: false` 冷分叉（关闭 `SessionData` 而不启动 `Agent`），并在 `origin === 'side'` 时统一清空继承 `inbox`；`sidechat.fork` 保持带编号初始侧栏标题及 `inbox`、`todo`、`plan`、`goal` 的持久清理行为。

## 风险

- **崩溃来源在只读打开与写恢复后的默认分支差异：** 由于 `persistedEventCount` 排除只读内存补出的 `interrupted` 收尾事件，尚未被写打开修复的崩溃会话在执行 `{ kind: 'latest-completed-turn' }` 时会回退到上一个已落盘的 `turn/end`（不包含崩溃的最后一轮），而在该来源被写打开持久化写入 `interrupted` 后则会包含该轮；`{ kind: 'latest-started' }` 则始终包含截至 `persistedEventCount - 1` 的崩溃轮次并以 `forked` 收尾。
- **JSONL 创建分叉时读取父日志：** JSONL 的 `create` 在传入 `parentSource` 时改为打开并顺序读取（压缩时含解压）父会话前 `endSeq` 个已存储事件，不再盲写调用方传入的 `events`，因此磁盘上处于待迁移格式或不可读的父日志会与冷读及 SQLite 一样直接拒绝分叉。
- **同一步骤内的 `message-before` 切点：** 切在步骤 `k` 内第 2 条或更晚输入 `user/message` 之前会以 `forked` 闭合步骤 `k` 与所在轮次，使步骤 `k` 内更早的用户消息留在已闭合轮次中，在发起新轮次前不会自动获得模型回复。
- **冷分叉产物的生命周期：** 以 `activate: false` 创建且从未恢复为 live 的子会话会保留在持久化存储中，直至存储层与目录支持会话删除。
