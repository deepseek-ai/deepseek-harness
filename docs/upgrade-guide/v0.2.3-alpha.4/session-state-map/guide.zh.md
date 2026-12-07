---
kind: upgrade-guide
description: "注册的 Session 状态从投影注册表迁入 `ctx.sessionData`；`evaluateState`、投影的 checkpoint 方法与投影缓存的读取门面被删除。"
---

# Session 状态经 `ctx.sessionData` 注册与读取

[English](guide.md) | 中文

## 变更

`SessionDataService`（`ctx.sessionData`）现在在 Event Log 之外持有 State Map。`ctx.sessionData.register({ key, init, apply, stateVersion?, stateSchema? })` 注册一个状态定义，返回该注册的 effect disposer，它同时可 await 得到 `SessionStateHandle`（`stateOf`、`readerFor`、`dispose`）。服务在每个已提交事件上推进所有已注册状态，并对每个失败的 key 警告一次 `state "<key>" stopped at seq <n>`（此前为 `projection "<key>"`）。`ReadonlySessionData.getState(key)` 返回 `{ value, meta, error? } | undefined`，`getStates(keys?)` 返回 `{ asOfSeq, states, meta, error? }`；`meta[key]` 含 `seq`、`stateVersion`、`registered` 与 `error`。已释放的 key 在它冻结的 `seq` 上仍可读，`registered: false`，直到它重新注册；`evaluateState` 被删除。

`SessionProjectionRegistry` 注入 `sessionData`，没有 provider 时不会激活；`register(definition)` 在同一个 effect 内把状态注册到 `ctx.sessionData`，自身只保留 view、推送与 snapshot。它的 `checkpoint`、`restore`、`restoreFloor`、`viewCheckpoint`、`hydrate` 与已弃用的 `cachedSnapshot` 方法以及 `ProjectionCheckpoint`、`ProjectionCheckpointRow` 类型被删除。`getProjections(subject, keys?)` 是热读；`snapshot` 与 `snapshotData` 已弃用并转调它。`getProjectionsFromCache(header, keys?, { acceptLowerFormatVersion? })` 是零 I/O 读取（`checkSchemaVersion` 字段会被忽略：只接受当前格式）：它把 `ctx.sessionData.getStatesFromCache(header, keys?, options?)` 从存储行解码出的状态映射为 view；其 `meta` 覆盖每个已解码的 key，含 host-only key。State Map 接受的存储行（`stateVersion` 与 `stateSchema` 匹配、折叠到日志末尾）不再用该单元的 `viewSchema` 检查：拒绝它的 view 在读取时抛出。

`SessionProjectionCache` 注入 `['storageDomain', 'sessionData', 'sessions']`，从 `getStates()` 写出行，并通过 `checkpointRowsFor(data)` 与 `checkpointRowsForHeader(header, options?)` 提供身份匹配后的行；它的读取门面被删除。`PersistedSessionDataService` 以读模式打开时把这些行恢复进 State Map，实现 `getStatesFromCache`，并把 `@deepseek-ai/dsh-session-projection-cache` 声明为 peer。

Session Store 把内核状态注册到 `sessionData`。对 Store 卸载后创建的 Session，`Session.requestHeader()` 与 `requestContext()` 返回 `undefined`，`toolHistory()` 抛出 `session "<id>" has no registered "toolHistory" state`。

受影响方：调用 `evaluateState` 或被删除方法的调用方、在没有 provider 时挂载注册表的组合，以及缓存测试替身。

## 迁移

1. 在每个 `cordis.yml`、patch 或测试 harness 中，把 `sessionData` provider 挂载在 `@deepseek-ai/dsh-session-projection` 之前；随发行的 bundle 已经如此。用 `ctx.plugin` 时先加载 `PersistedSessionDataService` 或 testkit 的 `MemorySessionDataService`。
2. 把 `data.evaluateState(definition)` 改为一次 `await ctx.sessionData.register(definition)`，之后用 `handle.stateOf(session)`，或读 `data.getState(definition.key)?.value`。
3. 把 `sessionProjections.checkpoint(session)` 改为 `session.readonlyView().getStates()`，并对每个 `meta.stateVersion` 已定义的 key 编码 `{ ver: meta.stateVersion, seq: meta.seq, val }`；testkit 的 `checkpointRowsOf(ctx, subject)` 与 `restoreCheckpoint(ctx, rows, log)` 为等价测试做了这件事。
4. 把 `cache.cachedSnapshot(header, keys, options)` 改为 `sessionProjections.getProjectionsFromCache(header, keys, options)`，把 `sessionProjectionCache` 替身改为 `vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache')`。
5. 把 `cache.hydratePrepared(data, events)`、`registry.hydrate(...)` 与已弃用的 `snapshot`/`snapshotData` 改为 `sessionProjections.getProjections(subject, keys?)`；读模式的 `ctx.sessionData.open` 已恢复存储行。只需冷读存储投影时，把 `cache.coldSnapshot(header, cut, events)` 改为 `ctx.sessionData.open(id, { mode: 'read' })` 加 `getProjections(data)`，不改动存储日志；只有要写出 checkpoint 时才以 `mode: 'write'` 打开、`Session.fromData(data, { mode: 'restore' })`、`data.flush()`、`cache.write(session)`、`data.close()`，这会落盘恢复标记与可能的轮次闭合事件。
6. 用 `pnpm run typecheck` 与插件测试确认。
