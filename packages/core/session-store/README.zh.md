---
description: "面向用户与维护者的事件溯源会话日志与内存存储说明，用于构建、检查或扩展每个 agent（智能体）交互背后的持久记录。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-store

[English](README.md) | 中文

## 概述

`dsh-session-store` 在仅追加的会话日志中记录每个模型可见事实，并从该记录派生模型历史。消费方可以检查、回放、fork 和刷新会话，同时保留历史事件；压缩（compaction）会在活跃对话中隐藏被取代的条目，但不会删除它们。除非添加持久化后端，否则会话仅保留在内存中；持久性检查点会等待配置的后端。agent 需要可重建的会话记录时请选择本包；它本身不调用模型。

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

在必须存在会话的任何地方挂载 `dsh-session-store`。它在内存中创建并持有事件溯源的 `Session` 实例；持久存储由订阅 `session/event` 流的持久化插件叠加。

Session Store 在 [`dsh-session-data`](../session-data/README.zh.md) 的数据层之上构建 `Session` 与 `SessionStore`。`Session.readonlyView()` 返回该 Session 数据的只读视图，`SessionStore.prepareFromData(data, { mode })` 在尚未构建任何 Session 的可写数据之上构建由 Store 拥有的 Session。这两个成员通过该包的模块增强进入定义接口，因此调用它们的程序要把 `@deepseek-ai/dsh-session-data` 声明为依赖。

### 何时选择

本插件是 Host 上唯一提供 `ctx.sessions` 的插件：注入 `sessions` 的插件在本插件加载之前一直处于等待状态。只读取、命名或校验 Session 数据的包导入 [`@deepseek-ai/dsh-session`](../session/README.zh.md)，不需要组合行。在生产代码中导入本包的包把它声明在 `peerDependencies` 中，从而使用已安装存储的 `Session` 类与校验逻辑；补丁中列出该行的组合包把它声明在 `dependencies` 中。

### 最小配置

组合用一行加载本插件。本插件没有配置字段。

```yaml
- id: session
  name: '@deepseek-ai/dsh-session-store'
```

内置 profile 把该行的 id 设为 `session`，补丁按这个 id 定位该行。`name` 为 `@deepseek-ai/dsh-session` 的行无法加载，因为那个包不导出插件：Loader 为该行记录 `invalid plugin, expect function or object with an "apply" method, received object`，所有注入 `sessions` 的插件都保持等待。

不经 Loader、自行创建 `Context` 的代码直接挂载默认导出：

```ts
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session-store'

const ctx = new Context()
await ctx.plugin(SessionStore)
const session = ctx.sessions.create()
```

### 导出

本包只有包根一个入口。除 `SessionPreparationOptions` 外，这些导出用到的类型（如 `SessionEvent` 与 `SessionId`）都来自 [`@deepseek-ai/dsh-session`](../session/README.zh.md)。

