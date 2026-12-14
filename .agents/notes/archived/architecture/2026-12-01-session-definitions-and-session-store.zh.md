# Agent Note: Session 定义与 Session Store 是两个独立的包

Status: implemented
Archived: 2026-12-13

[English](2026-12-01-session-definitions-and-session-store.md) | 中文

## 问题

`@deepseek-ai/dsh-session` 曾同时承担两种角色：它既是几乎所有其他包都要导入的包，也是提供 `ctx.sessions` 的插件。同一个根入口既导出事件类型、品牌构造器、事件类型守卫和校验器，也导出 `Session` 类、`SessionStore` 服务，以及 `session.surface` 背后的增量折叠。

拆分时共有 487 个生产源文件导入该包。它们使用的内容如下：

| 文件使用的内容 | 文件数 |
|---|---|
| 仅类型 | 407 |
| 品牌构造器、常量、类型守卫、校验器或其他纯函数，不使用服务中的任何内容 | 56 |
| `Session`、`SessionStore`，或属于二者的逻辑 | 24 |

由一个包同时承载两者，带来了三项代价。

- **每个消费方都依赖服务实现。** 487 个文件中有 463 个不使用服务中的任何内容，但每个文件仍要声明对定义服务的模块的依赖、针对该模块做类型检查，并在 Host 上加载该模块。
- **Session 类型是一个类。** `ctx.sessions` 和每个以 `Session` 为类型的参数引用的都是具体类。带私有成员的类是名义类型，因此任何其他实现或测试替身都无法满足 `Session` 参数；一个包不导入实现，也就无法引用该类型。
- **各入口是为绕开混合的根入口而设的变通。** 根入口在同一个模块中同时充当插件入口和库入口。Client 代码不能导入它，因为它声明的是 Host 侧的 `Context.sessions` 类型，而 Client 声明自己的类型。`/types`、`/surface` 和 `/fork` 的存在，只是为了单独提供根入口的部分内容，而不带上其余部分。

## 决策

该包分为两个包。

- **[`@deepseek-ai/dsh-session`](../../../../packages/core/session/README.zh.md)** 保留原名和原位置 `packages/core/session`。它承载定义：所有类型、三处声明合并、常量、错误类型、类型守卫、校验器，以及供其他包调用的纯函数。它是一个库，不作为插件加载。
- **[`@deepseek-ai/dsh-session-store`](../../../../packages/core/session-store/README.zh.md)** 位于 `packages/core/session-store`。它是提供 `ctx.sessions` 的插件，承载 `Session`、`SessionStore`、`SurfaceManager`，以及只有这三者使用的逻辑。

Session Store 导入定义包。定义包无论在运行时还是在类型位置，都从不导入 Session Store。

`Session` 和 `SessionStore` 各自以同一个名称存在两份。定义包声明 `interface Session` 和 `interface SessionStore`；Session Store 声明实现前者的 `class Session` 和实现后者的 `class SessionStore`。`Context.sessions`、每个事件载荷和每个消费方签名引用的都是接口。

id 为 `session` 的组合行指定 `@deepseek-ai/dsh-session-store`。

<a id="placement-rules"></a>
## 放置规则

每个运行时导出按第一条与之匹配的规则放置。

1. **核心移入 Session Store。** `Session`、`SessionStore` 和 `SurfaceManager` 构成服务本身。`SessionPreparation` 包装一个 `Session`，随它们一起移动。
2. **为其他包而存在的定义留在原处。** 其他包通过常量、品牌构造器、错误类型和类型守卫读取和引用 Session 数据。它们留在定义包中。
3. **校验器留在原处。** 校验器按格式规则检查一个事件、一个头部或一个种子。它是纯函数，不依赖核心，核心和其他包都会调用它。
4. **拥有自己入口的函数留在原处。** `buildForkSeed` 曾有 `/fork` 入口，类型守卫、校验器和 `deriveEventMessage` 曾有 `/surface` 入口，这样调用方导入它们时不必引入 `Session` 类。这类函数调用的任何内容都随它留下。例外是核心本身，以及与 `SurfaceManager` 共享其私有折叠函数的 `foldSurface`。
5. **只有核心使用的逻辑移入 Session Store。** 同时被核心和其他包调用的函数，除非规则 3 或规则 4 让它留下，否则也移到那里：它是核心计算方式的一部分，随核心一起变化。
6. **其余一切留在原处。** 核心不调用的函数不移动。

规则 5 解释了为什么有外部调用方的纯函数仍可能移走。`canonicalHeader` 和 `headerEquals` 是纯函数，`agent-loop` 和 `token-meter` 会调用它们。`Session` 通过构建在 `canonicalHeader` 之上的 `foldRequestHeader` 折叠自己的请求头，因此这三个请求头函数是属于核心的一个整体。`pluginRecordOf` 是纯函数，核心也不调用它，但它读取 `appendPluginRecord` 写入的内容，并与之共用记录名语法，因此这一对函数放在一起。

规则 3 有一个例外。`validateSessionLog` 运行构造 Session 时执行的全部检查，它的函数体为此会构造一个 `SurfaceManager`。它移入 Session Store。它运行的检查，即 `checkSessionLog` 以及头部和种子校验器，留在定义包中，并以参数形式接收它们所驱动的校验器。

## 放置新导出

每一行是一个假设的运行时导出，以及与之匹配的第一条规则。

| 新增导出 | 决定规则 | 包 |
|---|---|---|
| 包装一个 `Session` 并负责它的 dispose（资源释放）的类 | 1：它包装一个 `Session`，与 `SessionPreparation` 相同 | Session Store |
| 由 `SessionData.fork` 抛出、调用方用 `instanceof` 匹配的错误类 | 2：它是错误类型，如同 `SessionForkError` 用于数据 fork | 定义包 |
| 对一个新头部字段的检查，由 `checkSessionLog` 运行，`session-persistence` 也会调用 | 3：校验器即使被核心调用也留在原处 | 定义包 |
| `buildForkSeed` 为关闭一个未结束的步骤而调用的函数 | 4：`buildForkSeed` 调用的内容随它留下，与 `ToolCallRecovery` 相同 | 定义包 |
| `Session` 为折叠新的请求头事件而调用、`token-meter` 也会调用的函数 | 5：它是核心计算方式的一部分，与 `canonicalHeader` 相同 | Session Store |
| 作用于已提交事件、由 `session-query` 调用而核心不调用的纯函数 | 6：它留在原处，与 `interruptedTurnClosers` 相同 | 定义包 |

