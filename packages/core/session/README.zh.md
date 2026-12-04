---
description: "面向读取、命名或校验 Session 数据的包的 Session 定义：事件与头部类型、Session 与 SessionStore 接口、类型守卫、校验函数、fork 种子与中断轮次修复函数，以及两个包入口。"
kind: "package-library"
---

# @deepseek-ai/dsh-session

[English](README.md) | 中文

## 概述

`dsh-session` 为所有包提供同一份 Session 数据定义：事件、头部与序列号类型，`ctx.sessions` 背后的 `Session` 与 `SessionStore` 接口，以及针对单个事件或针对单个头部及其 seed 的校验函数。读取或命名 Session 数据的代码导入本包，用来收窄事件类型、检查已存储的记录、构建 fork 种子或关闭被中断的轮次。Host 代码导入包根入口，Client 代码导入 `/types`。本包是库，没有组合行：[`dsh-session-store`](../session-store/README.zh.md) 提供 `ctx.sessions` 并持有实时会话。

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

凡是读取、命名或校验 Session 数据的代码都导入本包。本包是库：组合中没有它的行，导入它也不会提供任何服务。`ctx.sessions` 由插件 [`@deepseek-ai/dsh-session-store`](../session-store/README.zh.md) 提供，会话的创建、追加、读取、fork 与刷新见该包的 README。

### 何时使用

代码只需要类型、类型守卫、校验函数或下文的纯函数时，只依赖本包即可。Client 代码以及使用 `ctx.sessions` 的 Host 插件都属于这种情况：包根入口声明该服务的类型，提供方由组合加载。代码需要构造 `Session` 或 `SessionPreparation`、调用 `validateSessionLog` 或 `foldSurface`、规范化、比较或重建请求头，或者写入或读取插件记录时，再把 [`@deepseek-ai/dsh-session-store`](../session-store/README.zh.md) 加为依赖。

<a id="entry-points"></a>

### 入口

本包有两个入口。Host 代码导入包根入口。Client 代码导入 `/types`，只需要 `/types` 所导出内容的 Host 文件也导入它。下表列出运行时导出和主要类型，完整导出见 [`src/index.ts`](src/index.ts) 与 [`src/types.ts`](src/types.ts)。

| 入口 | 导出 | 导入方 |
|---|---|---|
| `@deepseek-ai/dsh-session` | `/types` 导出的全部内容；`interface Session` 与 `interface SessionStore`；`Context.sessions`、四个 `session/*` 事件与 Typert `session` lookup 的声明；`adoptSessionEvent`、`snapshotSessionEvent`、`checkSessionLog`、`buildSessionHeader` 与 `needsInheritedSeedMarker`；`buildForkSeed` 与 `SessionForkError`；`interruptedTurnClosers`、`ToolCallRecovery`、`TOOL_NOT_STARTED` 与 `TOOL_OUTCOME_UNKNOWN`；`encodeSeqRanges` 与 `decodeSeqRanges`；`KNOWN_SESSION_EVENT_TYPES` 与 `MESSAGE_PROJECTION_EVENT_TYPES` | Host 代码 |
| `@deepseek-ai/dsh-session/types` | 事件、头部与 surface 类型；`SESSION_FORMAT_VERSION`；构造函数 `SessionId`、`SessionSeq` 与 `SessionLogOffset`；四个类型守卫；`deriveEventMessage`；`validateSessionEventData`、`validateSurfaceMetadata` 与 `assertSourceEventReferences` | Client 代码；只需要这些导出的 Host 文件 |

包根入口以 Host 类型声明 `Context.sessions`，Client 则在 [session-controller](../../api/session-controller/src/client/index.ts) 中以自己的类型声明同一个属性。TypeScript 不允许同一个程序中对同一属性有两个类型不同的声明，因此 Client 代码从不导入包根入口。此外 `/types` 不加载任何 `node:` 模块，而包根入口为校验头部导入了 `node:path`。

使用该服务的 Host 插件只导入本包，并通过 `inject` 等待提供方：

```ts
import type { Context } from '@deepseek-ai/cordis'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session'

export const name = 'transcript-log'
export const inject = ['sessions']

export function apply(ctx: Context): void {
  ctx.on('session/event', (session, event) => {
    if (isAppendSurfaceEvent(event)) ctx.logger.info(`session ${session.id}: ${event.type} at seq ${event.seq}`)
  })
}
```

