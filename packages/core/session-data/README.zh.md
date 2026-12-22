---
description: "面向包作者的会话数据层：单个 Session 的头部、继承切点与事件日志的只读视图和可写视图，在该日志上增量折叠的已注册状态 State Map，在包含端点的事件处 fork，以及创建、打开这些数据的抽象 ctx.sessionData 服务。"
kind: "package-library"
---

# @deepseek-ai/dsh-session-data

[English](README.md) | 中文

## 概述

`dsh-session-data` 定义构建一个 Session 所需的材料：`ReadonlySessionData` 与 `SessionData` 承载单个 Session 的头部、继承切点与事件日志，以及存储已追加事件的写句柄。任何数据都能读取注册在其服务上、在自己的日志上增量折叠的状态，并在包含端点的事件处 fork 子数据。`SessionDataService` 是抽象的 `ctx.sessionData` 服务，由 provider 创建和打开数据。本包是库，没有插件行；它还通过模块增强为 `Session` 接口贡献 `readonlyView`、为 `SessionStore` 接口贡献 `prepare`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

实现 Session 存储或直接读取 Session 数据的代码使用本包。[Session Store](../session-store/README.zh.md) 在它之上构建 `Session` 与 `SessionStore`，AgentLoop 经 `ctx.sessionData` 创建与恢复 Session，Session Query 经只读数据观察冷会话，Session Controller 经 `SessionData.fork` 执行 fork。应用挂载 [`dsh-session-data-persisted`](../../session/session-data-persisted/README.zh.md) 这类 provider 插件；本包自身不登记任何东西。

### 入口

```ts
import { ArraySessionData, SessionDataService, SESSION_DATA_READONLY } from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData, SessionData, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'
```

`ctx.sessionData.create(id, meta?, options?)` 从 id 与 metadata 构建并校验新 Session 的头部与 seed；`create(header, options?)` 接受完整头部，返回尚未构建任何 Session 的可写 `SessionData`。`ctx.sessionData.open(id, { mode: 'write' })` 对以写入方式恢复的已存储 Session 返回可写数据；`open(id, { mode: 'read' })` 返回 `ReadonlySessionData` 快照，其 `persistedEventCount` 只统计已存储事件。

给 `create` 或 `fork` 传入 `signal`，即可在等待可写数据时取消。服务将信号转交给存储层。若取消先发生，调用会立即失败，无需等待存储操作结束。服务会关闭之后才返回的写句柄，关闭失败时记录警告。句柄关闭之前，同一 ID 可能仍被占用。取消会保留已提交的数据。

