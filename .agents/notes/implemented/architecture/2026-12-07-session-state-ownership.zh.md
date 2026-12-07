# Agent Note: Session 状态归属：SessionData 持有 Event Log 与 State Map，Projection 只产出视图

Status: implemented

[English](2026-12-07-session-state-ownership.md) | 中文

## Problem

[session data service](2026-12-01-session-data-service.zh.md) 实现后，一个 Session 的数据已经是一个服务（`ctx.sessionData`）加一个数据对象（`ReadonlySessionData` / `SessionData`），但“从日志派生的状态”仍在三个互不知情的地方计算与持有：

- **数据层只有本地折叠。** `ReadonlySessionData.evaluateState(definition)` 对递给它的任何定义做按定义对象为键的折叠。它既不登记、不随事件推进、也不持久化，还不能按 key 读；仅有的生产调用方是 Session Store 的三个内核读取（`requestHeader`、`requestContext`、`toolHistory`）。
- **投影注册表一人做三件事。** `SessionProjectionRegistry` 持有每个单元的状态 cell，在每个 `session/event` 上自己跑 `apply`，把状态转成 wire 视图并控制推送，还承载整套 checkpoint 持久化 API（`checkpoint`、`restoreFloor`、`viewCheckpoint`、`restore`、`hydrate`）。状态归属、视图归属、持久化归属混在一个类里。
- **投影缓存依赖投影注册表。** `SessionProjectionCache` 注入 `sessionProjections`；写出走 `sessionProjections.checkpoint(session)`，冷读走 `viewCheckpoint`、`hydrate`、`restore`。存储层反向依赖计算层，而状态的持久化形式（`stateVersion`/`stateSchema`）声明在投影定义上而不是数据层。
- **冷读路径有四个入口。** `cachedSnapshot`、`hydratePrepared`、`coldSnapshot`，加注册表自己的 `hydrate`；七个零 I/O 消费方各自调缓存，`session-query` 的冷观察按缓存是否挂载走两条分支之一。
- **内核状态无法持久化。** 三个内核定义只被 `evaluateState` 懒折叠，不向任何注册表登记，checkpoint 里没有它们的行；[session data service](2026-12-01-session-data-service.zh.md) 明确把“登记、按 key 读、持久化”留给了本次变更。

根本缺口是归属：状态是数据的一部分，它的计算、推进与持久化形式应随数据对象走，而不是随消费它的视图层走。

## Decision

`SessionDataService` 在 Event Log 之外持有 State Map；`session-projection` 把状态映射为视图并推送；`session-projection-cache` 是存储、身份与写出时机；持久化 provider 在 `open` 与零 I/O 读取处把两者接通。

| 层 | 持有 | 不持有 |
|---|---|---|
| **`SessionDataService`**（`@deepseek-ai/dsh-session-data`） | 一个 Session 的数据内容：Event Log + State Map。状态定义有 `key/init/apply`；注册对象可带 `stateVersion/stateSchema`，即持久化形式。一个 prepended 的 `session/event` 监听推进每个 live 注册；读取按 key 给出值与 meta。 | 视图、存储介质、写出时机 |
| **`session-data-persisted`**（provider） | 经 `sessionPersistence` 存储 Event Log；读模式打开时从缓存的行恢复状态 cell 并校验；实现零 I/O 的 `getStatesFromCache`。 | 回写缓存、写出时机 |
| **`session-projection-cache`** | 存储、身份、写出时机与配置；`write` 从 `getStates()` 编码行；通过 `checkpointRowsFor(data)` / `checkpointRowsForHeader(header, options)` 把身份匹配的行交给 provider。 | 投影包（无依赖）、计算、视图 |
| **`SessionProjectionRegistry`** | 只做状态 → 视图：`register` 在同一个 effect 内把状态注册到 `sessionData` 并保留 wire 部分；视图阶段按既有条件发布；`getProjections(subject, keys?)` 读 `getState` 并转成视图，`snapshot`/`snapshotData` 已弃用并转调它；`getProjectionsFromCache` 把 `getStatesFromCache` 映射为视图。 | `apply`、状态 cell、任何 checkpoint API |

### 交付的接口