Client 代码通过 `/types` 使用同一个守卫：

```ts client
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'

export function transcriptEvents(events: readonly SessionEvent[]): SessionEvent[] {
  return events.filter(isAppendSurfaceEvent)
}
```

<a id="event-types-and-the-log-format"></a>

### 事件类型与日志格式

`SessionEventMap` 把每种事件类型映射到其载荷，`SessionEvent` 是一条已提交的日志条目：`type`、`seq`、`time`、`data`，产生消息的事件还带有 `surfaceOp`，并可带有 `sourceEventSeqs`。该映射可通过声明合并扩展：包在 `declare module '@deepseek-ai/dsh-session/types'` 中合并声明自己的事件。读取方必须认识每一种事件类型，除非条目带有 `ignorable: true`。生成的[持久化目录](../../../docs/persistence-catalog.zh.md)列出每个事件及其载荷，声明发生变化时遵循[类型确认流程](../../../docs/cookbook/reviewing-persistence-type-changes.zh.md)。

surface 事件（`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result`）在类型化事件与追加输入中都必须带有 `surfaceOp`。替换操作仅接受 `{ op: 'replace', startSeq, endSeq }`，端点为包含边界的 `SessionSeq`，按当前 surface 顺序解释。assistant 消息会嵌入精确、紧凑的提供方流，并禁止 `sourceEventSeqs`。已知仅日志事件禁止这两个元数据字段，且从不产生消息。

`developer/message` 存储工具添加名称，以及指向更早 `request/header` 的 `headerSeq` 引用。仅在存在添加块时必须携带该引用，每个名称必须在所引用的请求头中恰好对应一个完整模式。移除块仅记录工具名称，不携带请求头引用。重启、fork 和 surface 替换保留历史请求头；较早添加的定义不由当前注册表或最新请求头决定。`sourceEventSeqs` 继续描述派生来源及被替换节点。

`system/message` 存储模型可见系统文本，包括带来源归属的准入，以及压缩后下一次模型尝试时重建的指令。可选来源元数据将规范段文本与来源关联通知区分开来；适配器将记录的内容块格式化为提供方请求。[system-prompt 包](../system-prompt/README.zh.md) 负责每个 Session 的比较与提示词组装。空内容系统节点不投影为消息。surface 折叠保护第 0 号节点的 `system/message` 不被替换，除非系统事件恰好替换该节点；后续系统节点可被压缩遮蔽。

### 标识会话与日志位置

`SessionId` 是包根入口与 `/types` 导出的类型。使用 `dsh-brand` 的 `brandString<SessionId>(value)` 为已准入的字符串添加品牌；品牌转换不校验或生成 id。

会话日志位置使用两种数字类型。`SessionSeq` 标识已有事件或包含端点的事件水位；`SessionLogOffset` 标识间隙、前缀长度或读取边界，并且可以等于事件数量。`SessionSeqCursor` 添加 `-1` 这个“尚无事件”值，`OptionalSessionSeq` 则在缺失本身属于数据时使用 `null`。构造函数会校验非负安全整数，brand 在运行时会被擦除，因此持久 JSON 与 wire 值仍是普通数字。

### 用类型守卫收窄事件

四个守卫报告事件与模型可见 surface 的关系。

| 守卫 | 何时为真 |
|---|---|
| `isSurfaceEligibleType(type)` | `type` 是五种产生消息的事件类型之一 |
| `isSurfaceEvent(event)` | 事件属于上述类型并带有 `surfaceOp` |
| `isAppendSurfaceEvent(event)` | 事件是 surface 事件，且 `surfaceOp` 为 `'append'` |
| `isReplacementSurfaceEvent(event)` | 事件是 surface 事件，且 `surfaceOp` 为 `replace` 操作 |

面向用户的 transcript（文本记录）读取 `isAppendSurfaceEvent` 接受的事件，而不读取 surface：替换操作会把被遮蔽的节点从 surface 中移除，而这些节点是用户已经看到的对话。

<a id="validate-events-headers-and-seeds"></a>

### 校验事件、头部与 seed

每个校验函数按格式检查传入的值，遇到第一处违规即抛出错误。它们都不读取实时会话。

