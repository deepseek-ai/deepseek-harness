# Agent Note：会话数据是一项服务，请求态是在它之上定义的状态

Status: implemented

[English](2026-12-01-session-data-service.md) | 中文

## 问题

[Session Store 拆分](../../../../packages/core/session/README.zh.md)之后，`@deepseek-ai/dsh-session` 只剩定义，`Session` 与 `SessionStore` 迁入提供 `ctx.sessions` 的 `@deepseek-ai/dsh-session-store`。但这个类仍同时承担三件事：它拥有一个 Session 的持久日志与写句柄，折叠消息面，并维护请求态的两份手写增量缓存（`headerFold` 与 `contextFold`）。

- **数据没有独立的存在形态。** 创建一个 Session 要在一步之内校验种子、打开存储、构造对象。恢复在同一条路径里读取已存日志、修补被中断的最后一轮并把 closers 写入磁盘。分叉从父会话的私有日志构造子种子。没有任何东西能把可写数据交给 agent 工厂，也没有哪个测试能在不启动 store 的情况下验证数据行为。
- **存储不可替换。** 唯一的实现嵌在类里。
- **请求态不是一个定义。** 最后一个 `request/header` 事件之后的规范头部、最后一个 `request/context` 事件之后的路由元数据，由两段操作私有字段的私有循环计算。它们正确且增量，但没有任何值描述它们，别的代码无法命名、复用、登记或持久化它们。
- **依赖方向被堵住。** 计算已登记会话状态的通用机制应当位于投影层之下。旧的单一包一旦依赖 `dsh-session-projection` 就成环，所以早先的设计让数据层向投影注册表要状态。

## 决定

一个 Session 的数据成为一等的服务缝，Session Store 是它的第一个消费者。

- **`@deepseek-ai/dsh-session-data`** 负责 `SessionDataService`（`ctx.sessionData`）、内存实现、分叉构造、状态注册与读取。它接收状态 schema，无需依赖具体投影或存储后端。
- **`@deepseek-ai/dsh-session-data-persisted`** 在相应服务已挂载时使用 `ctx.sessionPersistence` 存储数据，使用 `ctx.sessionProjectionCache` 管理检查点。
- **`@deepseek-ai/dsh-session-store`** 基于数据服务实现 `Session` 和 `SessionStore`，负责计算会话内容视图并注册内核状态定义。
- **依赖方向。** Session Store 使用数据服务，数据服务使用会话定义。投影注册表向服务注册状态，并发布这些状态的视图。

### 会话数据对象

`ReadonlySessionData` 是一个 Session 经校验、深冻结的 header、继承的分叉切点、已提交事件日志以及由日志派生的读取。`readEvents(range)` 与 `readonlyView()` 是稳定读法；`eventAt` 与 `snapshotEvents` 仍是过渡读法，只给投影注册表使用。`SessionData` 增加由 `Session` 类驱动的写侧：校验之后的 `append(events)`、把存储尚未收到的事件写出的 `flush()`，以及幂等的 `close()`——释放写句柄而视图保持可读。可写数据由取得它的一方拥有，在拆除时以 `close()` 释放；它在任何 `Session` 被构造之前就已存在，并且可以被持久地写入种子。

数据层的状态计算是[Session 状态归属](2026-12-07-session-state-ownership.zh.md)的 State Map：一个 `SessionStateDefinition<K, S>`——一个 `key`、一个 `init(header, inheritedEventCount)`，以及一个纯函数 `apply(state, event)`（事件不改变状态时返回同一引用）——登记到服务上，经 `getState(key)` 按 key 读取，它对数据的已提交事件做增量折叠。`apply` 是纯转移：事件改变状态时它只分配下一个状态对象，从不冻结该对象。`getState` 返回数据内部持有的引用，不做冻结；调用方必须把返回的状态视为只读。需要不可变内核视图的代码通过 `Session.requestHeader()` 或 `Session.requestContext()` 读取。本次变更交付的是收定义的 `evaluateState(definition)`：按定义对象为键的本地折叠，不涉及登记；State Map 取代了它。

