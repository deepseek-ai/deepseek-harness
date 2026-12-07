# Agent Note：会话数据是一项服务，请求态是在它之上定义的状态

Status: implemented

[English](2026-12-01-session-data-service.md) | 中文

## 问题

[Session Store 拆分](2026-12-01-session-definitions-and-session-store.zh.md)之后，`@deepseek-ai/dsh-session` 只剩定义，`Session` 与 `SessionStore` 迁入提供 `ctx.sessions` 的 `@deepseek-ai/dsh-session-store`。但这个类仍同时承担三件事：它拥有一个 Session 的持久日志与写句柄，折叠消息面，并维护请求态的两份手写增量缓存（`headerFold` 与 `contextFold`）。

- **数据没有独立的存在形态。** 创建一个 Session 要在一步之内校验种子、打开存储、构造对象。恢复在同一条路径里读取已存日志、修补被中断的最后一轮并把 closers 写入磁盘。分叉从父会话的私有日志构造子种子。没有任何东西能把可写数据交给 agent 工厂，也没有哪个测试能在不启动 store 的情况下验证数据行为。
- **存储不可替换。** 唯一的实现嵌在类里。
- **请求态不是一个定义。** 最后一个 `request/header` 事件之后的规范头部、最后一个 `request/context` 事件之后的路由元数据，由两段操作私有字段的私有循环计算。它们正确且增量，但没有任何值描述它们，别的代码无法命名、复用、登记或持久化它们。
- **依赖方向被堵住。** 计算已登记会话状态的通用机制应当位于投影层之下。旧的单一包一旦依赖 `dsh-session-projection` 就成环，所以早先的设计让数据层向投影注册表要状态。

## 决定

一个 Session 的数据成为一等的服务缝，Session Store 是它的第一个消费者。

- **`@deepseek-ai/dsh-session-data`**（新增，`packages/core/session-data`）是位于实现栈底部的库。它拥有数据类型、抽象类 `SessionDataService`（`ctx.sessionData`）、内存数组实现、分叉构造与错误码。它对投影、zod、存储后端一无所知，也不依赖 `dsh-llm`。
- **`@deepseek-ai/dsh-session-data-persisted`**（新增插件，`packages/session/session-data-persisted`）是 provider，通过已挂载的 `ctx.sessionPersistence` 存储事件。它生来就是薄的：没有 `inject`、没有启动工作、不依赖 zod 或投影包。
- **`@deepseek-ai/dsh-session-store`** 保留 `Session`、`SessionStore` 与 surface 折叠，并把它们全部构建在数据服务之上。它声明新的依赖；`dsh-session` 与所有领域插件不变。
- **依赖只有一个方向：** store → data → definitions。`agent` 与 `agent-loop` 也通过仅类型的导入引用数据类型，位于 Agent → AgentLoop → 用户应用这条消费者链上。投影注册表与投影缓存依赖 definitions 与 data，对后者只导入 `ReadonlySessionData` 类型。持久化 provider 运行期依赖 data、definitions 与 `dsh-session-persistence`，并且也依赖 store：分叉子日志的整份校验与冷读校验都使用 Store 的 `validateSessionLog`，后者以 `ctx.get('sessions')?.messageProjections` 提供的消息解释器重放 surface。这是目前唯一在库内被接受的例外，依赖关系仍然无环。

### 会话数据对象

`ReadonlySessionData` 是一个 Session 经校验、深冻结的 header、继承的分叉切点、已提交事件日志以及由日志派生的读取。`readEvents(range)` 与 `readonlyView()` 是稳定读法；`eventAt` 与 `snapshotEvents` 仍是过渡读法，只给投影注册表使用。`SessionData` 增加由 `Session` 类驱动的写侧：校验之后的 `append(events)`、把存储尚未收到的事件写出的 `flush()`，以及幂等的 `close()`——释放写句柄而视图保持可读。可写数据由取得它的一方拥有，在拆除时以 `close()` 释放；它在任何 `Session` 被构造之前就已存在，并且可以被持久地写入种子。

`evaluateState(definition)` 是数据层的状态计算。给定任意 `SessionStateDefinition<K, S>`——一个 `key`、一个 `init(header, inheritedEventCount)`，以及一个纯函数 `apply(state, event)`（事件不改变状态时返回同一引用）——数据对象对自己的已提交事件做增量折叠：首次调用从 `init` 折叠整份日志，之后的调用只推进自上次以来新增的事件。状态按数据对象、按定义对象保存，所以同一个定义在同一会话上求值两次只付出增量的代价。求值不涉及任何登记；数据对象对递给它的任何定义求值。`apply` 是纯转移：事件改变状态时它只分配下一个状态对象，从不冻结该对象。`evaluateState` 返回数据内部持有的引用，不做冻结；调用方必须把返回的状态视为只读。需要不可变内核视图的代码通过 `Session.requestHeader()` 或 `Session.requestContext()` 读取。按 key 读取已登记状态的 `getState(key)` 有意不属于本次变更。