- `SessionStateRegistration<K, S> extends SessionStateDefinition<K, S>` 增加可选的 `stateVersion` 与 `stateSchema`。`ctx.sessionData.register(registration)` 返回该注册的 effect disposer，同时可 await 得到 `SessionStateHandle<S>`（`stateOf`、`readerFor`、`dispose`）；同 key 的注册者共享第一个定义并计数，同 key 的 `stateVersion` 冲突同步抛出，最后一个注册者释放后的那一代冻结但仍可读，直到该 key 重新注册。注册表位于 `packages/core/session-data/src/state.ts` 的 `SessionStateRegistry`；服务以 `protected states` 暴露它，供 provider 调用 `decodeCheckpoint(rows, keys?)` 与 `restoreFromCheckpoint(data, rows)`；二者都不是公开 API。
- `ReadonlySessionData.getState(key): SessionStateEntry | undefined` 与 `getStates(keys?): SessionStateSnapshot`。`SessionStateMeta` 为 `{ seq, stateVersion: number | undefined, registered, error }`；条目或快照恰在返回结果中的某个 key 停止时以 `error` 携带抛出的值。live 的 key 在读取时推进到日志末尾；已释放的一代只提供既有 cell、不推进，带不带 key 选择都一样，对它从未折叠过的数据没有条目。数据绑定创建它的服务实例（[服务绑定](2026-12-01-session-data-service.zh.md)），所以 cell 以数据的只读视图为键，可写数据与其视图共享同一个 cell。`evaluateState` 删除。
- `SessionDataService.getStatesFromCache(header, keys?, { acceptLowerFormatVersion? })` 返回 `SessionStateSnapshot | undefined`；基类返回 `undefined`。持久化 provider 调 `ctx.get('sessionProjectionCache')?.checkpointRowsForHeader(header, options)` 并解码：key 为 live、`ver` 等于该代的 `stateVersion`、`stateSchema.parse` 通过的行会被返回；`asOfSeq` 取返回行的最低 seq；没有任何可用行则为 `undefined`。
- `SessionProjectionRegistry.getProjectionsFromCache(header, keys?, options?)` 把解码出的状态映射为视图：`values` 只含 live 的 wire key，`meta` 覆盖每个行解码成功的 live key（含 host-only），每项为 `{ seq: row.seq, stateVersion, registered: true, error: false }`。
- `SessionProjectionRegistry` 保留 `register`、`stateOf`（已弃用，只回答本注册表注册过的 key）、`getProjections`、`snapshot` 与 `snapshotData`（已弃用，转调 `getProjections`）、`summaryKeys`、`onChanged`、`onEventChanged`；`checkpoint`、`restore`、`restoreFloor`、`viewCheckpoint`、`hydrate`、已弃用的 `cachedSnapshot(session, keys?)` 与 `ProjectionCheckpoint` 类型删除。`SessionProjectionCache` 保留 `write`、`checkpointRowsFor`、`checkpointRowsForHeader`；`cachedSnapshot`、`hydratePrepared`、`coldSnapshot` 删除。

### 依赖方向与注入方向

```text
session-data              → session, zod
session-projection        → session-data, session               static inject ['sessionData']
session-store             → session-data, session               kernel definitions registered through ctx.inject(['sessionData'], …)
session-data-persisted    → session-data, session-persistence, session-store, session, session-projection-cache (peer)
session-projection-cache  → session-data, storage-domain, session   static inject ['storageDomain', 'sessionData', 'sessions']
```

没有环。Projection 单向到达 `sessionData`；缓存注入 `sessionData` 是因为 `write` 经 `getStates()` 读取；provider 只在 `open` 与 `getStatesFromCache` 内运行时 `ctx.get('sessionProjectionCache')`，不声明注入，所以 Cordis 不形成注入等待，没有缓存的组合不恢复、也不提供零 I/O 读取。七个零 I/O 消费方（`session-controller` 的 list 与 history、`workspace-files`、`session-reference`、`client-ui-forge`、`worktree`、`tool-session-list`）只依赖 `session-projection`；`session-query` 的冷观察读 `getProjections(entry.data)`，不再依赖缓存。

### 运行时路径

