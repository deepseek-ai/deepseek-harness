---
description: "为测试提供先决依赖挂载、生产 AgentLoop 驱动、职责明确的 Agent 桩与 Session fixture。"
kind: "package-library"
---

# @deepseek-ai/dsh-agent-loop-testkit

[English](README.md) | 中文

## 概述

使用 `dsh-agent-loop-testkit` 可以为 AgentLoop 测试准备标准先决条件和生产 loop 驱动，避免重复设置。harness 可以创建真实 Agent，并公开 Inbox 输入认领能力，以测试持久事件、恢复、通知和认领行为。Session fixture 还提供可写日志、Store 准备、由 Store 发布的实时 Session，以及无需 AgentLoop 的已解码日志重放。只需编辑队列的消费方测试应选择进程内 Inbox 桩；待处理输入绝不应被访问时，应选择快速失败的 Inbox。测试仍然负责适配器、可选插件、加载顺序和上下文释放，本包不会添加模型可见行为。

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

仅测试消费方且使用结构化 Agent 桩的测试可调用 `provideWorkingDirectoryFixture(ctx, defaultDirectory?)`。它只提供目录值，不校验路径、不切换目录，也不记录事件。目录行为测试使用 `mountAgentLoopTestDependencies(ctx, { workingDirectory: true })` 与真实临时目录。

本包为 AgentLoop 测试提供可用的服务拓扑，并要求测试明确选择生产 Inbox 行为或结构化桩。

### 驱动生产 Agent

测试已挂载 AgentLoop 时，可用 `createTestAgent(ctx, sessionId, agentOptions?, meta?)` 创建由测试上下文持有的 Agent。需要提前释放句柄时，直接调用 `ctx.agents.create()`。

当测试覆盖持久 Inbox 事件、投影恢复或校验、实时 Inbox 通知，或 loop 驱动的认领策略时，使用 `mountAgentLoopTestHarness()`。应在挂载先决依赖后、创建 Agent 前挂载所有对加载顺序敏感的消费方。上下文拥有 loop 以及该 harness 返回的每个 Agent。

```ts
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'

const ctx = new Context()

await mountAgentLoopTestDependencies(ctx)
// Register the test adapter and any load-order-sensitive plugins here.
const harness = await mountAgentLoopTestHarness(ctx)
const agent = await harness.create(brandString<SessionId>('test-agent'))
declare const message: UserMessage

agent.inbox.append('next-turn', message)
const admitted = harness.claim(agent, 'next-turn', 1)
```

依赖辅助函数通过 `options` 转发系统提示词与工具注册表配置，除这些服务自有的默认值外不提供测试默认值。插件加载失败会使辅助函数调用被拒绝；顺序中较早激活的服务仍归上下文所有，并在上下文释放时一并解除。

依赖辅助函数会挂载持久化 SessionData 服务，因此 Agent 通过测试挂载的持久化后端存储事件，没有后端时则留在内存中。自行组合拓扑且不需要存储的测试可以挂载 `MemorySessionDataService` 来提供 `ctx.sessionData`。它创建数组支撑的数据，把全部事件保留在内存中，并以 `SessionPersistenceNotFoundError` 拒绝每次打开，因为不存在已存储的 Session。`replayDecodedLog({ header, events, inheritedEventCount, eventState }, { checkpoint? })` 是它对应的同步恢复能力：按给定别名状态校验已解码的存储日志，不执行 I/O，返回独立可写的内存数据；调用方随后使用 `Session.fromData(data, { mode: 'restore' })`。其 `checkpoint` 行像读模式打开从投影缓存播种那样，播种回放数据的 State Map cell：只有当 key 以该行的 `stateVersion` 处于 live、其状态通过 `stateSchema`、seq 不越过日志末尾、且转移能把它折叠到日志末尾时才使用该行，其余 key 在首次读取时从 `init` 起在整条日志上折叠。已登记的状态用 `data.getState(key)` 读取。`checkpointRowsOf(ctx, subject)` 按投影缓存的写入方式把一个 Session 或其数据的持久化状态编码成 `{ver, seq, val}` 行（`ctx` 未使用），`restoreCheckpoint(ctx, rows, log)` 经已挂载的 Memory provider 从这些行回放完整的已解码日志，返回日志末尾的投影 `snapshot` 与刷新后的 `checkpoint` 行，供测试检查检查点加其后缀等于完整回放；被单元 `viewSchema` 拒绝的恢复状态会在该快照读取处抛出。`snapshotEvents()` 正常返回冻结快照，`readEvents()` 可用。数组实现不支持 `fork`，以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝；没有写句柄时 `flush()` 与 `close()` 是空操作。

```ts
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const ctx = new Context()
await ctx.plugin(MemorySessionDataService)
```