### 持久化 provider

`PersistedSessionDataService extends SessionDataService`；它实现 protected `createData(header, options)` 钩子与写入/读取 `open` 重载。

- 基类的 `create(id, meta, options)` 先用 `buildSessionHeader` 构建当前格式头部，`create(header, options)` 接受完整头部；provider 的 protected `createData(header, options)` 用 `checkSessionLog` 校验 id、header 与 seed，该校验已不再重放 surface。对分叉子会话，它先追加继承的种子标记并运行 `validateSessionLog`，因为存储会在创建时收到完整的子日志，绝不能存下无法重放的日志。随后它创建存储句柄；没有挂载后端时则完全留在内存中。
- `open(id, { mode: 'write' })` 先取得写句柄，从而排除对同一 id 的并发恢复。它读取已存日志，用 `interruptedTurnClosers` 为被中断的最后一轮合成 closers，校验修补后的日志，并在任何 Session 存在之前把 closers 写盘。
- `open(id, { mode: 'read' })` 读取完整日志后立即释放句柄，只在内存里关闭被中断的最后一轮，完成校验，并把校验失败映射为带 `SESSION_DATA_CORRUPT` 错误码的 `HarnessError`。它返回记录 `persistedEventCount` 的快照。

只读数据的 `append` 以 `SESSION_DATA_READONLY` 拒绝；服务实例随其插件过期后，`create`、`open` 与绑定数据的 `fork` 以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，数组数据的 `fork` 也以它拒绝。

### Agent 会话从数据开始

`AgentLoop.createAgent` 与 `AgentLoop.create` 调用 `ctx.sessionData.create(id, meta, options)`（由服务构建 header），并把结果交给 `ctx.sessions.prepare(data, { mode: 'create' })`；随后 loop 在自己的有序事务内负责 flush、enter、announce 与 agent teardown。`resume` 以写模式打开已存数据，用 `mode: 'restore'` 准备，刷新后初始化 Agent。Store 的 `create(data, { mode })` 为 loop 之外的调用方提供同步 enter/announce 便利；调用方仍负责数据 flush 与 close。

surface 重放从日志校验中移出：定义包里的 `checkSessionLog` 独立校验一份日志，不再接触 surface；Session Store 里的 `replaySurfaceEvents` 驱动校验器。因此对于有多处非法的日志，最先报告的错误可能与先前逐事件交错的校验不同。

### 由模块增强贡献的成员

数据包通过增强 `@deepseek-ai/dsh-session` 声明 `Session.readonlyView(): ReadonlySessionData` 与 `SessionStore.prepare(data, options): Session`。Session Store 中的类实现这两个接口，`Session.fromData(data, options)` 是作用于相同数据与 mode 的类级构造入口；`SessionConstructionOptions` 携带共享的 `{ mode: 'create' | 'restore' }`。[构造决策](2026-12-04-session-construction-over-data.zh.md)拥有所有权、失败、fork 与 mode 边界。

### 请求态即定义

已经拥有 `canonicalHeader` 与 `headerEquals` 的 `session-store/src/request-header.ts` 现在声明 `requestHeaderStateDefinition` 与 `requestContextStateDefinition`。它们留在包内：只有 Session 读取它们，因此包根入口不再导出。每个都是朴素的 `{ key, init, apply }` 对象：`init` 为 `null`，只有匹配的事件才产生新状态——规范化后的 header，或路由元数据的副本。这些转移是纯函数，只分配下一个状态，从不冻结它。拥有该状态的 Session 在首次通过 `Session.requestHeader()` 或 `Session.requestContext()` 把内核状态交给读者时，对其深冻结一次，之后持续返回同一个冻结对象。因此没有任何读者会收到的中间状态不承担冻结开销。`Session` 用 `this.data.evaluateState(requestHeaderStateDefinition) ?? undefined` 读取它们；初始的 `null` 映射为接口承诺的 `undefined`。静态工厂构造的 detached 会话与 store 拥有的会话读到相同的值，因为计算发生在它们各自持有的那份数据对象上。

## 本变更有意不做的事