### 持久化 provider

`PersistedSessionDataService extends SessionDataService`；它实现 protected `createData(header, options)` 钩子与写入/读取 `open` 重载。

- 基类的 `create(id, meta, options)` 先用 `buildSessionHeader` 构建当前格式头部，`create(header, options)` 接受完整头部；provider 的 protected `createData(header, options)` 用 `checkSessionLog` 校验 id、header 与 seed，该校验已不再重放 surface。对分叉子会话，它先追加继承的种子标记并运行 `validateSessionLog`，因为存储会在创建时提交完整的子日志，绝不能存下无法重放的日志；它只把父前缀之后的事件交给存储，后端从父会话的已存储日志取得该前缀。随后它创建存储句柄；没有挂载后端时则完全留在内存中。
- `open(id, { mode: 'write' })` 先取得写句柄，从而排除对同一 id 的并发恢复。它读取已存日志，用 `interruptedTurnClosers` 为被中断的最后一轮合成 closers，校验修补后的日志，并在任何 Session 存在之前把 closers 写盘。
- `open(id, { mode: 'read' })` 读取完整日志后立即释放句柄，只在内存里关闭被中断的最后一轮，完成校验，并把校验失败映射为带 `SESSION_DATA_CORRUPT` 错误码的 `HarnessError`。它返回记录 `persistedEventCount` 的快照。

只读数据的 `append` 以 `SESSION_DATA_READONLY` 拒绝；服务实例随其插件过期后，`create`、`open` 与绑定数据的 `fork` 以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，数组数据的 `fork` 也以它拒绝。

### Agent 会话从数据开始

`AgentFactory.start` 通过 `ctx.sessionData.create(id, meta, options)` 新建数据，接管调用方传给 `ctx.agents.createFromData` 的可写数据，或以可写方式打开已存储的数据。循环调用 `ctx.sessions.prepare(data, { mode })` 时，新建和接管数据用 `'create'`，重新打开数据用 `'restore'`。循环负责刷盘、登记、发布与拆除。循环外的调用方也使用 `prepare`，执行 `await data.flush()` 后依次调用 `ctx.sessions.enter(session)` 和 `ctx.sessions.announce(session)`。调用方负责后续刷盘，并在拆除后调用 `data.close()`。

surface 重放从日志校验中移出：定义包里的 `checkSessionLog` 独立校验一份日志，不再接触 surface；Session Store 里的 `replaySurfaceEvents` 驱动校验器。因此对于有多处非法的日志，最先报告的错误可能与先前逐事件交错的校验不同。

### 由模块增强贡献的成员

数据包通过增强 `@deepseek-ai/dsh-session` 声明 `Session.readonlyView(): ReadonlySessionData` 与 `SessionStore.prepare(data, options): Session`。Session Store 中的类实现这两个接口，`Session.fromData(data, options)` 是作用于相同数据与 mode 的类级构造入口；`SessionConstructionOptions` 携带共享的 `{ mode: 'create' | 'restore' }`。[Session Store](../../../../packages/core/session-store/README.zh.md)规定构造后的数据归属、哪些失败会释放数据以及分叉时如何选择模式。

### 请求态即定义

已经拥有 `canonicalHeader` 与 `headerEquals` 的 `session-store/src/request-header.ts` 现在声明 `requestHeaderStateDefinition` 与 `requestContextStateDefinition`。它们留在包内：只有 Session 读取它们，因此包根入口不再导出。每个都是朴素的 `{ key, init, apply }` 对象：`init` 为 `null`，只有匹配的事件才产生新状态——规范化后的 header，或路由元数据的副本。这些转移是纯函数，只分配下一个状态，从不冻结它。拥有该状态的 Session 在首次通过 `Session.requestHeader()` 或 `Session.requestContext()` 把内核状态交给读者时，对其深冻结一次，之后持续返回同一个冻结对象。因此没有任何读者会收到的中间状态不承担冻结开销。`Session` 用 `this.data.getState(requestHeaderStateDefinition.key)?.value ?? undefined` 读取它们；初始的 `null` 映射为接口承诺的 `undefined`。静态工厂构造的 detached 会话与 store 拥有的会话读到相同的值，因为计算发生在它们各自持有的那份数据对象上。