| 函数 | 检查内容 |
|---|---|
| `validateSessionEventData(event, subject)` | 单个事件的请求头字段、developer 角色与工具变更块，以及工具失败元数据 |
| `validateSurfaceMetadata(event)` | 单个事件的 `surfaceOp` 与 `sourceEventSeqs`，不涉及事件所在的日志 |
| `assertSourceEventReferences(event, shadowedSeqs)` | `sourceEventSeqs` 只引用更早的事件，并包含 `shadowedSeqs` 中的每个节点 |
| `adoptSessionEvent(event)` | `validateSessionEventData` 与 `validateSurfaceMetadata` 检查的内容，以及消息事件的消息；它就地深度冻结该消息，并返回同一个对象 |
| `snapshotSessionEvent(event)` | 在事件的 `structuredClone` 副本上执行与 `adoptSessionEvent` 相同的检查 |
| `checkSessionLog(id, header, seed, inheritedEventCount, mode)` | 单个头部、其 seed 事件与继承切点；返回数组 Session 数据接管所有权的 `CheckSessionLogResult` |

追加、seed/restore 与事件 adoption/snapshot 会拒绝任何 `header.system` 及恰好为空的可选请求头字段（`tools: []`、`adapterDefaults: {}`），而不规范化输入。工具结果的 `data.error` 仅在一等消息的 `isError === true` 时允许存在；失败标识仍是可选的。Adoption 校验事件局部元数据，但不校验所引用的历史或替换端点是否属于 surface。