向 `SessionDataService` 登记状态定义、在每个已提交事件上推进它们、按 key 读取（`getState`）、对所有已登记状态做快照，以及持久化已登记状态，都不属于本次变更。它们随投影下沉的后续变更一起到来：届时请求态被登记为携带持久化形式的投影定义，登记与推进移入数据服务。在那之前有两个过渡事实：`evaluateState` 是读取派生状态的唯一方式；`requestHeader` 与 `requestContext` 的 checkpoint 行暂不写出。这两行是 host-only，没有任何客户端视图读取它们，其值仍按需计算，而 checkpoint 行是可丢弃的派生数据，所以缺少这两行的已有缓存依然有效。`SessionProjectionRegistry` 保留既有的 `snapshot(session, keys?)`；其 cells 在内部以该 Session 数据的只读视图为键，并额外公开 `snapshotData(data, keys?)`，供只读数据视图读取。`hydrate` 与 `hydratePrepared` 接受 `Session | ReadonlySessionData`。provider 不登记内核状态，也不读取注册表：数据上的 `evaluateState` 与注册表读取互不依赖。投影缓存接受预处理的只读数据；`session-query` 的冷读经 `ctx.sessionData.open(id, { mode: 'read' })` 打开数据，并把只读数据暴露为 `SessionObservation.data`。除此之外，checkpoint、视图与 change feed 均不变。

## 考虑过的替代方案

**保留两段私有折叠。** 这是 master 的形状，完全保留请求态行为，但没有任何值描述一个状态，后续变更还得从头改写这些折叠。不采用，改为在数据对象上对定义求值。

**把请求态定义放进 `dsh-session-data`。** 这样数据包既是消费者又是登记者，还得为 `callConfigEquals` 依赖 `dsh-llm`。谁使用状态谁定义它；承诺 `requestHeader()` 与 `requestContext()` 的是 Session 接口，而 master 本来就把它们的纯函数放在 Session Store。不采用。

**在数据接口上暴露 `foldThrough` 之类的折叠原语。** 它们描述的是实现手法而不是能力，唯一将来的调用方是投影注册表。不采用；`evaluateState` 是唯一的、由定义驱动的入口。

**移植早先草案里由注册表支撑的读取。** `stateOf(definition)` 委托给投影注册表、带类型的 key 重载、注册表拥有的 `stateSnapshot` 确实给数据层带来了读法，但它们已被推翻，因为两层都在计算状态，而且 provider 不得不依赖投影层。照原样重建等于写下这一系列明知会被移除的代码。推迟到后续变更，以"状态登记进数据服务"的形态出现。

**为内核投影单开 `dsh-session-request` 包。** 它存在只是因为 store 当时不能依赖投影层。拆分之后可以依赖，所以定义住在 Session Store，不再新建包。

**让 provider 继续背着登记。** 由 provider 登记内核投影会使存储依赖投影层与 zod。不采用；登记随后续变更移到 Session Store。

## 影响

- Session 的数据是一个对象、一项服务。Agent 会话从 `ctx.sessionData` 创建、恢复、读取和分叉；内存实现可以替换持久化实现，而无需改动 Session Store 或循环。
- 大多数消费者继续原样导入 `dsh-session`；命名数据类型或驱动数据的包导入 `dsh-session-data`，产品组合挂载 `dsh-session-data-persisted`。
- `evaluateState` 是一个公开的、收定义的读法。后续变更之后预计仍保留，作为不属于任何登记域的数据计算状态的方式；若这种需求消失，也可以收回包内。
- 请求态现在是两个有名字、有稳定 key 的定义。后续变更只需登记它们并把主读法切到 key；转移函数本身已是最终形态。
- 四个私有折叠字段与两段手写循环由两个内核状态定义取代；类保留 `frozenHeader` 与 `frozenContext`，以便把每个新内核状态只冻结一次，随后把同一个对象交给读者。
- 持久化格式没有任何变化：header、事件、标记与 closers 的写出方式与之前完全相同。
- 本系列同时携带一个单独评审过的 PR 带来的空种子行为变化，记录在它自己的升级指南中。

## 相关

- [Session 定义与 Session Store 是两个包](2026-12-01-session-definitions-and-session-store.zh.md)拥有本次变更所基于的拆分。
- [会话 surface](2026-06-18-session-surface.zh.md)拥有 `SurfaceManager` 维护、`Session.fromData` 重放的有序视图。
- [弃用同步会话事件读取](2026-09-09-deprecate-synchronous-session-event-reads.zh.md)拥有 `ReadonlySessionData` 承载的过渡读法。
- `docs/upgrade-guide/v0.2.3-alpha.3/` 下的 `dsh-session-data-package` 升级指南列出了新包与新说明符。
- [Session 构造消费 Session 数据](2026-12-04-session-construction-over-data.zh.md)拥有构造、所有权与 fork 边界。