### 准备 Session fixture

当测试需要 Session 对象但不需要运行中的 AgentLoop 时，使用这些辅助函数。它们只是测试 fixture：不注册任何产品行为，也不更改模型请求。`createUnpublishedSession` 与 `replaySessionFixture` 要求调用方测试把 `MemorySessionDataService` 挂载为 `ctx.sessionData`，且不写入磁盘。`createLiveSession` 使用调用方挂载的 provider；当该 provider 配有真实存储后端时，发布前 flush 的种子事件和构造标记以及后续实时事件都会经它持久化，因此测试负责隔离和清理该存储。

`createUnpublishedSession(ctx, { id, meta?, header?, seed?, inheritedEventCount?, projections? })` 以 `ctx.sessionData` 创建的新日志构造具体 `Session`；该服务必须是本测试挂载的 `MemorySessionDataService`。`createDetachedSession(ctx, options)` 接受同样的选项，在测试所挂载的任意 `sessionData` 服务的数据上构造同样未进入 Store 的 `Session`，与 agent loop 创建数据的方式一致：持久化服务没有挂载持久化后端时把数据留在内存，挂了后端时会存储 header 与种子，并由调用方 fiber 在卸载时关闭写句柄。测试自身的 provider 不是 Memory 时使用它。provider 不保存 Session 状态、句柄或计数器；每次调用只校验本次输入并返回独立可写的日志。`append` 同步生效，`surface` 与 `deriveMessages()` 公开派生历史，种子事件按任何新 Session 的同样方式重放。fixture 不持有 provider 或缓存，不创建 Context 或插件，从不进入 Store，也不发布任何 `session/*` 事件。省略 `header` 时，存储元数据由 `id` 与 `meta` 合成；显式 `header` 是借来的存储元数据，必须携带相同的 `id`，此时忽略 `meta`。适用于只需要日志的单元与投影测试。

`createLiveSession(ctx, { id, seed?, meta?, inheritedEventCount? })` 通过 `ctx.sessionData` 创建数据，并在调用方 fiber 拥有的 effect 内，以 Store 自身的 enter 与 announce 步骤把 Session 发布到 `ctx.sessions`。`id` 是测试显式选择的强类型具名标识，必须提供；不存在计数器，也不会自动生成 `session-<n>` 名称。`ctx` 必须已挂载 `SessionStore` 与 `sessionData` provider。辅助函数原样使用测试挂载的 provider，包括 `MemorySessionDataService`、`mountAgentLoopTestDependencies` 挂载的持久化服务，以及连接真实后端的服务；它从不安装或替换 Context 服务。只挂载 Store 的测试环境必须显式挂载选定的 provider，否则调用立即失败。调用在 `session/created` 完成后 resolve，返回的 Session 可立即 append，并发布 `session/event`。释放所属 fiber 会关闭数据句柄，并以 `session/disposed` 移除该 Session。生命周期 effect 在第一个 await 之前登记，因此创建期间卸载会等待在途工作，释放已取得的数据，并向调用方拒绝，不会 enter 或 announce 该 Session。创建失败时 Store 中不残留任何内容；抛出异常的 `session/created` 监听器会回滚条目及其数据句柄。

`replaySessionFixture(ctx, { id, events, header, inheritedEventCount, eventState, projections? })` 使用本测试挂载为 `ctx.sessionData` 的 `MemorySessionDataService`，同步恢复一份已解码的存储日志。provider 的 `replayDecodedLog` 按恢复 Session 的同样方式校验并采用这些值；本 fixture 不持有自己的 provider，也从不自行构造底层数据实现。它在日志尚未以恢复标记结尾时追加通常的恢复标记，不执行 I/O，也不发布事件。适用于已持有解码事件的存储后端与格式迁移测试；真实存储 Session 路径的测试应挂载持久化后端并使用 `ctx.sessionData.open`。

`prepareStoredSession(ctx, data, { mode })` 通过公开的 `prepare` 操作，把可写 Session 数据转发给挂载为 `ctx.sessions` 的 Store，并返回尚在 enter 与 announce 之前的 Store 所拥有 Session。它不 flush 数据、不发布 Session，也不接管数据所有权；这些生命周期步骤与失败清理仍由调用方负责。测试直接验证 Store 准备行为时使用它：`createLiveSession` 用它完成准备步骤，操作已打开或已创建数据的测试则在自己的发布或释放流程之前调用它。

```ts
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const ctx = new Context()
await ctx.plugin(MemorySessionDataService)

const draft = await createUnpublishedSession(ctx, { id: SessionId('draft') })
draft.append('turn/start', { turn: 1 })

await ctx.plugin(SessionStore)
const live = await createLiveSession(ctx, { id: SessionId('live') })
live.append('turn/start', { turn: 1 })
```