[放置规则](#placement-rules)下的段落决定了仅凭规则顺序无法决定的两个导出：`pluginRecordOf` 依规则 5 与 `appendPluginRecord` 放在一起；`validateSessionLog` 是规则 3 的例外。

<a id="where-each-export-lives"></a>
## 每个导出的位置

定义包保留以下运行时导出。

| 导出 | 类别 | 规则 | 调用方 |
|---|---|---|---|
| `SessionId`、`SessionSeq`、`SessionLogOffset` | 品牌构造器 | 2 | 大多数包，包括 Client 代码 |
| `SESSION_FORMAT_VERSION` | 常量 | 2 | 持久化、格式和导入相关的包 |
| `KNOWN_SESSION_EVENT_TYPES` | 生成的常量 | 2 | 校验器；持久化相关的包、`session-format-catalog`、`session-log-deepseek` |
| `MESSAGE_PROJECTION_EVENT_TYPES` | 生成的常量 | 2 | Session Store 中的折叠 |
| `TOOL_OUTCOME_UNKNOWN`、`TOOL_NOT_STARTED` | 常量 | 2 | `ToolCallRecovery`；`user-questions` |
| `SessionForkError` | 错误类型 | 2 | 由 `SessionData.fork` 抛出 |
| `isSurfaceEligibleType`、`isSurfaceEvent`、`isAppendSurfaceEvent`、`isReplacementSurfaceEvent` | 类型守卫 | 2 | Client UI 包；`session-controller`、`message-feedback`、`token-meter`、`session-query`、`agent-loop` |
| `validateSessionEventData`、`validateSurfaceMetadata` | 校验器 | 3 | 核心（追加时和折叠时）；`adoptSessionEvent`；种子校验；`session-controller` 中的 Client 代码 |
| `assertSourceEventReferences` | 校验器 | 3 | `validateSurfaceMetadata`；Session Store 中的折叠 |
| `checkSessionLog` | 校验器 | 3 | Session 数据 provider；`validateSessionLog` |
| `buildSessionHeader`、`needsInheritedSeedMarker` | 头部与 seed 函数 | 3 | `SessionDataService.create`、`buildForkCreation`；Session Store 校验 |
| `adoptSessionEvent`、`snapshotSessionEvent` | 校验并冻结单个事件 | 3 | `session-persistence`；`session-query` |
| `deriveEventMessage` | 纯函数 | 4 | `SurfaceManager`；`token-meter`、`message-feedback` |
| `buildForkSeed` | 纯函数 | 4 | `buildForkCreation`；`session-controller`、`client-ui-sidechat` |
| `ToolCallRecovery` | 有状态的类 | 4 | `buildForkSeed` 执行的未结束轮次修复；`agent-loop` |
| `interruptedTurnClosers` | 纯函数 | 6 | `agent-loop`、`session-query` |
| `encodeSeqRanges`、`decodeSeqRanges` | 纯函数 | 6 | 测试和脚本 |

Session Store 拥有以下运行时导出。

| 导出 | 类别 | 规则 | 调用方 |
|---|---|---|---|
| `SessionStore`（默认导出） | Cordis 服务 | 1 | 组合行；测试 |
| `Session` | 类 | 1 | `SessionStore`；`Session.fromData` 调用方；测试 |
| `SessionPreparation` | 类 | 1 | `agent-loop` |
| `appendPluginRecord` | 向 Session 追加内容的函数 | 5 | 拥有插件记录的实验性包 |
| `pluginRecordOf` | 纯函数 | 5 | 同一批包；`action-cards` |
| `foldSurface` | 纯函数 | 4，例外 | `session-query` |
| `canonicalHeader`、`headerEquals` | 纯函数 | 5 | `agent-loop`、`token-meter` |
| `foldRequestHeader` | 纯函数 | 5 | `Session` |
| `validateSessionLog` | 函数 | 3，例外 | `deepseek-chat-import`、`session-query`、`session-format-catalog`、`session-persistence-jsonl` |

`SurfaceManager` 不导出。`session.surface` 通过定义包中的 `interface SessionSurface` 暴露它。

Session Store 导出一个仅类型名称 `SessionPreparationOptions`，即 `SessionPreparation` 的选项。两个包的其他仅类型导出都位于定义包中。

[verify-plugin-record-callers](../../../../scripts/verify-plugin-record-callers.ts) 拒绝 `packages/experimental/` 之外的 `appendPluginRecord` 生产调用方，并豁免其所属模块，即 Session Store 的 `src/index.ts`。

只有 Session Store 中的折叠读取 `MESSAGE_PROJECTION_EVENT_TYPES`。它仍留在定义包中，因为 [gen-persistence-catalog.ts](../../../../scripts/gen-persistence-catalog.ts) 把它与 `KNOWN_SESSION_EVENT_TYPES` 写入同一个生成文件，而一个生成文件只有一个所有者。

`ToolCallRecovery` 持有状态，但仍留在定义包中：`buildForkSeed` 通过它关闭未结束的轮次，而规则 4 让 `buildForkSeed` 调用的内容留在原处。

## 每个声明的位置

没有任何入口导出的顶层声明，与引用它的代码放在一起。*使用方*列出同一包中引用该声明的顶层声明。*随同放置*列出通过这些引用到达该声明的入口导出（或 `SurfaceManager`），以及放置它们的规则；对于声明合并，该列给出承载该合并的入口。*文件导出*标记由所在文件导出、但没有任何入口重新导出的声明。

定义包有 32 个这样的声明，其中 3 个是声明合并；Session Store 有 27 个。

定义包，即 `packages/core/session/src`：

| 声明 | 类别 | 文件 | 使用方 | 随同放置 |
|---|---|---|---|---|
| `declare module '@deepseek-ai/cordis'` | 声明合并 | `index.ts` | — | 根入口：它为 Host 声明 `Context.sessions` 以及 `session/created`、`session/disposed`、`session/event` 和 `session/flush` 事件的类型 |
| `declare module '@deepseek-ai/dsh-typert-protocol'` | 声明合并 | `index.ts` | — | 根入口：`TypertLookupMap.session` 引用 `interface Session`，而 `/types` 不导出该接口 |
| `OpenTurnCloseCause` | 类型，文件导出 | `repair.ts` | `openTurnClosers`、`ToolCallRecovery` | `buildForkSeed`、`ToolCallRecovery`（规则 4）；`interruptedTurnClosers`（规则 6） |
| `CLOSER_TEXT` | 常量 | `repair.ts` | `ToolCallRecovery` | `ToolCallRecovery`（规则 4） |
| `openTurnClosers` | 函数，文件导出 | `repair.ts` | `buildForkSeed`、`interruptedTurnClosers` | `buildForkSeed`（规则 4）；`interruptedTurnClosers`（规则 6） |
| `EncodedSeq` | 类型，文件导出 | `seq-ranges.ts` | `encodeSeqRanges` | `encodeSeqRanges`（规则 6） |
| `isStrictlyIncreasing` | 函数 | `seq-ranges.ts` | `encodeSeqRanges`、`decodeSeqRanges` | `encodeSeqRanges`、`decodeSeqRanges`（规则 6） |
| `assertSeq` | 函数 | `seq-ranges.ts` | `decodeSeqRanges` | `decodeSeqRanges`（规则 6） |
| `SURFACE_EVENT_TYPES` | 常量 | `surface.ts` | `isSurfaceEligibleType`、`isSurfaceEvent`、`validateSessionEventData` | `isSurfaceEligibleType`、`isSurfaceEvent`（规则 2）；`validateSessionEventData`（规则 3） |
| `isRecord` | 函数 | `surface.ts` | `validateSessionEventData` | `validateSessionEventData`（规则 3） |
| `isEventSeq` | 函数 | `surface.ts` | `validateSessionEventData`、`assertSourceEventReferences`、`isReplaceOp` | `validateSessionEventData`、`assertSourceEventReferences`、`validateSurfaceMetadata`（规则 3） |
| `isReplaceOp` | 函数 | `surface.ts` | `surfaceOpOf` | `validateSurfaceMetadata`（规则 3） |
| `surfaceOpOf` | 函数 | `surface.ts` | `validateSurfaceMetadata` | `validateSurfaceMetadata`（规则 3） |
| `declare module '@deepseek-ai/dsh-typert-protocol'` | 声明合并 | `types.ts` | — | `/types`：`TypertResourceMap.session` 和 `RemoteErrorDetailsMap['session/not-found']` 只引用 `SessionId`，Client 代码针对它们编译 |
| `validateSessionHeader` | 函数 | `validation.ts` | `validateRestoredSessionHeader`、`snapshotSessionHeader` | `checkSessionLog`（规则 3） |
| `validateRestoredSessionHeader` | 函数，文件导出 | `validation.ts` | `checkSessionLog` | `checkSessionLog`（规则 3） |
| `snapshotSessionHeader` | 函数，文件导出 | `validation.ts` | `checkSessionLog` | `checkSessionLog`（规则 3） |
| `assertSessionEventEnvelope` | 函数 | `validation.ts` | `validateSeedEvent` | `checkSessionLog`（规则 3） |
| `assertCurrentLlmShape` | 函数 | `validation.ts` | `assertSessionEventEnvelope` | `checkSessionLog`（规则 3） |
| `assertAssistantSettlementShape` | 函数 | `validation.ts` | `assertCurrentLlmShape` | `checkSessionLog`（规则 3） |
| `allowedAdapterKeys` | 常量 | `validation.ts` | `assertAdapterDefaults` | `checkSessionLog`（规则 3） |
| `assertAdapterDefaults` | 函数 | `validation.ts` | `assertCurrentLlmShape` | `checkSessionLog`（规则 3） |
| `isMessageEventType` | 函数 | `validation.ts` | `assertCurrentLlmShape`、`assertMessageEventShape` | `adoptSessionEvent`、`checkSessionLog`（规则 3） |
| `MESSAGE_ROLE_BY_TYPE` | 常量 | `validation.ts` | `assertMessageEventShape` | `adoptSessionEvent`、`checkSessionLog`（规则 3） |
| `assertSystemSectionMetadata` | 函数 | `validation.ts` | `assertMessageEventShape` | `adoptSessionEvent`、`checkSessionLog`（规则 3） |
| `assertMessageEventShape` | 函数，文件导出 | `validation.ts` | `adoptSessionEvent`、`assertCurrentLlmShape` | `adoptSessionEvent`、`checkSessionLog`（规则 3） |
| `hasProviderModel` | 函数 | `validation.ts` | `assertCurrentLlmShape`、`assertMessageEventShape` | `adoptSessionEvent`、`checkSessionLog`（规则 3） |
| `validateSeedEvent` | 函数，文件导出 | `validation.ts` | `acceptSeedEvents` | `checkSessionLog`（规则 3） |
| `replaySurfaceEvent` | 函数，文件导出 | `validation.ts` | `acceptSeedEvents` | `checkSessionLog`（规则 3） |
| `acceptSeedEvents` | 函数，文件导出 | `validation.ts` | `checkSessionLog` | `checkSessionLog`（规则 3） |
| `isInheritedSeedMarker` | 函数 | `validation.ts` | `needsInheritedSeedMarker`、`validateInheritedCut` | `needsInheritedSeedMarker`、`checkSessionLog`（规则 3） |
| `validateInheritedCut` | 函数，文件导出 | `validation.ts` | `checkSessionLog` | `checkSessionLog`（规则 3） |

在这些文件导出中，`fork.ts` 导入 `openTurnClosers`，`index.ts` 导入 `assertMessageEventShape`，`tests/repair.spec.ts` 导入 `openTurnClosers` 和 `OpenTurnCloseCause`。其余七个没有任何文件导入。

Session Store，即 `packages/core/session-store/src`：

| 声明 | 类别 | 文件 | 使用方 | 随同放置 |
|---|---|---|---|---|
| `SessionCallback` | 类型 | `index.ts` | `collectSessionCallbacks`、`invokeContainedSessionObservers` | `Session`、`SessionStore`（规则 1） |
| `collectSessionCallbacks` | 函数 | `index.ts` | `Session`、`SessionStore` | `Session`、`SessionStore`（规则 1） |
| `invokeContainedSessionObservers` | 函数 | `index.ts` | `Session`、`SessionStore` | `Session`、`SessionStore`（规则 1） |
| `SessionEntry` | 接口 | `index.ts` | `Session`、`SessionStore`、`attachments` | `Session`、`SessionStore`（规则 1） |
| `attachments` | 常量 | `index.ts` | `Session`、`SessionStore` | `Session`、`SessionStore`（规则 1） |
| `PLUGIN_RECORD_TYPE` | 常量 | `index.ts` | `isPluginRecordType` | `Session`（规则 1）；`pluginRecordOf`（规则 5） |
| `isPluginRecordType` | 函数 | `index.ts` | `assertPluginRecordEvent`、`pluginRecordOf` | `Session`（规则 1）；`pluginRecordOf`（规则 5） |
| `assertPluginRecordEvent` | 函数 | `index.ts` | `Session` | `Session`（规则 1） |
| `commitPluginRecord` | `let` 绑定 | `index.ts` | `Session`、`appendPluginRecord` | `Session`（规则 1）；`appendPluginRecord`（规则 5） |
| `snapshotAppend` | 函数 | `index.ts` | `Session`、`createAppendEvent` | `Session`（规则 1） |
| `createAppendEvent` | 函数 | `index.ts` | `Session` | `Session`（规则 1） |
| `sameSchema` | 函数 | `request-header.ts` | `headerEquals` | `headerEquals`（规则 5） |
| `isRecord` | 函数 | `surface.ts` | `assertDeveloperHeader` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `SurfaceFoldState` | 接口 | `surface.ts` | `SurfaceManager`、`createFoldState`、`replacementRange`、`assertSystemHeadRewrite`、`planSurfaceEvent`、`applySurfaceEvent`、`applySurfacePlan` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `SurfaceReplacePlan` | 接口 | `surface.ts` | `SurfacePlan`、`replacementRange` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `SurfacePlan` | 类型 | `surface.ts` | `SurfaceManager`、`planSurfaceEvent`、`applySurfacePlan` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `createFoldState` | 函数 | `surface.ts` | `SurfaceManager`、`foldSurface` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `assertDeveloperHeader` | 函数 | `surface.ts` | `planSurfaceEvent` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `replacementRange` | 函数 | `surface.ts` | `planSurfaceEvent` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `isDeepEqualJson` | 函数 | `surface.ts` | `assertToolResultRewrite` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `assertToolResultRewrite` | 函数 | `surface.ts` | `planSurfaceEvent` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `assertSystemHeadRewrite` | 函数 | `surface.ts` | `planSurfaceEvent` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `planSurfaceEvent` | 函数 | `surface.ts` | `SurfaceManager`、`applySurfaceEvent` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `applySurfaceEvent` | 函数 | `surface.ts` | `SurfaceManager`、`foldSurface` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `applySurfacePlan` | 函数 | `surface.ts` | `SurfaceManager`、`applySurfaceEvent` | `SurfaceManager`（规则 1）；`foldSurface`（规则 4，例外） |
| `SurfaceManager` | 类，文件导出 | `surface.ts` | `Session`、`validateSessionLog` | 规则 1：它是核心，`Session` 和 `validateSessionLog` 会构造它 |
| `ToolHistoryProjection` | 类，文件导出 | `tool-history.ts` | `Session` | `Session`（规则 1） |

在这些文件导出中，`index.ts` 导入了两者，`validation.ts` 导入 `SurfaceManager`。`tests/surface.spec.ts` 和 `tests/message-projections.spec.ts` 从 `src` 导入 `SurfaceManager`，`tests/tool-history.spec.ts` 导入 `ToolHistoryProjection`。

## 源文件

| 拆分前的文件 | 拆分后 |
|---|---|
| `index.ts` | 重命名为 Session Store 的 `src/index.ts`，其中保留 `Session`、`SessionStore`、插件记录函数及其私有辅助函数。定义包新增一个 `src/index.ts`，包含重新导出、Cordis 与 `TypertLookupMap` 声明合并、`adoptSessionEvent` 和 `snapshotSessionEvent`。 |
| `surface.ts` | 留在定义包中，包含类型守卫、`deriveEventMessage`、三个校验器和公共类型。折叠函数、`foldSurface` 和 `SurfaceManager` 位于 Session Store 的 `src/surface.ts`。 |
| `validation.ts` | 留在定义包中。`validateSessionLog` 位于 Session Store 的 `src/validation.ts`。 |
| `request-header.ts`、`tool-history.ts`、`preparation.ts` | 以重命名方式移入 Session Store。 |
| `types.ts`、`known-event-types.ts`、`fork.ts`、`fork-error.ts`、`repair.ts`、`seq-ranges.ts` | 原样留在定义包中，只是 `types.ts` 重新导出 `surface.ts`。 |
| — | 定义包中的 `session.ts` 和 `store.ts` 声明 `interface Session` 和 `interface SessionStore`。 |

测试文件与它所测试的代码放在一起。构造 `Session`、`SessionStore` 或 `SurfaceManager` 的测试位于 Session Store。

## 测试

Vitest 运行 24 个 `.spec.ts` 文件。两个 `.type-test.ts` 文件不包含运行时测试；`pnpm run typecheck` 通过 `tsconfig.host.json` 编译它们。

| 文件 | 包 | 测试内容 |
|---|---|---|
| `append.type-test.ts` | 定义包 | `interface Session` 上单个与多个 `append` 输入的类型 |
| `gen-persistence-catalog.spec.ts` | 定义包 | [gen-persistence-catalog.ts](../../../../scripts/gen-persistence-catalog.ts) 的失败路径，该脚本写入 `known-event-types.ts` |
| `json.spec.ts` | 定义包 | 来自 `@deepseek-ai/dsh-util-values` 的 `snapshotJsonValue` 和 `isJsonValue` |
| `repair.spec.ts` | 定义包 | `ToolCallRecovery`、`openTurnClosers` 和 `interruptedTurnClosers` |
| `seq-ranges.spec.ts` | 定义包 | `encodeSeqRanges` 和 `decodeSeqRanges` |
| `append.spec.ts` | Session Store | 一次追加多个事件的 `Session.append` |
| `canonical-envelopes.spec.ts` | Session Store | 每条进入路径上的规范事件载荷和 surface 元数据，包括 `adoptSessionEvent` 和 `snapshotSessionEvent` |
| `check-session-log.spec.ts` | Session Store | `checkSessionLog` 对畸形 Session 头部、seed 与继承切点的拒绝 |
| `derived-cache.spec.ts` | Session Store | 派生消息缓存和 `Session.deriveEventMessage` |
| `developer-header.spec.ts` | Session Store | 追加、恢复、fork 和 `foldSurface` 过程中的开发者请求头引用 |
| `fork.spec.ts` | Session Store | 通过数据构造验证保留的 seed 子会话与开放尾部关闭行为 |
| `message-projections.spec.ts` | Session Store | 实时 Session 中和 `foldSurface` 中已注册的消息投影 |
| `plugin-records.spec.ts` | Session Store | `appendPluginRecord` 和 `pluginRecordOf` |
| `plugin-records.type-test.ts` | Session Store | `appendPluginRecord` 和 `pluginRecordOf` 的载荷类型与记录名类型 |
| `preparation.spec.ts` | Session Store | `SessionPreparation` 的 dispose |
| `properties.spec.ts` | Session Store | 针对生成日志的属性：确定性派生、连续的 `seq`、从种子回放 |
| `request-header.spec.ts` | Session Store | `canonicalHeader`、`headerEquals`、`foldRequestHeader` 和 `Session.requestContext` |
| `scoped.spec.ts` | Session Store | Session 事件的作用域分发和 `ctx.sessions.flush` |
| `sequence-types.spec.ts` | Session Store | 恢复和 fork 时的 `SessionSeq`、`SessionLogOffset` 及其他日志位置 |
| `session-log.spec.ts` | Session Store | `validateSessionLog`、`buildSessionHeader` 和 `needsInheritedSeedMarker` |
| `session.spec.ts` | Session Store | `Session` 的构造、种子初始化、追加和派生；`SessionStore` 的创建、进入、通告和分离 |
| `store-construction.spec.ts` | Session Store | `prepare` 与同步 `create` 的构造与 owner effect 生命周期 |
| `store-membership.spec.ts` | Session Store | 存储通告和释放一个 Session 时，该 Session 的写权限 |
| `surface.spec.ts` | Session Store | `foldSurface`、`SurfaceManager`、`Session.append` 的 surface 选项，以及 surface 类型守卫 |
| `tool-history.spec.ts` | Session Store | `Session.toolHistory` 和 `ToolHistoryProjection` |
| `typert.spec.ts` | Session Store | 任一服务加载顺序下的 `session` Typert 查找 |

定义包的测试不构造任何 `Session`，因此定义包其余运行时导出大多由 Session Store 的测试覆盖：`surface.spec.ts` 覆盖类型守卫，`canonical-envelopes.spec.ts` 覆盖 `adoptSessionEvent` 和 `snapshotSessionEvent`，`session-log.spec.ts` 覆盖 `buildSessionHeader` 和 `needsInheritedSeedMarker`，`session-data.spec.ts` 与 `persisted.spec.ts` 覆盖 `SessionForkError`，校验器则通过 Session 的构造和追加得到覆盖。

## 入口

定义包有两个入口。

| 入口 | 导出内容 | 导入方 |
|---|---|---|
| `@deepseek-ai/dsh-session` | `/types` 导出的全部内容；两个接口以及 `src/index.ts` 的其他类型导出；声明合并；以及[每个导出的位置](#where-each-export-lives)下第一张表中的其他所有运行时导出 | Host 代码 |
| `@deepseek-ai/dsh-session/types` | `types.ts` 声明的全部内容，以及 `surface.ts` 导出的全部内容：类型守卫、`validateSessionEventData`、`validateSurfaceMetadata`、`assertSourceEventReferences`、`deriveEventMessage`，以及消息序列的公共类型 | Client 代码，以及只需要这些内容的任何包 |

根入口携带 `declare module '@deepseek-ai/cordis'`，其中声明 Host 侧的 `Context.sessions` 类型。Client 在 [session-controller](../../../../packages/api/session-controller/src/client/index.ts) 中用自己的类型声明 `Context.sessions`，而同一属性的两个不同类型的声明不能进入同一次编译。因此 Client 代码导入 `/types`，从不导入根入口。

`/types` 是 Client 代码唯一可以导入的入口。`packages/AGENTS.md` 要求 `src/types.ts` 只包含类型。这个文件是该规则的例外，此前它因品牌构造器就已是例外：它重新导出 `surface.ts` 中的函数。

`/surface` 和 `/fork` 入口不存在。它们曾用于把函数与 `Session` 类隔离开，而该类已不在这个包中。

Session Store 只有一个入口，即它的根入口。它与服务包的惯例一致，默认导出 `SessionStore`。

## 从两个包导入

表中*根入口*指 `@deepseek-ai/dsh-session`，`/types` 指 `@deepseek-ai/dsh-session/types`，*Session Store* 指 `@deepseek-ai/dsh-session-store`。Client 代码只从 `/types` 导入。根入口和 `/types` 都导出的名称是同一个声明。

根入口导出 72 个名称，其中 27 个是运行时导出。`/types` 导出其中 45 个名称，其中 12 个是运行时导出。Session Store 导出 12 个名称，其中 11 个是运行时导出，而这 11 个中的 `default` 和 `SessionStore` 是同一个类。

| 导入名称 | 类别 | 说明符 |
|---|---|---|
| `SessionId` | 品牌构造器和类型 | 根入口、`/types` |
| `SessionSeq` | 品牌构造器和类型 | 根入口、`/types` |
| `SessionLogOffset` | 品牌构造器和类型 | 根入口、`/types` |
| `SESSION_FORMAT_VERSION` | 常量 | 根入口、`/types` |
| `KNOWN_SESSION_EVENT_TYPES` | 生成的常量 | 根入口 |
| `MESSAGE_PROJECTION_EVENT_TYPES` | 生成的常量 | 根入口 |
| `TOOL_OUTCOME_UNKNOWN` | 常量 | 根入口 |
| `TOOL_NOT_STARTED` | 常量 | 根入口 |
| `SessionForkError` | 错误类型 | 根入口 |
| `isSurfaceEligibleType` | 类型守卫 | 根入口、`/types` |
| `isSurfaceEvent` | 类型守卫 | 根入口、`/types` |
| `isAppendSurfaceEvent` | 类型守卫 | 根入口、`/types` |
| `isReplacementSurfaceEvent` | 类型守卫 | 根入口、`/types` |
| `validateSessionEventData` | 校验器 | 根入口、`/types` |
| `validateSurfaceMetadata` | 校验器 | 根入口、`/types` |
| `assertSourceEventReferences` | 校验器 | 根入口、`/types` |
| `checkSessionLog` | 校验器 | 根入口 |
| `buildSessionHeader` | 头部函数 | 根入口 |
| `needsInheritedSeedMarker` | 种子函数 | 根入口 |
| `adoptSessionEvent` | 校验并冻结单个事件 | 根入口 |
| `snapshotSessionEvent` | 校验并冻结单个事件的副本 | 根入口 |
| `deriveEventMessage` | 纯函数 | 根入口、`/types` |
| `buildForkSeed` | 纯函数 | 根入口 |
| `ToolCallRecovery` | 有状态的类 | 根入口 |
| `interruptedTurnClosers` | 纯函数 | 根入口 |
| `encodeSeqRanges` | 纯函数 | 根入口 |
| `decodeSeqRanges` | 纯函数 | 根入口 |
| `SessionStore` | Cordis 服务类，既是默认导出也是具名导出 | Session Store |
| `Session` | 类 | Session Store |
| `SessionPreparation` | 类 | Session Store |
| `appendPluginRecord` | 向 Session 追加内容的函数 | Session Store |
| `pluginRecordOf` | 纯函数 | Session Store |
| `foldSurface` | 纯函数 | Session Store |
| `canonicalHeader` | 纯函数 | Session Store |
| `headerEquals` | 纯函数 | Session Store |
| `foldRequestHeader` | 纯函数 | Session Store |
| `validateSessionLog` | 函数 | Session Store |
| `SessionSeqCursor`、`OptionalSessionSeq` | 序列类型 | 根入口、`/types` |
| `SessionHeader`、`SessionHeaderMeta`、`SessionOrigin` | 头部类型 | 根入口、`/types` |
| `EpochHeader`、`RequestContext`、`RequestHeaderReason` | 请求头类型 | 根入口、`/types` |
| `SessionEventMap`、`SessionEventType`、`SessionEvent`、`SessionEventInput` | 事件类型 | 根入口、`/types` |
| `SurfaceEventType`、`SurfaceEvent`、`SurfaceOp`、`SurfaceIntent` | surface 事件类型 | 根入口、`/types` |
| `TurnEndReasonMap`、`TurnEndReason`、`TurnEndCancelCause`、`AgentCancelCause` | 轮次结束类型 | 根入口、`/types` |
| `SessionConstructionOptions`、`SessionSeedEventState` | 构造与 seed 状态类型 | 根入口、`/types` |
| `PluginRecordType`、`PluginRecordMap`、`PluginRecord` | 插件记录类型 | 根入口、`/types` |
| `SessionSurface`、`SystemSurfaceNode`、`SurfaceFoldResult`、`SurfaceFoldReplacement` | surface 与折叠结果类型 | 根入口、`/types` |
| `SessionMessageProjection`、`SessionMessageProjectionContext` | 消息投影类型 | 根入口、`/types` |
| `Session`、`SessionStore` | 两个接口 | 根入口 |
| `SessionForkErrorCode`、`SessionSeedMode`、`SurfaceTransitionValidator`、`CheckSessionLogResult` | 错误码与校验器类型 | 根入口 |
| `AssistantMessage`、`DeveloperMessage`、`SystemMessage`、`ToolResultMessage`、`UserMessage` | 从 `@deepseek-ai/dsh-llm` 重新导出的消息类型 | 根入口 |
| `SessionPreparationOptions` | `SessionPreparation` 的选项 | Session Store |

每个 manifest（元数据清单）的 `exports` 字段把这些说明符映射到文件：

| 说明符 | 解析到 |
|---|---|
| `@deepseek-ai/dsh-session` | `lib/index.js`，即编译后的 `src/index.ts` 的 tsdown 打包产物；类型来自 `lib/types/index.d.ts` |
| `@deepseek-ai/dsh-session/types` | `lib/types/types.js`，即 `src/types.ts` 未经打包的编译器输出；类型来自 `lib/types/types.d.ts` |
| `@deepseek-ai/dsh-session-store` | `lib/index.js`，即编译后的 `src/index.ts` 的 tsdown 打包产物；类型来自 `lib/types/index.d.ts` |
| `@deepseek-ai/dsh-session-store/locale/*.json` | `locale/` 中的插件元数据 |
| `@deepseek-ai/dsh-session/src/*`、`@deepseek-ai/dsh-session-store/src/*` | 源文件。没有任何生产文件通过它们导入；`session-format-catalog` 的一个测试从 `@deepseek-ai/dsh-session/src/known-event-types.ts` 导入 `MESSAGE_PROJECTION_EVENT_TYPES`。 |

<a id="interfaces-and-classes"></a>
## 接口与类

`interface Session` 列出该类的公共实例成员。`Session.fromData` 是类的静态成员，不属于该接口。`interface SessionStore` 列出服务的公共方法，包括模块增强贡献的 `prepare` 数据方法。每个成员的文档写在接口上。

数据层包 `dsh-session-data` 还通过模块增强为这两个接口贡献成员：`Session.readonlyView` 与 `SessionStore.prepare`。增强的目标是本包的入口 `@deepseek-ai/dsh-session`；调用这些成员的程序必须加载 `@deepseek-ai/dsh-session-data` 并声明该依赖。

类的类型是名义类型：`class Session` 有私有成员，因此以接口为类型的值不能赋给以类为类型的参数。由此形成四条惯例。

- **签名引用接口。** 接受 Session 的函数接受定义包中的 `Session`。这一点在 Session Store 内部同样成立：`appendPluginRecord` 和 `SessionStore` 的方法接收的都是接口。
- **只有一个函数收窄类型，且不做运行时检查。** `appendPluginRecord` 通过类的私有方法追加，因此它断言以接口为类型的参数背后是该类。传入它的 `Session` 由 Session Store 创建，因为没有其他实现与它一同加载。`SessionStore` 按接口保存其条目，不需要断言。
- **静态构造返回类。** `Session.fromData` 返回 `Session` 类，而 `ctx.sessions` 返回接口。
- **同时需要两个名称的文件为其中一个起别名。** 既构造该类、又为以接口为类型的值添加类型注解的文件，以不同的本地名称导入这两者。

两个注解随调用方持有的类型放置。

- **`@typert object` 位于接口上。** `TypertLookupMap.session` 和每个 Remote 签名引用的都是接口，因此接口是 Typert 对象，类不带该标签。
- **三个已弃用的读取方法写了两处文档。** `eventAt`、`snapshotEvents` 和 `ownEvents` 在接口成员和类成员上都带有 `@deprecated`。lint 规则和编辑器从值的声明类型读取该标签，而类成员不会从它实现的接口继承该标签。

`ctx.typert` 加载后，`SessionStore` 注册 `session` Typert 查找。该注册把接口 `@deepseek-ai/dsh-session#Session` 指定为 Host 类型，把 `@deepseek-ai/dsh-session/types#SessionId` 指定为协议类型，并通过 `ctx.sessions.get` 解析 id。

`ctx.sessions` 的类型是一个接口，而不是抽象的 Cordis `Service`。[术语表](../../../../docs/glossary.zh.md)要求能力 seam 的 Service Definition 是一个类；能力 seam 指拥有可互换提供方的能力。`ctx.sessions` 只有一个提供方。若在定义包中放一个类，该包就会在运行时依赖 Cordis，并承载一个它并不提供的服务的身份。

<a id="what-the-session-store-imports"></a>
## Session Store 导入的内容

Session Store 导入定义包的以下运行时导出，以及它需要的所有类型。

- 品牌构造器 `SessionSeq` 和 `SessionLogOffset`。
- 校验器 `validateSessionEventData`、`validateSurfaceMetadata`、`assertSourceEventReferences` 和 `checkSessionLog`。
- `deriveEventMessage` 和 `MESSAGE_PROJECTION_EVENT_TYPES`，用于折叠。

拆分前，该包不导出 `checkSessionLog`、`assertSourceEventReferences` 和 `MESSAGE_PROJECTION_EVENT_TYPES`。它们是为 Session Store 新增的仅有的三个运行时导出。它们的签名引用的三个类型随之一同导出：`SessionSeedMode`、`SurfaceTransitionValidator` 和 `CheckSessionLogResult`。

## 两个包之间的依赖

[verify-package-dependencies](../../../../scripts/verify-package-dependencies.ts) 根据两个 manifest 各自的导入推导出它们的依赖字段并加以检查，因为 [package-dependency-policy.ts](../../../../scripts/package-dependency-policy.ts) 中的 `HOST_DEPENDENCY_PACKAGES` 把这两个包连同 `dsh-llm` 列为仅限 Host 的包。仅类型导入和来自测试的导入需要 `devDependencies`，除非 `REQUIRED_SERVICE_PEERS` 为导入方的包列出了被导入的包，此时需要 `peerDependencies` 和 `devDependencies`。Host 源码中的运行时导入，在 `PEER_REQUIRED_HOST_EXPORTS` 列出该导出时需要 `peerDependencies` 和 `devDependencies`，在 `SAFE_HOST_DEPENDENCY_EXPORTS` 列出该导出或 `DUPLICATE_SAFE_PACKAGES` 列出该包时需要 `dependencies`。下表列出两个 manifest 的全部依赖。

| 包 | `@deepseek-ai/dsh-session` | `@deepseek-ai/dsh-session-store` | 原因 |
|---|---|---|---|
| 另一个包 | 未声明 | `peerDependencies`、`devDependencies` | 定义包从不导入 Session Store。Session Store 导入 [Session Store 导入的内容](#what-the-session-store-imports)中列出的运行时导出，`PEER_REQUIRED_HOST_EXPORTS` 列出了其中每一项，因为 Session Store 使用已安装的那份副本检查、折叠和 fork 日志。 |
| `@deepseek-ai/cordis` | `peerDependencies`、`devDependencies` | `peerDependencies`、`devDependencies` | `verify-package-dependencies` 要求它检查的每个包都在这两个字段中声明 Cordis。定义包只在一个 `declare module` 中引用 Cordis；Session Store 继承 `Service`。 |
| `@deepseek-ai/dsh-scope` | `devDependencies` | `peerDependencies`、`devDependencies` | 定义包导入 `Scoped` 类型。Session Store 调用 `scopeOf` 和 `scopeTarget`，`PEER_REQUIRED_HOST_EXPORTS` 列出了这两者。 |
| `@deepseek-ai/dsh-llm` | `peerDependencies`、`devDependencies` | `dependencies` | 定义包导入并重新导出消息类型，它的测试会创建消息。它发布的 Session 事件类型由这些消息类型构成，因此 `REQUIRED_SERVICE_PEERS` 为定义包列出了 `dsh-llm`，定义包安装在哪里，这些类型就能在哪里解析。Session Store 调用 `callConfigEquals`，`SAFE_HOST_DEPENDENCY_EXPORTS` 列出了它，因为消息是普通数据。 |
| `@deepseek-ai/dsh-brand` | `dependencies` | `dependencies` | 两者都在运行时调用 `brandString`，定义包还调用 `brandNumber`。`DUPLICATE_SAFE_PACKAGES` 列出了该包。 |
| `@deepseek-ai/dsh-util-values` | `dependencies` | `dependencies` | 两者都在运行时调用 `deepFreeze` 和 `snapshotJsonValue`。`DUPLICATE_SAFE_PACKAGES` 列出了该包。 |
| `@deepseek-ai/dsh-typert-protocol` | `devDependencies` | 未声明 | 定义包在其声明合并中引用 `TypertLookup` 和 `TypertResource`。Session Store 不导入该包。 |
| `@deepseek-ai/dsh-typert-registry` | 未声明 | `devDependencies` | Session Store 的 `tests/typert.spec.ts` 加载 `TypertRegistry`。 |

两个 `tsconfig.json` 文件都引用 cosmokit、Cordis、brand、values、llm、scope 和 Typert 协议的项目，Session Store 的那一份还引用 `../session`。

<a id="composition"></a>
## 组合

`@deepseek-ai/dsh-session` 没有默认导出，也没有 `apply` 函数。组合在 id 为 `session` 的行中指定 `@deepseek-ai/dsh-session-store`。该行保留原 id，因此按 id 定位该行的 overlay 照常生效。

仍指定 `@deepseek-ai/dsh-session` 的行会在 Loader 启动它时失败：Cordis 把既没有默认导出也没有 `apply` 的模块作为无效插件拒绝，Loader 为该行记录这个错误。若在定义包中放一个空的 `apply`，这样的行就能加载，却什么也不做。组合随后会在没有 `ctx.sessions`、也没有任何错误的情况下启动，每个注入 `sessions` 的插件都会等待。

`locale/` 下的插件元数据属于插件，位于 Session Store 包中。

## 发生变化的调用方

| 变更 | 生产文件数 | 包 |
|---|---|---|
| 从 Session Store 导入 `Session`、`SessionPreparation`、插件记录函数、`foldSurface`、请求头函数或 `validateSessionLog` | 24 | `session-query`、`token-meter`、`client-ui-forge`、`agent-loop`、`forge-session`、`timeline`、`worktree`、`deepseek-chat-import`、`session-format-catalog`、`session-persistence-jsonl`、`client-ui-sidechat`、`translator`、`action-cards`、`session-telemetry-otel` |
| 原先导入 `/surface` 的文件改为导入 `/types` | 12 | `session-controller`、`ui-chat`、`ui-conversation`、`ui-deliverables`、`ui-schedule` 和 `ui-user-questions` 的 Client 代码；`compaction-image-offload`、`message-feedback` 和 `session-format-catalog` 的 Host 代码 |
| 原先导入 `/fork` 的文件改为导入根入口 | 2 | `session-controller`、`client-ui-sidechat` |

其余 449 个生产文件仍按原来的方式导入定义包。

两个 test-support 源文件也做了同样的修改：`test-support/agent-loop-testkit/src/index.ts` 导入 Session Store，`test-support/session-snapshot/src/suite.ts` 在原先导入 `/surface` 的位置改为导入 `/types`。

在生产代码中导入 Session Store 的包把它声明为对等依赖（peer dependency），与此前各包声明 `@deepseek-ai/dsh-session` 的方式相同：`appendPluginRecord` 通过已安装的 `Session` 类的私有日志写入，而 `validateSessionLog` 必须是已安装的存储所执行的校验。列出组合行的 bundle 或运行时 manifest 把 Session Store 声明为依赖；如果它此前只是为了组合行才列出定义包，则由 Session Store 取代定义包。

工作区中的 manifest 在以下字段中声明这两个包：

| 字段 | `@deepseek-ai/dsh-session` | `@deepseek-ai/dsh-session-store` |
|---|---|---|
| `peerDependencies` 和 `devDependencies` | 117 | 15 |
| `dependencies` | 3 | 4 |
| 仅 `devDependencies` | 99 | 114 |

在 `dependencies` 中声明 Session Store 的四个 manifest 是：`base` 和 `sdk-minimal` 两个 bundle 以及 `cua-mcp`，它们的组合补丁带有 `session` 行；以及 `python/sdk-runtime`，即单可执行文件构建的依赖闭包。

只在 `devDependencies` 中声明 Session Store 的 114 个包在生产代码之外使用它：它们的测试、基准测试、脚本或 fixture（测试前置数据）中的组合行会构造 `Session`、加载该插件，或调用 `appendPluginRecord` 和 `pluginRecordOf`。

## 不属于移动的编辑

有两处编辑改动了文本，但不改变行为。拆分的其余部分只是在文件之间移动声明，并为其中三个声明加上 `export`。

**三个校验器引用结构类型。** `checkSessionLog`、`acceptSeedEvents` 和 `replaySurfaceEvent` 以参数形式接收一个校验器，并且只调用它的 `validateNext`。该参数的类型原为 `SurfaceManager` 类，现为 `SurfaceTransitionValidator`，即只有这一个方法的接口。类型注解在编译时被擦除，因此编译后的函数相同。

**两个包中都有 `isRecord`。** 这个三行的对象检查在定义包中是校验器的私有函数，在 Session Store 中是折叠的私有函数。两份副本完全相同。

折叠调用 `assertSourceEventReferences` 的方式与拆分前完全相同。该函数没有改动，只是加上了 `export`。

## 提交历史

这项变更由一系列提交组成，其中第一个提交只包含重命名：`index.ts`、`request-header.ts`、`tool-history.ts`、`preparation.ts`、测试它们的测试文件以及 `locale/` 不经编辑地移入 Session Store。后续提交编辑这些移动过的文件，重新创建定义包的 `index.ts`，并把折叠从 `surface.ts` 中切分出来。

该 PR（Pull Request）以合并提交方式合入。这样，对 Session Store 中的文件执行 `git log --follow` 可以追溯到它重命名前的文件历史。折叠位于一个新文件中，因此需要用 `git blame -C` 才能把它的各行归属到当初在 `surface.ts` 中写下这些行的提交。squash 合并会去掉这个重命名提交，也就切断了 Session Store 的 `index.ts` 与其早期历史之间的关联。

## 验证

- `pnpm run typecheck` 先编译定义包，再编译 Session Store。若定义包从 Session Store 导入任何类型或值，两个项目引用就会形成循环，导致该构建失败。
- 针对被移动代码的测试随代码一起移动。改动的只有它们的导入，以及必须引用接口的类型注解；断言、预期消息、测试名称和测试数据都没有改动。两个包的 687 个测试按名称与拆分前的 687 个测试一一对应，并且全部通过。
- 一次差分运行用同一组 582,692 个生成用例分别驱动拆分前和拆分后的代码，每个用例都经过 14 个入口点：`foldSurface`、`SurfaceManager`、`validateSurfaceMetadata`、`validateSessionEventData`、`validateSessionLog`，以及分离 Session 的创建、恢复和追加。这些用例枚举了包含 2 到 5 个事件的每一种日志，覆盖每一种替换范围和 `sourceEventSeqs` 的每一种形式，另加 60,000 个使用随机数种子生成的随机日志。两份输出逐字节相同。`assertSourceEventReferences` 的每条错误消息及其接受路径都在其中出现。
- 在折叠的来源引用调用处故意植入的三个缺陷，各自使其中 3,997 到 12,652 个结果发生变化，因此该比对能检测到这个调用处的改动。
- `checkSessionLog`、`acceptSeedEvents` 和 `replaySurfaceEvent` 编译后的 JavaScript 在参数类型改动前后逐字节相同。

差分运行覆盖使用纯数据事件的分离 Session。它不驱动 `SessionStore` 服务、监听器或 `fork`；这些由移动过来的测试覆盖。

## 考虑过的替代方案

**保留一个包。** 这样每个导入都保持原样。但它也让全部 487 个消费方继续依赖实现，并让 Session 类型仍是一个类。不予采纳。

**只移动实体，并导出它所需的内容。** `Session` 和 `SessionStore` 移走，所有纯函数留下，定义包为唯一需要它们的那个包新导出 `SurfaceManager`、`checkSessionLog` 和 `isPluginRecordType`。这种方式改动的导入最少。但它把实现中最大的部分，即折叠，留在定义包中，并为单个消费方扩大该包的导出。不予采纳。

**旧包中只留下类型。** 所有运行时导出都移走。这样约有 50 个生产文件要导入 Session Store，其中 9 个位于 Client 代码中，只为用到一个与存储毫无关系的类型守卫或校验器。不予采纳。

**只按纯度放置。** 所有纯函数留下，所有类移走。`foldSurface` 和 `SurfaceManager` 共享十个私有函数，而 `validateSessionLog` 会构造一个 `SurfaceManager`，因此仅凭纯度得不到依赖方向所允许的切分。不予采纳，改用上文按顺序应用的规则。

**以两个名称导出类。** Session Store 声明 `class StoreSession`，并把它导出为值 `Session`，同时导出指向接口的类型别名 `Session`。这样就没有文件需要本地别名。但这个类的名称是任何调用方都不会写出的，而导出的 `Session` 在同一个模块中表示两种东西。不予采纳：该类命名为 `Session`。

**用抽象 `Service` 类为 `ctx.sessions` 定型。** 已在[接口与类](#interfaces-and-classes)中说明。不予采纳。

**保留 `/surface` 和 `/fork`。** 它们的调用方无需改动导入。但这样会多留下两个入口，而它们存在的唯一理由是根入口中的 `Session` 类。不予采纳：`/types` 服务于 Client 代码，根入口服务于 Host。

**给定义包一个空的 `apply`。** 已在[组合](#composition)中说明。不予采纳。

**把 `MESSAGE_PROJECTION_EVENT_TYPES` 移到 Session Store。** 它唯一的读取方就在那里。但生成器随后就要从同一份目录在两个包中写出两个文件。不予采纳。

**拆分来源引用检查。** 折叠会在一个私有函数中只保留 `assertSourceEventReferences` 中需要已移除节点的那部分，定义包也不会导出该函数。折叠在该调用处会第二次读取 `event.sourceEventSeqs`，而完整函数校验的正是这第二次读取。当该字段不是普通数据属性时，两次读取的结果可能不同，拆分后的形式就会接受完整函数所拒绝的事件。不予采纳：折叠调用未经改动的完整函数，该函数留在定义包中，因为 `validateSurfaceMetadata` 也会调用它。

**新增第二个组合行并保留旧行。** 组合同时列出两个包。两个行不能共用 id `session`，而 overlay 按该 id 定位行。不予采纳：现有行改换它所指定的包名。

## 后果

- **大多数消费方不受影响。** 原先导入该包的 487 个生产文件中，有 449 个仍按原方式导入。
- **调用 Session Store 的包会声明它。** 这一依赖在每个这类包的 manifest 中都可见。只读取 Session 数据的包不声明它。
- **第二种实现可以满足这些类型。** 测试替身或其他提供方实现 `interface Session` 和 `interface SessionStore`。
- **在同一个文件中使用这两个名称时需要留意。** 同时使用类和接口的文件要为其中一个起别名。这类文件大多是测试。
- **陈旧的组合行会失败并报错。** 该行指定的模块不是插件，Loader 会报告这一点。
- **`types.ts` 重新导出函数。** 该文件是 Client 入口，不再只包含类型。
- **定义包多导出了三个函数和常量。** `checkSessionLog`、`assertSourceEventReferences` 和 `MESSAGE_PROJECTION_EVENT_TYPES` 为 Session Store 而导出。
- **运行时 API 目录依据接口描述 `ctx.sessions`。** [api-catalog.ts](../../../../packages/extensions/cordis-host-runner/src/api-catalog.ts) 中的 `sessions` 条目从 `interface SessionStore` 获取摘要和成员。
- **运行时 API 目录省略了四个 Session 类型。** 它的类型列表中没有 `Session`、`SessionEventInput`、`SessionSurface` 或 `SystemSurfaceNode`。[cordis-catalog.ts](../../../../packages/typert/generator/src/cordis-catalog.ts) 中的 `runtimeTypes` 会省略由多个包声明的每个类型名称；两个包都声明了 `Session`，而另外三个类型只能经由它到达。生成器没有为 `Session` 设例外。
- **定义包的根入口是库入口。** [verify-plugin-entry-exports](../../../../scripts/verify-plugin-entry-exports.ts) 只检查插件入口，不检查它。Session Store 的根入口是服务插件入口，`verify-plugin-entry-exports` 接受它除 `SessionStore` 之外的九个值导出，因为 [plugin-entry-existing-exports.ts](../../../../scripts/plugin-entry-existing-exports.ts) 列出了它们。

## 相关记录

- [事件溯源的会话](2026-06-11-event-sourced-sessions.zh.md)定义了两个包所服务的日志。
- [会话 surface](2026-06-18-session-surface.zh.md) 负责 `SurfaceManager` 维护、`foldSurface` 计算的有序投影。
- [每个 LLM（大语言模型）请求都可从会话日志重建](2026-07-05-reconstructable-requests.zh.md)负责 `foldRequestHeader` 所选取的请求头快照。
- [为外部插件保留可忽略会话事件](2026-08-30-retain-ignorable-external-session-events.zh.md)负责 `appendPluginRecord` 写入、`pluginRecordOf` 读取的插件记录。
- [规范的 V3 Session 事件信封](2026-09-06-v3-canonical-session-envelopes.zh.md)负责定义包中的校验器所检查的事件局部规则。
- [插件拥有消息投影](2026-09-11-plugin-owned-message-projections.zh.md)负责 `SessionMessageProjection`，以及需要消息投影的事件清单 `MESSAGE_PROJECTION_EVENT_TYPES`。
- [插件入口不得新增值导出](../process/2026-11-04-plugin-entry-value-exports.zh.md)负责 Session Store 根入口据以列出其值导出的规则。
- [Session 构造消费 Session 数据](2026-12-04-session-construction-over-data.zh.md)拥有类、Store 与数据服务各自承载哪些构造成员。
