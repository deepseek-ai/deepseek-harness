---
kind: upgrade-guide
description: "Registered Session state moves from the projection registry into `ctx.sessionData`; `evaluateState`, the projection checkpoint methods, and the projection-cache read facades are removed."
---

# Session state is registered and read through `ctx.sessionData`

English | [中文](guide.zh.md)

## Change

`ctx.sessionData` now holds the State Map beside the Event Log. `register({ key, init, apply, stateVersion?, stateSchema? })` returns the registration's effect disposer, also awaitable to a `SessionStateHandle` (`stateOf`, `readerFor`, `dispose`). The service advances every registered state on each committed event and warns once per failed key with `state "<key>" stopped at seq <n>` (was `projection "<key>"`). `data.getState(key)` returns `{ value, meta, error? } | undefined` and `getStates(keys?)` returns `{ asOfSeq, states, meta, error? }`; `meta` carries `seq`, `stateVersion`, `registered`, and `error`. A released key stays readable at its frozen `seq` with `registered: false` until re-registered; `evaluateState` is removed.

`SessionProjectionRegistry` injects `sessionData` and does not activate without a provider; `register(definition)` registers the state on `ctx.sessionData` inside the same effect. Its `checkpoint`, `restore`, `restoreFloor`, `viewCheckpoint`, `hydrate`, and deprecated `cachedSnapshot` methods and the `ProjectionCheckpoint` and `ProjectionCheckpointRow` types are removed. `getProjections(subject, keys?)` is the hot read; `snapshot` and `snapshotData` are deprecated and forward to it. `getProjectionsFromCache(header, keys?, { acceptLowerFormatVersion? })` is the zero-I/O read (a `checkSchemaVersion` field is ignored: only the current format is accepted): it views the states `ctx.sessionData.getStatesFromCache(header, keys?, options?)` decodes from stored rows; `meta` covers every decoded key. A row the State Map accepts (matching `stateVersion` and `stateSchema`, folded to the log end) is not checked against `viewSchema`: a rejecting view throws on read.

`SessionProjectionCache` injects `['storageDomain', 'sessionData', 'sessions']`, writes rows from `getStates()`, and serves identity-checked rows through `checkpointRowsFor(data)` and `checkpointRowsForHeader(header, options?)`; its read facades are removed. `PersistedSessionDataService` restores the rows on a read open, implements `getStatesFromCache`, and declares `@deepseek-ai/dsh-session-projection-cache` as a peer.

The Session Store registers its kernel states on `sessionData`. For a Session created after the Store unloaded, `requestHeader()` and `requestContext()` return `undefined` and `toolHistory()` throws `SESSION_STATE_UNREGISTERED`.

Affected: callers of `evaluateState` or a removed method, compositions mounting the registry without a provider, and cache test doubles.

## Migration

1. Mount a `sessionData` provider before `@deepseek-ai/dsh-session-projection` in every `cordis.yml`, patch, or test harness; the shipped bundles already do. With `ctx.plugin`, load `PersistedSessionDataService` or the testkit's `MemorySessionDataService` first.
2. Replace `data.evaluateState(definition)` with `await ctx.sessionData.register(definition)` once, then `handle.stateOf(session)`, or `data.getState(definition.key)?.value`.
3. Replace `sessionProjections.checkpoint(session)` with `session.readonlyView().getStates()` and encode `{ ver: meta.stateVersion, seq: meta.seq, val }` per key with a `meta.stateVersion`; the testkit's `checkpointRowsOf` and `restoreCheckpoint` do this.
4. Replace `cache.cachedSnapshot(header, keys, options)` with `sessionProjections.getProjectionsFromCache(header, keys, options)`, and a cache double with `vi.spyOn(ctx.sessionProjections, 'getProjectionsFromCache')`.
5. Replace `cache.hydratePrepared(data, events)`, `registry.hydrate(...)`, and the deprecated `snapshot`/`snapshotData` with `sessionProjections.getProjections(subject, keys?)`; a read-mode `ctx.sessionData.open` already restored the stored rows. Replace `cache.coldSnapshot(header, cut, events)` with `ctx.sessionData.open(id, { mode: 'read' })` and `getProjections(data)`, which changes no stored log; to write a checkpoint instead, open with `mode: 'write'`, `Session.fromData(data, { mode: 'restore' })`, `data.flush()`, `cache.write(session)`, `data.close()`, which stores the resume marker.
6. Confirm with `pnpm run typecheck` and the plugin tests.