| 导出 | 用途 |
|---|---|
| `SessionStore`（默认导出） | 组合行或 `ctx.plugin()` 加载的服务，提供 `ctx.sessions` |
| `Session` | 本存储创建的每个 Session 所属的类；`Session.create()` 与 `Session.fromRestore()` 构建独立实例 |
| `SessionPreparation`、`SessionPreparationOptions` | 包装单个未发布的 Session；对它执行 dispose（资源释放）时调用一次其选项中的 `release` 回调 |
| `appendPluginRecord`、`pluginRecordOf` | [写入与读取实验性插件记录](#write-experimental-plugin-records) |
| `foldSurface` | 在完整事件日志上回放 `surfaceOp` 标记与消息投影 |
| `canonicalHeader`、`headerEquals` | 规范化并比较请求头 |
| `validateSessionLog` | 不构造 Session 而[校验头部及其事件](#validate-a-log) |

包内 `src/request-header.ts` 还声明 `Session.requestHeader()` 与 `Session.requestContext()` 求值的请求头状态定义与路由元数据状态定义，`src/tool-history.ts` 声明 `Session.toolHistory()` 求值的工具历史状态定义；它们不从包根导出。

### 创建与检查会话

`ctx.sessions.create()` 构建绑定到调用方 fiber 的实时会话；`get(id)` 与 `list()` 查找会话，`fork()` 从实时会话的精确前缀创建独立会话。它复制历史、`cwd`、`isSeeded` 和继承事件数，不记录来源关系。`parentSession` 记录子代理的直接创建者和侧边对话的源会话；历史普通 fork 可能仍在此字段保留来源，因此分类使用 `origin`：`subagent` 表示子代理，`side` 表示侧边对话，缺失表示普通 Session。

独立的 `Session.create()` 和 `Session.fromRestore()` 实例接受事件和插件记录，但不发送 `session/event`。`SessionStore` 通过 `prepare()` 或 `enter()` 接管实例；此后只有实例仍在 Store 中且同步 `session/created` 宣告已完成时才能写入。创建监听器只能读取，并能看到全部已有历史；独立实例进入 Store 时不会把已有历史重放为 `session/event`。宣告失败或移除后仍禁止写入。只有开始过 `session/created` 宣告的实例在移除时发出 `session/disposed`，宣告失败也不例外；进入 Store 但从未宣告的实例不发出这两个通知。

```text
const session = ctx.sessions.create(sessionId, { meta: { cwd: '/workspace' } })
ctx.sessions.get(sessionId)      // the live session
ctx.sessions.list()              // every live session, in creation order
```

<a id="interface-and-class-names"></a>

### 接口名与类名

`ctx.sessions` 及其方法返回 [`@deepseek-ai/dsh-session`](../session/README.zh.md) 声明的 `interface Session`，本包中接收 Session 的函数也以该接口作为参数类型。`Session.create()` 与 `Session.fromRestore()` 返回本包以同名导出的类。这个类有私有成员，因此 TypeScript 允许把类用在需要接口的位置，不允许把接口用在需要类的位置。同时用到两个名字的文件以不同的本地名导入它们：

```ts
import { Session } from '@deepseek-ai/dsh-session-store'
import type { Session as SessionInterface, SessionId } from '@deepseek-ai/dsh-session'

export function sameLength(live: SessionInterface, id: SessionId): boolean {
  const detached: SessionInterface = Session.create(id)
  return detached.seq === live.seq
}
```

<a id="validate-a-log"></a>

### 校验日志

`validateSessionLog(header, events?, inheritedEventCount?, eventState?, projections?)` 以与该构造过程相同的两阶段顺序和相同的报错，执行构造 Session 时的全部检查，但不构造 Session。不传 `eventState` 时它与 `Session.create()` 一致：先复制借入的事件和头部再校验；传 `detached` 或 `shared-frozen` 时它与 `Session.fromRestore()` 一致：就地校验并深度冻结头部，不复制事件。Session 标识取自 `header.id`，也不在内存中追加继承标记。`dsh-session` 的 `checkSessionLog` 执行头部、事件信封、序号与继承切点检查；surface 重放在其后运行，发生在构造 Session 时或 `validateSessionLog` 内部，因此多点非法的日志报告的首个错误可能与逐事件交错的检查不同。

<a id="append-and-derive"></a>

### 追加与派生

`session.append(type, data, opts?)` 提交一个类型化事件。它在读取载荷字段前拒绝只读实例，为有效 JSON 创建快照并冻结，再次检查写入权限后提交并通知观察者。`session.deriveMessages()` 把日志投影为模型看到的 `Message[]`，采用增量且有缓存的方式：

```text
session.append('user/message', { role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } },
  { surfaceOp: 'append' })
session.deriveMessages()         // the derived model history
```

插件用 `@messageProjection` 声明修改内容的事件，并通过 `ctx.sessions.registerMessageProjection()` 注册纯处理器。Session 在接受事件前调用处理器，并缓存其不可变消息更新。缺少处理器时拒绝追加和恢复，卸载已经使用的处理器后也会拒绝读取缓存。独立构造函数和 `foldSurface(events, projections)` 必须显式接收处理器。重建函数将折叠结果的 `projectedMessages` 传给 `deriveEventMessage()`，实时实例方法自动应用相同的投影。[插件拥有消息投影](../../../.agents/notes/implemented/architecture/2026-09-11-plugin-owned-message-projections.zh.md)说明职责划分和离线装配。

[日志格式](../session/README.zh.md#event-types-and-the-log-format)规定每种事件类型所需的 `surfaceOp` 与 `sourceEventSeqs`，违反格式的追加会抛出错误。被拒绝的追加不会改变日志、派生状态或事件流。

### 读取日志

`session.seq` 无需物化数组即可读取当前日志长度，`session.eventAt(seq)` 按序列号读取单个已接受且深度冻结的事件。`session.snapshotEvents(fromSeq?, toSeqExclusive?)` 会物化半开区间的冻结稳定快照；当前完整快照会缓存到下一次追加。`eventAt()`、`snapshotEvents()` 和 `ownEvents()` 已弃用：现有逻辑可以暂不迁移，但禁止新增生产调用。仓库测试文件可以在限定范围的 lint 豁免下使用这三个读取方法（[策略](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.zh.md)）。只需要长度的调用方使用 `seq`。

<a id="write-experimental-plugin-records"></a>

### 写入实验性插件记录

`appendPluginRecord(session, type, data)` 为 `packages/experimental/` 下的包追加一条插件记录；`verify-plugin-record-callers` 检查拒绝本仓库中任何其他生产调用方。本仓库之外的插件同样不得调用它，尽管仓库检查无法检查它们。

在所属实验性包的 `src/` 中，通过 `@deepseek-ai/dsh-session/types` 的 `PluginRecordMap` 为每条记录声明描述与显式 payload 类型注解。名称使用 `plugin:<owner>/<record>`，其中 `owner` 是包名去掉前缀后的部分：带旧前缀时去掉 `@deepseek-ai/dsh-experimental-`，否则去掉 `@deepseek-ai/dsh-`；例如 `plugin:pi-extensions/entry`。TypeScript 按声明检查每个名称与 payload；写入方运行时的 JSON 快照拒绝无法无损保留的值。扩展自定义名称或其他动态名称放在已声明记录的 payload 中。

[实验性持久化目录](../../../docs/experimental-persistence-catalog.zh.md)列出当前插件记录声明及其所属包、描述、payload 类型注解与源文件。这些声明与 `SessionEventMap`、展开的持久化 schema、已发布类型历史及 `KNOWN_SESSION_EVENT_TYPES` 分开。记录带有 `ignorable: true`：不认识某条记录的构建在读取时保留并跳过它。记录从不进入模型可见的 surface。resume 与 fork 随日志其余部分一起携带它们；Session 格式迁移以尽力而为的方式保留它们。

`pluginRecordOf(event)` 把事件作为记录返回，对其他任何事件返回 `undefined`；把每个事件都交给它的 `ctx.sessionProjections` 单元在 resume 时重建插件状态。即使当前映射声明了该名称，其 `data` 仍为 `unknown`。所属包在使用前校验数据，因为早先构建可能写入不同的 payload，V3-to-V4 格式迁移边也可能把未知的 ignorable V3 事件改名放入同一个 `plugin:` 命名空间。删除或重命名声明不会丢弃已存记录。[ignorable 事件决策](../../../.agents/notes/implemented/architecture/2026-08-30-retain-ignorable-external-session-events.zh.md)定义兼容性策略。

<a id="fork-a-session"></a>

### 派生会话的 fork

`ctx.sessions.fork(source, boundary?, childSessionId?)` 从实时源会话复制包含切点的精确事件前缀（默认：最后一个事件）。子会话的 seed 由 `@deepseek-ai/dsh-session` 的 [`buildForkSeed`](../session/README.zh.md#build-a-fork-seed) 构建：复制的事件、继承标记，以及开放尾部的结束事件。标记和结束事件属于子会话；`inheritedEventCount` 只统计复制的前缀。

被拒绝的 fork 抛出带 `SessionForkErrorCode` 的 `SessionForkError`；两者都从 `@deepseek-ai/dsh-session` 的包根入口导出。

逻辑 `SessionHeader.isSeeded` 字段报告是否存在 fork 历史，而不公开位置整数。`Session.inheritedEventCount` 保留经过校验的精确 `SessionLogOffset`；`ownEvents()` 返回从该切点开始的事件，`isOwnSeq(seq)` 只接受已存在且由子会话拥有的位置。底层带 seed 构造必须显式提供 `seed` 与 `inheritedEventCount`，因为构造 seed 可以在继承前缀之后包含子会话自有的设置事件。

`session.append(type, data, ...opts)` 追加一个事件并返回该事件。`session.append(inputs)` 接受位置参数元组 `[type, data, ...opts]`（`SessionEventInput`）的只读数组，并按输入顺序返回已提交事件；空数组不追加任何内容。数组准入会在改变日志或surface前验证所有候选和同步分发，因此观察者读取完整的已提交组。持久化监听器保留各自的持久性规则；仅数组准入不保证进程崩溃时整组存储的原子性。

### 刷新持久状态

`ctx.sessions.flush(session)` 分发需等待完成的持久性检查点：每个持久化监听器都会刷新，调用在所有监听器结算后完成。需要立即持久性屏障的生产方应等待它，而不是假定延后写入已经排空。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释该包如何实现上述行为；可观察约定已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该包建立在事件溯源之上：`Session` 是类型化 `SessionEvent` 的仅追加日志，其他一切——模型历史、transcript（文本记录）、遥测、标题、持久化——都从这条流派生。surface 是派生投影：一个增量管理器校验追加候选、根据已提交事件推进有序视图，通过 `replaceGeneration` 跟踪位置替换，通过 `contentGeneration` 跟踪位置替换和插件拥有的消息变更。模型可见即已记录：任何到达模型请求的内容都必须能从日志重建。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`SessionStore` 服务、存储生命周期、`fork`、`flush` |
| [`src/surface.ts`](src/surface.ts) | 有序 surface 投影、替换校验、`foldSurface` |
| [`src/validation.ts`](src/validation.ts) | `validateSessionLog`：不构造 Session 而执行 Session 构造时的检查 |
| [`src/request-header.ts`](src/request-header.ts) | `request/header` 折叠与重建 |
| [`src/tool-history.ts`](src/tool-history.ts) | 根据请求头与 developer 消息重建的工具定义与更新 |
| [`src/preparation.ts`](src/preparation.ts) | `SessionPreparation`：对单个未发布 Session 的所有权 |
| [`dsh-session`](../session/README.zh.md) | 事件类型、`Session` 与 `SessionStore` 接口、校验函数、fork 种子与修复 |
| [`dsh-util-values`](../../util/values/README.zh.md) | 共享无损 JSON 校验与分离式快照 |

### 追加校验

每次追加都会使用共享的迭代式 `snapshotJsonValue()` 流程，对每个嵌套值只读取、校验并复制一次，因此有状态的 getter 无法给校验提供一个值、给存储提供另一个值。非无损 JSON 载荷（BigInt、循环、稀疏数组、`-0`、特殊原型）会在追加位置被拒绝，先于任何后端刷新。追加路径会构造每个 `SessionSeq`；surface 事件还会校验标记形态、被引用的源事件序号，以及替换的完整遮蔽节点覆盖。

<a id="derived-history"></a>

### 派生历史

`deriveMessages()` 缓存深度冻结的派生消息，每次调用返回新数组。插件拥有的投影修改派生内容，不修改记录的消息。替换和投影决策使缓存失效。每个事件派生出的消息由 `@deepseek-ai/dsh-session` 的 [`deriveEventMessage`](../session/README.zh.md#derived-history) 定义。

`surface.systemNodes` 按 surface 顺序提供当前系统节点序号及其日志内容数组是否为空。每次读取都会扫描当前 surface 节点，因此该列表反映实际被替换的位置；替换范围外的引用不会移除节点。

<a id="the-request-header"></a>

### 请求头

循环在每个循环实例边界及变更时记录完整规范 `request/header` 快照（调用配置、适配器默认值、组装后的工具 schema——渲染后的系统提示词是 `system/message` surface 节点，不是 header 状态）；`requestHeaderStateDefinition.apply` 通过选择最新快照来重建它，`session.requestHeader()` 增量返回该状态，每个对话请求都是日志的纯函数。路由元数据（`request/context`）是独立的已记录状态，仅在提供方、模型、容量或 `systemPromptUpdate` 模式变化时追加；它在提示词与用户消息准入之后记录实际已准备调用的模式，而非提供准入决策。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定对大多数消费方已经足够；需要周边领域时再阅读以下页面。

- [Session 定义](../session/README.zh.md)——本插件所实现的事件类型、日志格式规则、校验函数与接口。
- [会话子系统](../../../docs/subsystems/session.zh.md)——完整事件词汇、surface 类型与生成的服务 API。
- [持久化子系统](../../../docs/subsystems/persistence.zh.md)——后端如何让该日志持久化。
- [Core 子系统](../../../docs/subsystems/core.zh.md)——写入并派生会话的循环。
- [core 分组地图](../README.zh.md)——core 各包如何组合。
- [Session 定义与 Session 存储分属两个包](../../../.agents/notes/implemented/architecture/2026-12-01-session-definitions-and-session-store.zh.md)——各导出所在的包及其原因。

-----

<a id="model-experience"></a>
## 模型体验

### 派生消息历史

#### 模型看到什么

模型会接收 `system/message`、`developer/message`、`user/message`、`assistant/message` 与 `tool/result` surface 条目中的消息，并应用日志中的投影，系统提示词在先。消息标识、角色、来源及未修改的内容块保持不变，投影不生成标识。直接提示词与注入上下文仍是独立的 `user/message` 事件，各事件的来源保留其出处。嵌入式 stream、`assistant/attempt`、边界与其他仅日志事实不添加消息。

#### Token 影响

追加的 surface 条目会在后续步骤中重新发送。`replace` surface 操作会从未来输入中移除被遮蔽条目，但不删除其原始日志记录。

#### KV Cache 影响

追加的 surface 条目会保留可复用前缀。即使底层事件日志保持仅追加，`replace` 操作也会从首条被遮蔽消息起使缓存复用失效。

### 已记录的请求头

#### 模型看到什么

会话从请求头重建有效工具模式和调用配置；提供方专用的延迟声明与保留声明在分发时派生。`toolHistory()` 读取一个纯状态定义，由 Session 的数据对已提交请求头和 developer 消息求值，首次读取后仅处理追加的事件。它通过历史 `headerSeq` 解析添加定义，返回不可变快照，并在显式新请求序列或保留定义发生变化时重新建立声明。以未变化的定义恢复保留名称时序列继续，由记录的添加重新提供该工具。循环请求和压缩调用均使用此状态。 请求头缺少对应更新记录时，使用完整有效声明。 允许同名工具的 schema 变化，即使在 `in-history` 路由上也会使前缀复用失效；注册时对照历史工具进行拒绝检查留待后续实现（[原因](../../../.agents/notes/implemented/architecture/2026-09-20-dynamic-tool-updates.zh.md)）。系统提示词仍属于 `deriveMessages()`；请求头事件不添加消息或提示词副本。

#### Token 影响

日志记录不产生重复 token。各系统节点与 schema 仍会产生正常的逐请求开销。

#### KV Cache 影响

记录日志不会导致失效，精确重建会保持请求前缀一致。后续请求头若更改配置或 schema，可能从第一处差异开始使复用失效；替换 surface 第 0 号节点的提示词变更会从第一个 token 起使复用失效，而历史内追加则保持直到已缓存历史末尾的前缀可复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明会话存储何时需要特别留意。它们是当前包约束，不是任务积压。

- **Store API 仅接受活跃源会话** — 已持久化但未加载的源会话通过 Host 观察路径处理。Fork 仅闭合开放尾部，不修复先前已闭合步骤中缺失的结果。
- **fork 之外没有会话树**：基于分支会话的 pi 风格条目树被推迟，除非消费方需要超越基于边界的 forking 的能力。
- **`appendPluginRecord` 要求传入本包的类**：它的参数类型是 `interface Session`，却通过类的私有方法提交记录，且不做运行时类型检查，因此只实现该接口的对象会以 `TypeError` 失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