## 状态恢复

[会话状态归属](2026-12-07-session-state-ownership.zh.md)规定按键读取、状态代际与持久化机制。`requestHeader` 与 `requestContext` 的定义没有检查点字段，即使有缓存也从日志恢复。冷观测通过 `ctx.sessionData.open(id, { mode: 'read' })` 打开数据，经 `SessionObservation.data` 提供只读视图。

## 考虑过的替代方案

**保留两段私有折叠。** 这是 master 的形状，完全保留请求态行为，但没有任何值描述一个状态，后续变更还得从头改写这些折叠。不采用，改为在数据对象上对定义求值。

**把请求态定义放进 `dsh-session-data`。** 这样数据包既是消费者又是登记者，还得为 `callConfigEquals` 依赖 `dsh-llm`。谁使用状态谁定义它；承诺 `requestHeader()` 与 `requestContext()` 的是 Session 接口，而 master 本来就把它们的纯函数放在 Session Store。不采用。

**在数据接口上暴露 `foldThrough` 之类的折叠原语。** 它们描述的是实现手法而不是能力，唯一将来的调用方是投影注册表。不采用；由定义驱动的读法（当时是 `evaluateState`，现在是对已登记定义的 `getState`）是唯一入口。

**移植早先草案里由注册表支撑的读取。** `stateOf(definition)` 委托给投影注册表、带类型的 key 重载、注册表拥有的 `stateSnapshot` 确实给数据层带来了读法，但它们已被推翻，因为两层都在计算状态，而且 provider 不得不依赖投影层。照原样重建等于写下这一系列明知会被移除的代码。推迟到后续变更，以"状态登记进数据服务"的形态出现。

**为内核投影单开 `dsh-session-request` 包。** 它存在只是因为 store 当时不能依赖投影层。拆分之后可以依赖，所以定义住在 Session Store，不再新建包。

**在持久化提供方中注册内核定义。** 这会让存储依赖消费方所需的状态，并排除纯内存组合。注册由 Session Store 负责。

## 影响

- Session 的数据是一个对象、一项服务。Agent 会话从 `ctx.sessionData` 创建、恢复、读取和分叉；内存实现可以替换持久化实现，而无需改动 Session Store 或循环。
- 大多数消费者继续原样导入 `dsh-session`；命名数据类型或驱动数据的包导入 `dsh-session-data`，产品组合挂载 `dsh-session-data-persisted`。
- `evaluateState` 曾是一个公开的、收定义的读法。后续变更删除了它：它仅有的生产调用方——内核读取——改用 `getState`，而第二条按对象为键的计算路径会让“状态归 SessionData”出现例外。
- Session Store 通过稳定键读取两项请求状态。
- 四个私有折叠字段与两段手写循环由两个内核状态定义取代；类保留 `frozenHeader` 与 `frozenContext`，以便把每个新内核状态只冻结一次，随后把同一个对象交给读者。
- 持久化格式没有任何变化：header、事件、标记与 closers 的写出方式与之前完全相同。
- 本系列同时携带一个单独评审过的 PR 带来的空种子行为变化，记录在它自己的升级指南中。

## 相关

- [会话定义](../../../../packages/core/session/README.zh.md)独立于 Session Store 实现。
- [会话 surface](../../../../docs/subsystems/session.zh.md#surface-types)拥有 `SurfaceManager` 维护、`Session.fromData` 重放的有序视图。
- [弃用同步会话事件读取](2026-09-09-deprecate-synchronous-session-event-reads.zh.md)拥有 `ReadonlySessionData` 承载的过渡读法。
- `docs/upgrade-guide/v0.2.3-alpha.3/` 下的 `dsh-session-data-package` 升级指南列出了新包与新说明符。
- [会话构造](../../../../packages/core/session-store/README.zh.md)拥有构造、所有权与 fork 边界。