- **热推送。** `Store.commit` 先 append，再发布 `session/event`：`sessionData` 的监听（prepended）按注册顺序推进每个 live key，对每个首次停止的 key 警告一次 `session "<id>" state "<key>" stopped at seq <n>: <error>`；投影的监听装好 view cell，并且只在日志水位处的那个事件上，把每个 wire 单元的 `getState` 值与它上次比较的引用比较，按既有的 `Object.is` 条件发布（[发布](../../../../docs/upgrade-guide/v0.2.3-alpha.4/session-projection-publication/guide.zh.md)）。在驱动之前推进了某个 key 的读取不会吞掉帧，因为驱动比较的是自己的基线而不是 cell 的水位。
- **快照。** `getProjections(subject, keys?)` 对被选中的 live wire 单元读 `getState`，逐个经 `viewSchema.parse(view(state))` 映射，host-only 单元只记入 `meta`，并携带第一个停止的 wire 单元的 error。
- **冷打开。** `open(id, { mode: 'read' })` 构造数据后，向缓存索取五字段身份（`formatVersion/createdAt/cwd/isSeeded/inheritedEventCount`）的行，把每个 seq 不越过日志末尾的解码行装为该 key 的起点 cell，再把该 key 折叠到日志末尾以校验该行：折叠抛错则丢弃该行，该 key 首次读取时从 `init` 折叠。没有行的 key 在打开时不折叠。写模式打开不恢复。
- **零 I/O。** 消费方 → `sessionProjections.getProjectionsFromCache` → `sessionData.getStatesFromCache` → 缓存 `checkpointRowsForHeader`（四字段 lifecycle 身份；`acceptLowerFormatVersion: true` 还接受更低的 Session 格式代，更高的永远不返回，[列表身份](2026-09-19-projection-cache-listing-identity-and-cached-rows.zh.md)）→ `decodeCheckpoint` → 视图。列表行与 `list_session` 工具回退到 `getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })`。
- **写出。** `cache.write(session)`：`getStates()` → 对每个 `meta.stateVersion` 已定义的 key 编码行，停止的 key 停在它停住的 seq，已释放的一代停在冻结的 seq → `markClean` → `sessions.flush(session)` → `put`。切面先于 flush，所以存储的行永远不会跑在存储的日志前面。内核状态不带 `stateVersion`，不写出。
- **内核状态。** `SessionStore` 经 `ctx.inject(['sessionData'], …)` 注册 `requestHeader`、`requestContext`、`toolHistory`；该数据上 key 未注册时，`Session.requestHeader()`/`requestContext()` 返回 `undefined`，`toolHistory()` 抛错。
- **失败。** 抛错的转移把该 key 在该数据上停在已接受的前缀；`getState`、`getStates`、`open` 从不抛错。`SessionStateHandle.stateOf`、`ProjectionHandle.stateOf` 与 Session 访问器抛出记录的值；`getProjections`（以及已弃用的 `snapshot`/`snapshotData`）把它作为快照的 `error` 字段返回（所读 key 中第一个停止的 wire 单元），与 `meta[key].error` 并列，把停止单元当作自身失败的调用方自行重新抛出，session-query 的观察读取器就是这样做的。
- **视图完整性。** State Map 只用 `stateSchema` 与 `apply` 校验恢复的行。折叠后状态被单元 `viewSchema` 拒绝的行仍是该 key 的状态，并在映射它的读取处抛出：定义对自己状态的视图由定义自己负责，State Map 不咨询视图层。

## Relationship to existing Agent Notes

以下每条都是部分取代，保留并互相链接。

| 既有记录 | 关系 |
|---|---|
| [Session data service](2026-12-01-session-data-service.zh.md) | 把“登记、按 key 读、持久化”留给了本次变更；它预期保留的 `evaluateState` 被删除，因为仅有的生产调用方改用了 `getState`。其余决策不变。 |
| [Session 投影与命令生命周期日志](../../proposed/architecture/2026-07-27-session-projection-and-command-log.zh.md) | 单元契约（`init/apply/view`、整值规则、host 为唯一计算点、`asOfSeq`、客户端高 seq 优先）全部保留。持久缓存保留行形式 `(sessionId, key, ver, seq, val)` 与写点；行来源改为 `getStates`，冷读配方改为“`open` 恢复 + `getState` 推进”。 |
| [投影缓存只读面匹配 lifecycle 身份](2026-09-19-projection-cache-listing-identity-and-cached-rows.zh.md) | 四字段只读身份、五字段 fold 身份与客户端 `cached`/`sequenced` 的区分保留；身份判定留在缓存的两个行读取里，解码移入 State Map。 |
| [异步投影注册与保留的读者](2026-10-12-session-projection-registration-handles.zh.md) | `ProjectionHandle.stateOf/readerFor/dispose` 保留并转发到 `SessionStateHandle`；“释放后仍可读并推进”由 State Map 的代际承载。 |
| [Session 投影作为必需的读者接缝](2026-08-19-session-projection-mandatory-seam.zh.md) | 保留；注册表自己现在是带必需 `sessionData` 注入的消费方。 |
| [用摘要 key 集提供 Session 列表行](2026-10-18-session-list-summary-projections.zh.md) | `summaryKeys()` 与列表读取保留；冷行读 `sessionProjections.getProjectionsFromCache(header, keys)`。 |
| [Session 观察与投影拥有的客户端状态](2026-08-25-session-observations-and-projection-owned-client-state.zh.md) | `SessionObservation.projections` 的形式保留；冷观察读 `getProjections(entry.data)`。 |

