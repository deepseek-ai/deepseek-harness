---
description: "面向包作者的会话数据层：单个 Session 的头部、继承切点与事件日志的只读视图和可写视图，在该日志上的增量状态求值，在包含端点的事件处 fork，以及创建、打开这些数据的抽象 ctx.sessionData 服务。"
kind: "package-library"
---

# @deepseek-ai/dsh-session-data

[English](README.md) | 中文

## 概述

`dsh-session-data` 定义构建一个 Session 所需的材料：`ReadonlySessionData` 与 `SessionData` 承载单个 Session 的头部、继承切点与事件日志，以及存储已追加事件的写句柄。任何数据都能在自己的日志上增量求值一个状态定义，并在包含端点的事件处 fork 子数据。`SessionDataService` 是抽象的 `ctx.sessionData` 服务，由 provider 创建和打开数据。本包是库，没有插件行；它还通过模块增强为 `Session` 与 `SessionStore` 接口贡献 `readonlyView`、`prepare` 与 `create`。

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

### 只读数据与可写数据

`ReadonlySessionData` 暴露 `header`、`inheritedEventCount`、`seq`、`isEmpty`、可选的 `persistedEventCount`、`readEvents(from?, to?)`、`eventAt(seq)`、`snapshotEvents(from?, to?)`、`evaluateState(definition)` 与 `fork(childId, options)`。`eventAt` 与 `snapshotEvents` 是同步过渡读法，新代码使用 `readEvents`。`SessionData` 增加 `append(events)`、`flush()`、`close()` 与 `readonlyView()`，并持有写句柄直到 `close()`；只读实例以 `HarnessError` 错误码 `SESSION_DATA_READONLY` 拒绝 `append`。可写实例从 `readonlyView()` 返回一个缓存的转发只读视图，只读实例返回自身，数据关闭后视图仍可读取；经模块增强的 `Session.readonlyView()` 返回同一个视图。

<a id="evaluate-state-by-definition"></a>

### 按定义求值状态

`SessionStateDefinition` 由一个 key、空日志的状态与一个纯转移函数组成。`evaluateState(definition)` 返回当前日志末尾的状态：首次对某个定义对象调用时从 `definition.init(header, inheritedEventCount)` 起步并按顺序应用每个已提交事件；之后用同一对象调用时只应用新追加的事件。每个数据对象按定义对象各保存自己的折叠结果，视图共享其来源数据的折叠结果。

```ts
import type { ReadonlySessionData, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'

declare const session: { readonlyView(): ReadonlySessionData }

const countTurns: SessionStateDefinition<'turnCount', number> = {
  key: 'turnCount',
  init: () => 0,
  apply: (count, event) => event.type === 'turn/start' ? count + 1 : count,
}

const turns: number = session.readonlyView().evaluateState(countTurns)
```

定义归定义者所有，每次读取都传入同一个对象。对不改变状态的事件，`apply` 应返回 `state` 本身。返回的状态按引用共享，且未被冻结；不要修改它。此过程不涉及登记：Session Store 拥有最初的两个定义 `requestHeaderStateDefinition` 与 `requestContextStateDefinition`，它的 `Session.requestHeader()` 与 `Session.requestContext()` 在 Session 的数据上对它们求值。

### fork 子数据

`fork(childId, { at, meta? })` 通过数据所在上下文的 `sessionData` 服务创建可写子数据。子日志继承事件 `[0..at]`，标记继承切点，并用 fork 结果关闭在 `at` 处仍未关闭的一轮；后端在创建时收到完整的子日志。子 header 默认继承源 `cwd`，由 `meta.cwd` 覆盖；其他 header 字段只来自 `meta`。对只读数据，当 `persistedEventCount` 小于 `at + 1` 时，共享的父前缀止于 `persistedEventCount`。把子数据交给 `ctx.agents.createFromData(child, { mode: 'create', ... })`。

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
| [`src/data.ts`](src/data.ts) | 数据接口、`SessionStateDefinition`、`SessionDataService`、`Context.sessionData`、错误码，以及 `buildForkCreation` |
| [`src/data-array.ts`](src/data-array.ts) | `ReadonlyArraySessionData`、`ArraySessionData`、转发的只读视图、增量状态求值，以及 `appendInheritedSeedMarker` |
| [`src/augment.ts`](src/augment.ts) | 对 `Session` 与 `SessionStore` 的模块增强 |

`ReadonlyArraySessionData` 承载全部数组行为；仅凭 `writable` 标志就把它与 `SessionData` 的数组实现 `ArraySessionData` 区分开。其构造函数接收数据在整个生命周期内绑定的 `sessionData` 服务，即创建它的那个服务；扩展该类的 provider 通过受保护的 `service` getter 取得它，之后挂载的服务永远不会接管这份数据。`SessionDataService` 实例随其插件卸载或 restart 而过期：`SessionDataService.create` 与 provider 的 `open` 先调用受保护的 `assertLive(id)`，实例过期后它在触及存储之前就以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，因此过期实例不会写入任何存储，写入存储之后也不再有可能失败的步骤。服务支撑的数据的 `fork` 经绑定服务的 `create` 进入，因此子数据绑定同一个服务；服务过期后则被拒绝。`evaluateState` 从一个以定义对象为键的 `WeakMap` 读取上一次的状态及其已反映的事件数，再按顺序对该定义应用之后的每个事件。`Session` 的数据在类本身已持有的 surface 日志之外保留自己的事件数组；每次追加同时提交到两者。`buildForkCreation` 计算带种子的子会话头部、`buildForkSeed` 日志与父来源边界，provider 的 `fork` 把它们交给 `create`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`dsh-session`](../session/README.zh.md) — 数据所承载的事件、头部与接口定义。
- [`dsh-session-store`](../session-store/README.zh.md) — 构建在这些数据之上的 `Session` 与 `ctx.sessions`，以及两个内核状态定义。
- [`dsh-session-data-persisted`](../../session/session-data-persisted/README.zh.md) — 通过已挂载的持久化后端存储事件的 provider。
- [Sessions 子系统](../../../docs/subsystems/session.zh.md#session-data) — Session 参考页中的数据一节。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **求值是当前的主读法。** 定义由持有数据的数据对象求值；没有登记，没有按 key 读取，也没有多状态快照。按 key 读取已登记定义将随投影注册表接入提供。
- **一份折叠属于一个数据对象。** 基于同一日志的新数据对象会从 `init` 重新开始；只有同一数据的只读视图共享其折叠结果。
- **返回的状态未冻结。** `evaluateState` 按引用返回状态，冻结留给将状态暴露出去的读取方；`Session.requestHeader()` 与 `Session.requestContext()` 会深度冻结每个新状态。深度冻结每个中间状态的开销超过大多数定义所需。
- **数组数据不能 fork，也不能打开存储。** 对数组数据调用 `fork` 以 `SESSION_DATA_SERVICE_UNAVAILABLE` 拒绝，因为该类不经服务创建子数据；打开已存储数据是 provider 的职责。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
