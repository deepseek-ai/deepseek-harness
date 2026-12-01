---
kind: upgrade-guide
description: "会话数据迁入新的库包 `@deepseek-ai/dsh-session-data`；会话经 `ctx.sessionData` 创建、恢复、读取与 fork，该服务由插件 `@deepseek-ai/dsh-session-data-persisted` 提供。"
---

# agent 会话经 Session 数据创建、打开与 fork

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-session` 保留事件与 surface 定义，以及 `Session` 与 `SessionStore` 接口。`@deepseek-ai/dsh-session-data` 是库：导出数据接口、数组实现，以及抽象的 `ctx.sessionData` 服务（`SessionDataService`）。`@deepseek-ai/dsh-session-data-persisted` 是 provider 插件，通过已挂载的持久化后端存储每个打开 Session 的事件。

自定义 `@deepseek-ai/dsh-agent-loop` 组合必须挂载 `sessionData` 的 provider；否则 AgentLoop 保持未加载，创建失败。随产品交付的 bundle 已挂载持久化 provider；它不注入投影注册表，也不注入持久化服务，每次调用时解析 `ctx.sessionPersistence`。已存储 Session 不存在时仍抛出 `SessionPersistenceNotFoundError`。

以下名称从 `@deepseek-ai/dsh-session` 迁往 `@deepseek-ai/dsh-session-data`：`SessionDataService`、`ReadonlySessionData`、`SessionData`、各 `SessionData*Options` 类型、`ArraySessionData`、`ReadonlyArraySessionData`、`appendInheritedSeedMarker`、`buildForkCreation`、`SessionStateDefinition`，以及三个 `SESSION_DATA_*` 错误码。`validateSessionLog` 仍位于 `dsh-session-store`。

`Session.readonlyView(): ReadonlySessionData` 与 `SessionStore.prepareFromData(data, options): Session` 经模块增强加入 `dsh-session` 的接口；调用方必须依赖 `@deepseek-ai/dsh-session-data`。自定义 `AgentFactory` 实现必须增加 `createFromData`；自定义 `SessionObservation` 对象必须增加 `data: ReadonlySessionData`。

状态按定义读取。`evaluateState(definition)` 首次读取时从 `init` 起把一个 `SessionStateDefinition` 折叠到整条日志上，之后只应用新追加的事件；每个数据对象按定义对象各保留一份折叠结果，无需登记。Session Store 导出 `requestHeaderStateDefinition` 与 `requestContextStateDefinition`，由 `Session.requestHeader()` 与 `Session.requestContext()` 求值；`foldRequestHeader` 已移除。按 key 读取已登记定义将随投影注册表提供。

对 Session 数据调用 `fork(childId, { at, meta })` 会通过 `ctx.sessionData.create` 创建带种子的子数据，因此存储后端在创建时收到完整的子日志；`ctx.agents.createFromData(data, { mode })` 在这份数据上发布 Agent。数组数据以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝 `fork`。

- **内核检查点行暂时缺失。** 本版本不登记 host-only 的 `requestHeader` 与 `requestContext` 投影，因此新检查点不含这两行；`Session.requestHeader()` 与 `Session.requestContext()` 仍在每个 Session 上重新计算这两个状态。它们是派生的 host-only 数据，没有客户端可见面，也不上 wire；缓存中已有的行被安全忽略，待 Store 重新登记这些定义后恢复。Store 重新登记后两行以相同格式返回。
- **校验可能报告不同的首个错误。** `checkSessionLog` 校验头部、事件信封、序号与继承切点；surface 重放现在在其后运行，发生在构造 Session 时或 `validateSessionLog` 内部，因此多点非法的日志可能报告与原先不同的首个错误。

## 迁移

1. 在每个创建或恢复 agent 的 `cordis.yml`、patch 或 overlay 中，把 provider 挂载到 `@deepseek-ai/dsh-session-store` 与持久化后端旁，并在解析该树的 `package.json` 依赖中加入其包：

   ```yaml
   - id: session-data-persisted
     name: '@deepseek-ai/dsh-session-data-persisted'
   ```

2. 使用 `ctx.plugin` 时，在 `SessionStore` 之后加载 `PersistedSessionDataService`。测试可以使用 `mountAgentLoopTestDependencies`；其 `MemorySessionDataService` 不能打开已存储的数据。
3. 按“变更”一节的清单迁移导入；其余从 `@deepseek-ai/dsh-session` 的导入不变。
4. 实现 `AgentFactory.createFromData`，在失败与拆除时关闭已交接的数据；自定义 `SessionObservation` 对象提供 `data`。
5. 通过 `ctx.sessionData.create(header)` 与 `ctx.sessions.prepareFromData(data, { mode: 'create' })` 构造可作为 fork 来源的 Session，或经 `session.readonlyView().fork(childId, { at })` 执行 fork。
6. 把 `foldRequestHeader(events, from)` 换成 `events.reduce<EpochHeader | null>(requestHeaderStateDefinition.apply, from ?? null) ?? undefined`，或读取 `session.requestHeader()`。
7. 确认迁移：创建一个 agent，重启，用同一个 Session ID 恢复，然后对它 fork。