## Alternatives considered

**单独的持久化声明 `declarePersisted({ key, stateVersion, stateSchema })`，与计算定义分开注册。** 不采用：一个 key 的计算定义与持久化形式共享一个生命周期（同一代、同一引用计数），分成两次调用会让同 key 的 `stateVersion` 冲突变成跨两张表的判定。`stateVersion/stateSchema` 是 `SessionStateRegistration` 的可选字段。

**在 `session-data` 定义“状态存储端口”接口（`get/put`），由缓存实现、SessionData 运行时解析。** 不采用：抽象层会多出一个只有一个实现的端口类型，而 provider 本来就是把数据接到存储的那一层。provider 调 `ctx.get('sessionProjectionCache')` 取身份匹配的行；解码与恢复在注册表里。

**把写出时机与配置挪到 provider。** 不采用：要改 `cordis.yml` 并写升级指南，而写点与存储 domain 本来就是缓存包的职责。只改了写出内容的来源。

**读模式数据在首次 `getState` 时懒恢复。** 不采用：这让数据对象在读路径上反查缓存，并要求 `getState` 区分“从未读过”与“没有记录”；在 `open` 恢复只发生一次、不回写、同步可见。

**保留 `coldSnapshot`，为导入把缓存的写入口放宽到 data。** 不采用：缓存只写 live Session。导入经 `sessionData.create` 与一个短暂的 Agent 创建数据，其 `session/created` 写出行（[对话导入](../feature/2026-11-11-deepseek-chat-export-import.zh.md)）。

**删除 predecessor title 回退。** 不采用：Host 重启后 fork 的 Session 的标题来自更早格式代的记录。`acceptLowerFormatVersion: true` 选项保留它，由调用方指明 `['title']`。

**在本次变更声明内核状态持久化。** 不采用：保持 checkpoint 行集与此前一致，现有 checkpoint 断言不动；留作后续。

**只为当前已注册的 key 写出已释放单元的 checkpoint 行。** 不采用：插件卸载后的写出仍保留该单元的最后状态，由缓存与注册表的测试固定。State Map 保留已释放的一代与其 `stateVersion`；`getStates` 以 `registered: false` 与冻结的 seq 报告它。

**拒绝折叠后状态不过 `viewSchema` 的恢复行，从 `init` 重算。** 不采用：State Map 得去咨询它本该不知道的视图层，而视图失败会被静默重算掩盖。该行保留，映射它的读取抛错。

**保留注册表上已弃用的 `cachedSnapshot(session, keys?)`。** 不采用：它的契约是“只看已物化的 cell、绝不折叠”，需要窥视注册表不再持有的 cell；为一个已弃用的读取给 State Map 加窥视 API 不值得，改成折叠又与契约矛盾。

**Projection 继续自己跑 `apply`，SessionData 只持久化。** 不采用：状态会在两层各算一次，provider 仍依赖投影层，内核状态也无法与投影单元共享同一套登记、推进与持久化。

**保留 `evaluateState` 作为“不属于任何登记域”的读法。** 不采用：它仅有的生产调用方改用了 `getState`；第二条按对象为键的计算路径会让“状态归 SessionData”出现例外。

## Consequences

- 投影单元与内核状态走同一条登记、推进与持久化路径；写出记录的 key 集合是每个带 `stateVersion` 的 `sessionData` 注册，今天等于投影单元集合，将来按设计可以超出它。
- 挂载 `@deepseek-ai/dsh-session-projection` 的组合要先有 `sessionData` provider；每个测试 harness 都挂载一个，[升级指南](../../../../docs/upgrade-guide/v0.2.3-alpha.4/session-state-map/guide.zh.md)列出被删除的门面。
- 缓存包不再依赖投影包，`session-data-persisted` 以 peer 依赖缓存包；长日志的冷读在行恢复时不付整段折叠，`session-query` 的冷观察只走一条路径。
- 内核转移抛错只停该 key；其它 key（含投影单元）继续推进。警告文案把 `projection` 改为 `state`。
- 本次变更之外的后续：内核状态持久化（三个内核注册带 `stateVersion/stateSchema`）、写模式打开时恢复、重命名缓存包、删除已弃用的 `snapshot`/`snapshotData` 与 `stateOf(session, key)`、改写 `eventAt/snapshotEvents` 上的过渡标记。