### 构造结构化 Agent 桩

当测试对象需要可变的待处理列表，但不测试持久性、投影校验、实时 Inbox 通知或驱动的认领策略时，使用 `createInboxStub()`。该桩通过两个进程内数组实现公开队列操作，且绝不会写入 Session。当测试对象不应访问待处理输入时，使用 `unsupportedInbox()`；每次变更都会在首个意外依赖处抛错。当测试不读取或更改模型选择时，使用 `unsupportedModel()`；它的所有操作都会抛错。

```ts
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'

const agent = {
  // ...
  inbox: createInboxStub(),
  model: unsupportedModel(),
}
```

挂载 `AgentRegistry` 后，`await registerTestAgent(ctx, agent)` 以 `startup` 来源发布实现完整运行时 `Agent` 接口的夹具，并等待串行的 `agent/created` 监听器执行完毕。调用返回的 disposer 或释放调用方作用域，都会从注册表中移除该 Agent。`await registerScopedAgent(ctx, session)` 基于一个 Session 构建并注册这样的 fixture，其 `ctx` 携带该 Agent 自己的作用域，因此通过该 `ctx` 进行的注册（例如工具限制）只对这个 Agent 生效。`await scopedAgent(ctx, session)` 构建同样的 fixture 但不注册它，供自行 enter 并 announce 该 Agent 的调用方使用。

### 何时使用

当测试对象是生产 loop 或持久 Inbox 行为时，使用依赖与 loop 辅助函数。只需要编辑队列的消费方领域测试使用结构化桩。当测试探测服务注入失败或部分拓扑时，请直接挂载依赖，因为辅助函数隐藏的正是这类测试必须控制的接线。

### 可能出什么问题

harness 不会挂载任何 LLM（大语言模型）适配器。若测试发送的任务会启动模型请求，请先注册被测路由的适配器。每个测试结束后都应 dispose（资源释放）所属上下文，使 Agent 完全停稳，并解除其作用域注册。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释测试辅助工具的设计；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计

`mountAgentLoopTestDependencies` 按固定依赖顺序——LLM、会话、持久化 SessionData、会话投影注册表、系统提示词注册表、工具注册表、agent 注册表——挂载七个服务插件，并在 `AgentLoop` 之前停下，使调用方控制 loop 加载顺序。`mountAgentLoopTestHarness` 挂载公开的生产插件，通过其服务创建 Agent，并公开生产驱动的认领操作，而不导出 loop 的具体 Inbox 类或投影定义。[`src/inbox.ts`](src/inbox.ts) 仅包含进程内可变桩和快速失败且不支持操作的占位值；它不持有投影或持久事件实现。挂载与驱动实现位于 [`src/index.ts`](src/index.ts)。[`src/session-fixtures.ts`](src/session-fixtures.ts) 委托给 Memory provider、Store 生命周期与恢复日志的采用逻辑，不添加产品行为。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级行为不够用时阅读以下页面。它们从 loop 逐步进入辅助函数挂载的服务以及使用它的测试。

- [Agent loop 包](../../core/agent-loop/README.zh.md)——本辅助函数为生产行为挂载的具体 loop。
- [会话包](../../core/session/README.zh.md)——生产 Inbox 行为使用的持久事件日志。
- [LLM 包](../../llm/llm/README.zh.md)——本辅助函数准备的 LLM 运行时与适配器接口。
- [测试策略](../../../docs/testing.zh.md)——这些测试对应的覆盖层级。
- [test-support 组索引](../README.zh.md)——兄弟 harness 与支持包。

-----

<a id="model-experience"></a>
## 模型体验

无。这些测试专用辅助工具既不组装也不修改模型请求。

#### KV Cache 影响

无；本包自身不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明辅助工具不共享什么。它们是当前包约束，不是任务积压。

- **只共享必需的先决主干**——适配器、可选插件、场景特定的加载顺序与上下文清理仍由调用方负责。
- **生产 harness 没有适配器默认值**——启动 loop 的测试必须注册其实际使用的路由。
- **可变 Inbox 桩仅存在于进程内**——只要持久事件、投影恢复或校验、实时通知或认领策略属于测试对象，就应使用 harness 创建的 Agent。
- **不支持操作的 Inbox 不接受变更**——只要待处理输入属于测试对象，就应使用可变桩或 harness 创建的 Agent。
- **Session fixture 不进入产品流程**——`createUnpublishedSession` 从不发布，`createLiveSession` 不修改 Context 服务，也不自行挂载 AgentLoop 或持久化后端，`prepareStoredSession` 把 enter、announce 与数据清理留给调用方，`replaySessionFixture` 不读取存储。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