成功获取数据后，请自行关闭数据，或将它交给 [`ctx.agents.createFromData(data, { signal })`](../agent/README.zh.md#use-this-package)。调用这个方法时，数据所有权立即转移，即使 Agent 启动失败也一样。

### 只读数据与可写数据

`ReadonlySessionData` 暴露 `header`、`inheritedEventCount`、`seq`、`isEmpty`、可选的 `persistedEventCount`、`readEvents(from?, to?)`、`eventAt(seq)`、`snapshotEvents(from?, to?)`、`getState(key)`、`getStates(keys?)` 与 `fork(childId, options)`。`eventAt` 与 `snapshotEvents` 是同步过渡读法，新代码使用 `readEvents`。`SessionData` 增加 `append(events)`、`flush()`、`close()` 与 `readonlyView()`，并持有写句柄直到 `close()`；只读实例以 `HarnessError` 错误码 `SESSION_DATA_READONLY` 拒绝 `append`。可写实例从 `readonlyView()` 返回一个缓存的转发只读视图，只读实例返回自身，数据关闭后视图仍可读取；经模块增强的 `Session.readonlyView()` 返回同一个视图。

<a id="register-and-read-state"></a>

### 注册并读取状态

`SessionStateDefinition` 由一个 key、空日志的状态与一个纯转移函数组成。`ctx.sessionData.register(registration)` 把它安装到调用方上下文的 fiber 上，返回该注册的 effect disposer，它同时可 await 得到 `SessionStateHandle`（`stateOf(subject)`、`readerFor(subject)`、`dispose()`）；`SessionStateRegistration` 可以附带 `stateVersion` 与 `stateSchema`，即投影缓存存储、读打开时恢复的持久形态；两者必须同时给出，且 `stateVersion` 须为非负整数，否则 `register` 同步抛错。服务持有 State Map：每个已注册 key 在每个数据视图上一个 cell，由前置的 `session/event` 监听与读取推进。`data.getState(key)` 返回日志末尾处的 `{ value, meta, error? }`；`getStates(keys?)` 把多个 key 作为一份带 `asOfSeq` 的 `SessionStateSnapshot` 读出。`meta` 携带 `seq`、`stateVersion`、`registered` 与 `error`：转移函数抛错时，该 key 在这份数据上停在已接受的前缀，把抛出的值报告为 `error`，不再折叠，其它 key 照常推进。共享同一 key 的注册方共享第一个定义；最后一次释放后，该代的 cell 仍以 `registered: false` 可读，直到该 key 再次从 `init` 注册。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

declare const ctx: Context
declare const session: Session

const countTurns: SessionStateDefinition<'turnCount', number> = {
  key: 'turnCount',
  init: () => 0,
  apply: (count, event) => event.type === 'turn/start' ? count + 1 : count,
}

const handle = await ctx.sessionData.register(countTurns)
const turns: number = handle.stateOf(session.readonlyView())
const entry = session.readonlyView().getState('turnCount')
```

对不改变状态的事件，`apply` 应返回 `state` 本身。返回的状态按引用共享，且未被冻结；不要修改它。Session Store 把内核定义（`requestHeaderStateDefinition`、`requestContextStateDefinition`、`toolHistoryStateDefinition`）注册到 `sessionData` 上，它的 `Session.requestHeader()`、`Session.requestContext()` 与 `Session.toolHistory()` 按 key 读取它们。provider 的 `getStatesFromCache(header, keys?, options?)` 为某个 header 解码存储行，不运行转移函数、不打开日志（`options.acceptLowerFormatVersion: true` 也接受更低 Session 格式版本写下的记录）；基类服务不提供任何值。

### fork 子数据

`fork(childId, { at, meta?, signal? })` 通过数据所在上下文的 `sessionData` 服务创建可写子数据。子日志继承事件 `[0..at]`，标记继承切点，并用 fork 结果关闭在 `at` 处仍未关闭的一轮；后端在创建时提交完整的子日志。子 header 默认继承源 `cwd`，由 `meta.cwd` 覆盖；其他 header 字段只来自 `meta`。共享的父前缀止于 `at + 1`，即子数据的 `inheritedEventCount`；位于或超过 `persistedEventCount` 的切点未被存储，以 `SessionForkError`（错误码 `INVALID_BOUNDARY`）拒绝。

### 错误

| 错误码 | 触发条件 |
|---|---|
| `SESSION_DATA_CORRUPT` | 读取打开时发现已存储日志未通过 Session 校验；`cause` 携带校验错误 |
| `SESSION_DATA_READONLY` | 对只读数据调用 `append` |
| `SESSION_DATA_SERVICE_UNAVAILABLE` | 在已随插件过期的 `sessionData` 服务实例上调用 `create` 或 `open`，或核心数组数据拒绝它未实现的 `fork` |

已存储 Session 不存在或没有挂载持久化后端时，provider 原样传出 `dsh-session-persistence` 的 `SessionPersistenceNotFoundError`。在数据中不存在的事件处 fork 会从 `dsh-session` 抛出错误码为 `INVALID_BOUNDARY` 的 `SessionForkError`。

### 模块增强

加载包根入口会增强 `dsh-session` 声明的定义：`Session.readonlyView(): ReadonlySessionData` 与 `SessionStore.prepare(data, options): Session`。`prepare` 只做同步构造，不接管数据、不刷新、不进入也不公告；调用方负责刷新数据并运行生命周期。它接收共享的 `SessionConstructionOptions` `{ mode: 'create' | 'restore' }`。`Session.fromData(data, options)` 是作用于相同数据与 mode 的类静态构造入口。调用这些成员的程序必须导入本包并声明该依赖；只从 `dsh-session` 导入类型不会暴露它们。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

| 文件 | 职责 |
|---|---|
| [`src/data.ts`](src/data.ts) | 数据接口、State Map 类型、带 `register`/`getState`/`getStates` 的 `SessionDataService`、`Context.sessionData`、错误码，以及 `buildForkCreation` |
| [`src/state.ts`](src/state.ts) | `SessionStateRegistry`：注册表、按视图划分的 cell、事件推进、按 key 读取，以及检查点行的解码与恢复 |
| [`src/data-array.ts`](src/data-array.ts) | `ReadonlyArraySessionData`、`ArraySessionData`、转发的只读视图，以及 `appendInheritedSeedMarker` |
| [`src/augment.ts`](src/augment.ts) | 为 `SessionStore` 增加 `prepare` 的模块增强 |
| [`src/augment-session.ts`](src/augment-session.ts) | 为 `Session` 增加 `readonlyView` 的模块增强 |

`ReadonlyArraySessionData` 承载全部数组行为；仅凭 `writable` 标志就把它与 `SessionData` 的数组实现 `ArraySessionData` 区分开。其构造函数接收数据在整个生命周期内绑定的 `sessionData` 服务，即创建它的那个服务；扩展该类的 provider 通过受保护的 `service` getter 取得它，之后挂载的服务永远不会接管这份数据。`SessionDataService` 实例随其插件卸载或 restart 而过期：`SessionDataService.create` 与 provider 的 `open` 先调用受保护的 `assertLive(id)`，实例过期后它在触及存储之前就以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，因此过期实例不会写入任何存储，写入存储之后也不再有可能失败的步骤。服务支撑的数据的 `fork` 经绑定服务的 `create` 进入，因此子数据绑定同一个服务；服务过期后则被拒绝。`getState` 与 `getStates` 转发给绑定的服务，其 `SessionStateRegistry` 以数据的只读视图为键保存每个 cell，并在读取时把它推进到日志末尾。`Session` 的数据在类本身已持有的 surface 日志之外保留自己的事件数组；每次追加同时提交到两者。`buildForkCreation` 计算带种子的子会话头部、`buildForkSeed` 日志与父来源边界，provider 的 `fork` 把它们交给 `create`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`dsh-session`](../session/README.zh.md) — 数据所承载的事件、头部与接口定义。
- [`dsh-session-store`](../session-store/README.zh.md) — 构建在这些数据之上的 `Session` 与 `ctx.sessions`，以及它注册的三个内核状态定义。
- [`dsh-session-data-persisted`](../../session/session-data-persisted/README.zh.md) — 通过已挂载的持久化后端存储事件的 provider。
- [Sessions 子系统](../../../docs/subsystems/session.zh.md#session-data) — Session 参考页中的数据一节。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **一个 cell 属于一个数据视图。** 基于同一日志的新数据对象会从 `init` 重新开始；Session、其数据与数据的只读视图对每个 key 共享同一个 cell。
- **返回的状态未冻结。** `getState` 与 handle 读取按引用返回状态，冻结留给将状态暴露出去的读取方；`Session.requestHeader()` 与 `Session.requestContext()` 会深度冻结每个新状态。深度冻结每个中间状态的开销超过大多数定义所需。
- **数组数据不能 fork，也不能打开存储。** 对数组数据调用 `fork` 以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，因为该类不经服务创建子数据；打开已存储数据是 provider 的职责。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