`checkSessionLog` 只校验事件信封、序号与继承切点。surface 重放是独立步骤：Session 构造时把已接受的事件经 surface 校验器重放，Session 存储的 [`validateSessionLog`](../session-store/README.zh.md#validate-a-log) 则不构造 Session 就对完整日志运行这两项检查。

`buildSessionHeader(id, meta?)` 根据调用方提供的 `SessionHeaderMeta` 字段，为通过 `ctx.sessionData.create(header, options?)` 创建数据或直接写入持久化的调用方构建当前格式头部；`createdAt` 缺省为当前时间，`isSeeded` 缺省为 false。结果既不校验也不冻结；数据 provider 接收头部时负责校验。`needsInheritedSeedMarker(header, events, inheritedEventCount)` 报告带 seed 的日志在切点处是否缺少 `session/end-seed { inherited: true }`，这正是 Session 构造为借入 seed 追加该标记的条件；更早的祖先标记不算。

<a id="derived-history"></a>

### 派生历史

`deriveEventMessage(event, projectedMessages?)` 返回单个事件派生出的消息；事件不产生消息时返回 `null`。surface 事件类型（`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result`）提供记录的消息身份和内容，空内容的 system 和 developer 节点不派生消息。嵌入式 Assistant stream 与 `assistant/attempt` 事件只保留回放和诊断数据。普通提示与注入上下文在派生时不会按类型或来源自动添加包装。生产方负责记录内容中的所有框定格式。Session 存储为实时会话[缓存派生历史](../session-store/README.zh.md#derived-history)并应用消息投影。

<a id="build-a-fork-seed"></a>

### 构建 fork 种子

`buildForkSeed(events, boundary)` 在复制事件之后放置继承标记，仅为开放步骤补缺失的错误工具结果，并以 `forked` 原因关闭步骤和轮次。已关闭的步骤与轮次保持原样，包括历史缺失结果。该函数不检查 `boundary`：调用方传入的是一条从零开始连续的日志中某个已有事件的序列号。返回的数组先是源事件对象本身，然后是新的标记与结束事件。`SessionData.fork(childId, { at, meta? })` 通过 `buildForkCreation` 与已挂载的 `sessionData` provider 构建子数据。

<a id="close-an-interrupted-turn"></a>

### 关闭被中断的轮次

`interruptedTurnClosers(events)` 返回用来关闭已存储日志中开放尾部轮次的事件：先为开放步骤中每个没有结果的工具请求生成一条错误 `tool/result`，步骤处于开放状态时再生成 `step/end`，最后生成原因为 `interrupted` 的 `turn/end`。这些事件的序列号接续日志，时间取最后一条已存储事件的时间。日志中没有开放轮次时返回空数组。该函数不修改任何内容，返回的事件由调用方追加。

日志中没有该请求的 `tool/call` 时，错误代码为 `TOOL_NOT_STARTED`；有 `tool/call` 但没有结果时，错误代码为 `TOOL_OUTCOME_UNKNOWN`。两种结果的文本见[模型体验](#model-experience)。

`ToolCallRecovery` 为实时步骤提供同样的跟踪：驱动方把每个已提交事件交给 `observe()`，并在关闭步骤前从 `results()` 读取待补的结果。

### 编码序列号区间

`encodeSeqRanges(values)` 与 `decodeSeqRanges(value, maxEntries?)` 在 `sourceEventSeqs` 列表的内存形式与更短的 JSON 形式之间转换。编码把每段三个及以上连续的序列号替换为包含两端的 `[start, end]` 对，因此 `[1, 2, 3, 5, 6, 9]` 变为 `[[1, 3], 5, 6, 9]`；不是严格递增的列表原样复制返回，不生成区间对。解码展开区间对，并在以下情况抛出 `TypeError`：值不是数组；条目既不是非负安全整数，也不是满足 `start <= end` 的 `[start, end]` 对；展开后的列表超过 `maxEntries`；含区间对的列表不是严格递增。

### 已知事件类型

`KNOWN_SESSION_EVENT_TYPES` 是本仓库中声明的全部 `SessionEventMap` 成员的集合。日志中出现该集合之外的事件类型时，读取方拒绝该日志，除非该事件带有 `ignorable: true`。`MESSAGE_PROJECTION_EVENT_TYPES` 是其中的一个子集：这些事件会修改已有消息内容，因而需要已注册的消息投影。两个集合都生成在 [`src/known-event-types.ts`](src/known-event-types.ts) 中：`pnpm run gen-persistence-catalog` 写入该文件，`pnpm run verify-persistence-catalog` 拒绝陈旧的文件。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释该包如何实现上述行为；可观察约定已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本包包含 Session 日志的所有写入方与读取方共用的定义，不包含任何拥有日志的对象。每个函数都以参数形式接收它要处理的事件或头部；`ToolCallRecovery` 是唯一带可变状态的类，它保存的是待处理的工具请求，而不是事件。本包在运行时和类型位置上都不导入 Session 存储，因此使用这些定义的消费方不会加载存储的实现。

每个完成结算的模型尝试都会提交一个事件：`assistant/message` 携带组装后的模型可见 message 及其紧凑带时间 stream，`assistant/attempt` 则保留失败、重试、取消或 stream error attempt，且不添加模型历史。如果进程在 settlement 前硬中断，则不会留下持久 attempt stream。

### 接口与类

`interface Session` 与 `interface SessionStore` 是所有 Session 类型参数、所有 `session/*` 事件载荷以及 `ctx.sessions` 的类型。Session 存储以相同的名字声明实现它们的类，成员文档写在接口上（[`src/session.ts`](src/session.ts)、[`src/store.ts`](src/store.ts)）。`Session.fromData(data, options)` 是保留的静态类构造入口；`SessionStore.prepareFromData(data, options)` 由数据包的模块增强贡献给接口。同时用到接口与类的文件见[接口名与类名](../session-store/README.zh.md#interface-and-class-names)，该服务以接口作为类型的原因见 [Agent Note](../../../.agents/notes/implemented/architecture/2026-12-01-session-definitions-and-session-store.zh.md)。

### 请求头

`request/header` 存储非历史请求封装的完整规范快照，原因为 `initial`、`resume`、`change` 或 `series`。显式消息序列起点、表层替换或插件拥有的消息变更会在请求封装不变时写入 `series` 快照；同时发生变化时使用 `startsSeries: true`。同一序列内的步骤、重试与普通后续轮次继承最新快照。`adapterDefaults` 区分由适配器解析的值与显式设置。这种自包含记录以每个消息序列增加存储为代价，支持局部窗口渲染与精确重建；细节由[可重建请求 Agent Note](../../../.agents/notes/implemented/architecture/2026-07-05-reconstructable-requests.zh.md)负责。Session 存储根据这些事件[重建请求头](../session-store/README.zh.md#the-request-header)。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 包根入口：重导出，`Context.sessions`、`session/*` 事件与 Typert lookup 的声明，`adoptSessionEvent`、`snapshotSessionEvent` |
| [`src/types.ts`](src/types.ts) | `SessionEventMap`、`SessionEvent`、`UserMessage`、`SessionHeader`、`TurnEndReasonMap`；`/types` 入口 |
| [`src/session.ts`](src/session.ts)、[`src/store.ts`](src/store.ts) | `interface Session` 与 `interface SessionStore` |
| [`src/surface.ts`](src/surface.ts) | 类型守卫、`deriveEventMessage`、事件数据与 surface 元数据校验函数、surface 类型 |
| [`src/validation.ts`](src/validation.ts) | Session 构造与 `validateSessionLog` 共用的头部、事件信封、序号与继承切点校验；头部构建 |
| [`src/fork.ts`](src/fork.ts)、[`src/fork-error.ts`](src/fork-error.ts) | `buildForkSeed`；`SessionForkError` 及其错误代码 |
| [`src/repair.ts`](src/repair.ts) | 失败步骤、中断日志与 fork 种子共享的工具结果恢复 |
| [`src/seq-ranges.ts`](src/seq-ranges.ts) | `sourceEventSeqs` 列表的区间形式 |
| [`src/known-event-types.ts`](src/known-event-types.ts) | 生成的已知事件类型集合与消息投影事件类型集合 |

### 共享恢复逻辑

`ToolCallRecovery` 从已提交事件中跟踪尚无结果的请求，不保留事件历史。AgentLoop 观察实时步骤；崩溃恢复与 fork 种子构造通过 `openTurnClosers` 回放各自的前缀。实时失败与崩溃恢复默认使用中断结果文案；fork 构造传入 fork 原因，以选择其专用的重试指引。调用方在关闭步骤之前追加恢复结果（[参考](../agent-loop/README.zh.md)）。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定对大多数消费方已经足够；需要周边领域时再阅读以下页面。

- [Session 存储](../session-store/README.zh.md)——提供 `ctx.sessions` 的插件：会话的创建、追加、读取、fork 与刷新。
- [会话子系统](../../../docs/subsystems/session.zh.md)——完整事件词汇、surface 类型与生成的服务 API。
- [生成持久化目录](../../../docs/persistence-catalog.zh.md)——每个会话事件及其载荷与声明位置。
- [core 分组地图](../README.zh.md)——core 各包如何组合。
- [Session 定义与 Session 存储分属两个包](../../../.agents/notes/implemented/architecture/2026-12-01-session-definitions-and-session-store.zh.md)——各导出所在的包及其原因。

-----

<a id="model-experience"></a>
## 模型体验

### 工具结果恢复与 fork 结果

#### 模型看到什么

如果恢复发现 assistant 工具请求没有持久 `tool/call`，其合成 `TOOL_NOT_STARTED` 结果内容为 `The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.`。如果持久 `tool/call` 没有结果，其 `TOOL_OUTCOME_UNKNOWN` 结果内容为 `The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.`。 Fork 生成的结果只描述继承记录：父会话可能已经在所选事件之后启动或完成调用。`TOOL_NOT_STARTED` 表示前缀中没有启动记录；`TOOL_OUTCOME_UNKNOWN` 表示有启动记录但没有结果。两者都要求模型仅对只读或幂等操作直接重试；有副作用的操作需要先验证外部状态或询问用户。参见 [fork 参考](src/fork.ts)。

#### Token 影响

未受损会话的 token 增量为零。每个修复后的调用都会向后续请求添加保留的、针对具体风险的错误文本。

#### KV Cache 影响

保持仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明 Session 定义何时需要特别留意。它们是当前包约束，不是任务积压。

- **`SESSION_FORMAT_VERSION` 命名[当前逻辑表示](../../../docs/session-format-status.zh.md)**——当前读取器拒绝已退役的 `header.system`，并校验 `system/message` 载荷与受保护头节点的重写。历史 header 与事件归相邻格式包所有；[相邻迁移链](../../session/session-format-catalog/README.zh.md)在构造 `Session` 前转换受支持的历史，写打开只发布当前格式的后继代际。同版本未知事件要求信封显式带有 `ignorable` 标记，但这不保证结构迁移的安全性（[机制](../../../.agents/notes/implemented/architecture/2026-08-31-released-session-format-migrations.zh.md)）。[读取器兼容性](../../../.agents/notes/implemented/process/2026-10-08-session-reader-compatibility-review.zh.md)决定变更是否需要升版本。
- **`TurnEndReasonMap` 不含 ACP（Agent Client Protocol）命名的 `refusal`／`max_turn_requests` 变体**：受生产方约束；只有当适配器或循环首次产生这些变体时才加入。
- **`/types` 是 Client 入口，不是只含类型的模块**：Client 代码不能导入包根入口（见[入口](#entry-points)），因此 `src/types.ts` 重导出 `src/surface.ts` 的函数，`/types` 加载的每个模块都必须不含 `node:` 导入。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
