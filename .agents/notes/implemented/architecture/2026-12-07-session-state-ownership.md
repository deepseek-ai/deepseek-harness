# Agent Note: Session state ownership: SessionData owns the Event Log and the State Map, Projection only produces views

Status: implemented

English | [中文](2026-12-07-session-state-ownership.zh.md)

## Problem

After the [session data service](2026-12-01-session-data-service.md) landed, a Session's data was a service (`ctx.sessionData`) plus a data object (`ReadonlySessionData` / `SessionData`), but state derived from the log was computed and held in three places that knew nothing of each other:

- **The data layer had only a local fold.** `ReadonlySessionData.evaluateState(definition)` folded whatever definition it was handed, keyed by the definition object. It neither registered, nor advanced on events, nor persisted, and it could not read by key; its only production callers were the Session Store's three kernel reads (`requestHeader`, `requestContext`, `toolHistory`).
- **The projection registry did three jobs at once.** `SessionProjectionRegistry` held every unit's state cell, ran `apply` itself on every `session/event`, converted state into wire views and gated the push, and carried the whole checkpoint persistence API (`checkpoint`, `restoreFloor`, `viewCheckpoint`, `restore`, `hydrate`). State ownership, view ownership, and persistence ownership were mixed in one class.
- **The projection cache depended on the projection registry.** `SessionProjectionCache` injected `sessionProjections`; write-out went through `sessionProjections.checkpoint(session)`, and cold reads went through `viewCheckpoint`, `hydrate`, and `restore`. The storage layer depended on the computation layer the wrong way round, and the persisted form of state (`stateVersion`/`stateSchema`) was declared on the projection definition rather than in the data layer.
- **The cold read path had four entry points.** `cachedSnapshot`, `hydratePrepared`, `coldSnapshot`, and the registry's own `hydrate`; seven zero-I/O consumers each called the cache, and cold observation in `session-query` took one of two branches depending on whether the cache was mounted.
- **Kernel state could not be persisted.** The three kernel definitions were only folded lazily by `evaluateState`, registered with no registry, and had no rows in the checkpoint; the [session data service](2026-12-01-session-data-service.md) explicitly left "registration, reading by key, persistence" to this change.

The underlying gap is ownership: state is part of the data, so its computation, advancement, and persisted form follow the data object, not whichever view layer consumes it.

## Decision

`SessionDataService` holds the State Map beside the Event Log; `session-projection` maps state to views and publishes; `session-projection-cache` is storage, identity, and write timing; the persisted provider connects the two at `open` and in the zero-I/O read.

| Layer | Owns | Does not own |
|---|---|---|
| **`SessionDataService`** (`@deepseek-ai/dsh-session-data`) | A Session's data content: Event Log + State Map. A state definition has `key/init/apply`; the registration object may carry `stateVersion/stateSchema`, the persisted form. A prepended `session/event` listener advances every live registration; reads serve value and meta by key. | views, the storage medium, write timing |
| **`session-data-persisted`** (provider) | Stores the Event Log through `sessionPersistence`; a read open restores state cells from the cache's rows and validates them; implements the zero-I/O `getStatesFromCache`. | writing back to the cache, write timing |
| **`session-projection-cache`** | Storage, identity, write timing, and configuration; `write` encodes rows from `getStates()`; hands the provider identity-matched rows through `checkpointRowsFor(data)` / `checkpointRowsForHeader(header, options)`. | the projection package (no dependency), computation, views |
| **`SessionProjectionRegistry`** | State → view only: `register` registers the state on `sessionData` inside the same effect and keeps the wire part; the view pass publishes under the existing gating; `getProjections(subject, keys?)` reads `getState` and converts to views; `snapshot`/`snapshotData` are deprecated and forward to it; `getProjectionsFromCache` views `getStatesFromCache`. | `apply`, state cells, any checkpoint API |

### Shipped interfaces

- `SessionStateRegistration<K, S> extends SessionStateDefinition<K, S>` adds optional `stateVersion` and `stateSchema`. `ctx.sessionData.register(registration)` returns the registration's effect disposer, also awaitable to a `SessionStateHandle<S>` (`stateOf`, `readerFor`, `dispose`); registrants sharing a key share the first definition and are counted, a same-key `stateVersion` conflict throws synchronously, and the generation whose last registrant released stays readable, frozen, until the key registers again. The registry lives in `packages/core/session-data/src/state.ts` as `SessionStateRegistry`; the service exposes it as `protected states` so a provider calls `decodeCheckpoint(rows, keys?)` and `restoreFromCheckpoint(data, rows)`; neither is public API.
- `ReadonlySessionData.getState(key): SessionStateEntry | undefined` and `getStates(keys?): SessionStateSnapshot`. `SessionStateMeta` is `{ seq, stateVersion: number | undefined, registered, error }`; an entry or snapshot carries the thrown value as `error` exactly when a served key stopped. A live key advances to the log end on read; a released generation serves its existing cell without advancing, with or without a key selection, and has no entry for data it never folded. Data binds the service instance that created it ([service binding](2026-12-01-session-data-service.md)), so cells are keyed by the data's read-only view and shared by the writable data and its view. `evaluateState` is deleted.
- `SessionDataService.getStatesFromCache(header, keys?, { acceptLowerFormatVersion? })` returns `SessionStateSnapshot | undefined`; the base returns `undefined`. The persisted provider asks `ctx.get('sessionProjectionCache')?.checkpointRowsForHeader(header, options)` and decodes: a row is served when its key is live, `ver` equals the generation's `stateVersion`, and `stateSchema.parse` passes; `asOfSeq` is the lowest served seq; no served row means `undefined`.
- `SessionProjectionRegistry.getProjectionsFromCache(header, keys?, options?)` views the decoded states: `values` holds the live wire keys, `meta` every live key whose row decoded, host-only keys included, each `{ seq: row.seq, stateVersion, registered: true, error: false }`.
- The `SessionProjectionRegistry` keeps `register`, `stateOf` (deprecated, answering only for keys this registry registered), `getProjections`, `snapshot` and `snapshotData` (deprecated, forwarding to `getProjections`), `summaryKeys`, `onChanged`, `onEventChanged`; `checkpoint`, `restore`, `restoreFloor`, `viewCheckpoint`, `hydrate`, the deprecated `cachedSnapshot(session, keys?)`, and the `ProjectionCheckpoint` types are deleted. `SessionProjectionCache` keeps `write`, `checkpointRowsFor`, `checkpointRowsForHeader`; `cachedSnapshot`, `hydratePrepared`, and `coldSnapshot` are deleted.

### Dependency and injection direction

```text
session-data              → session, zod
session-projection        → session-data, session               static inject ['sessionData']
session-store             → session-data, session               kernel definitions registered through ctx.inject(['sessionData'], …)
session-data-persisted    → session-data, session-persistence, session-store, session, session-projection-cache (peer)
session-projection-cache  → session-data, storage-domain, session   static inject ['storageDomain', 'sessionData', 'sessions']
```

There is no cycle. Projection reaches `sessionData` one way; the cache injects `sessionData` because `write` reads through `getStates()`; the provider reaches the cache only through `ctx.get('sessionProjectionCache')` at runtime inside `open` and `getStatesFromCache`, declaring no injection, so Cordis forms no injection wait and a composition without the cache restores nothing and serves no zero-I/O read. The seven zero-I/O consumers (`session-controller` list and history, `workspace-files`, `session-reference`, `client-ui-forge`, `worktree`, `tool-session-list`) depend on `session-projection` only; `session-query`'s cold observation reads `getProjections(entry.data)` and depends on the cache no more.

### Runtime paths

- **Hot push.** `Store.commit` appends, then publishes `session/event`: the `sessionData` listener (prepended) advances every live key in registration order and warns once per key that stops, `session "<id>" state "<key>" stopped at seq <n>: <error>`; the projection listener installs the view cell and, on the event at the log watermark only, compares each wire unit's `getState` value with the reference it last compared and publishes under the existing `Object.is` gating ([publication](../../../../docs/upgrade-guide/v0.2.3-alpha.4/session-projection-publication/guide.md)). A read that advanced a key before the drive never suppresses a frame, because the drive compares against its own baseline, not the cell's watermark.
- **Snapshot.** `getProjections(subject, keys?)` reads `getState` for the selected live wire units, views each through `viewSchema.parse(view(state))`, reports host-only units in `meta`, and carries the first stopped wire unit's error.
- **Cold open.** `open(id, { mode: 'read' })` builds the data, asks the cache for the rows of the five-field identity (`formatVersion/createdAt/cwd/isSeeded/inheritedEventCount`), installs each decoded row whose seq does not pass the log end as the key's starting cell, and folds that key to the log end to validate the row: a fold that throws drops the row and the key folds from `init` on its first read. Keys without a row are not folded at open. A write open restores nothing.
- **Zero-I/O.** consumer → `sessionProjections.getProjectionsFromCache` → `sessionData.getStatesFromCache` → cache `checkpointRowsForHeader` (four-field lifecycle identity; `acceptLowerFormatVersion: true` also accepts a lower Session format generation and a higher one is never served, [listing identity](2026-09-19-projection-cache-listing-identity-and-cached-rows.md)) → `decodeCheckpoint` → views. The list rows and the `list_session` tool fall back to `getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })`.
- **Write-out.** `cache.write(session)`: `getStates()` → rows for every key whose `meta.stateVersion` is defined, a stopped key at the seq it stopped at and a released generation at its frozen seq → `markClean` → `sessions.flush(session)` → `put`. The cut precedes the flush so a stored row never runs ahead of the stored log. Kernel state carries no `stateVersion` and is not written.
- **Kernel state.** `SessionStore` registers `requestHeader`, `requestContext`, and `toolHistory` through `ctx.inject(['sessionData'], …)`; `Session.requestHeader()`/`requestContext()` return `undefined` and `toolHistory()` throws when the key is not registered for the data.
- **Failures.** A transition that throws stops its key for that data at the accepted prefix; `getState`, `getStates`, and `open` never throw. `SessionStateHandle.stateOf`, `ProjectionHandle.stateOf`, and the Session accessors throw the recorded value; `getProjections` (and the deprecated `snapshot`/`snapshotData`) returns it as the snapshot's `error` field (the first stopped wire unit among the read keys) beside `meta[key].error`, and a caller that treats a stopped unit as its own failure rethrows it, as the session-query observation reader does.
- **View integrity.** The State Map validates a restored row by `stateSchema` and `apply` only. A row whose folded state the unit's `viewSchema` rejects stays the key's state and throws from the read that views it: a definition's view of its own state is the definition's responsibility, and the map does not consult the view layer.

## Relationship to existing Agent Notes

Every record below is a partial supersession, kept and cross-linked.

| Existing record | Relationship |
|---|---|
| [Session data service](2026-12-01-session-data-service.md) | Left "registration, reading by key, persistence" to this change, which is it; `evaluateState`, which it expected to survive, is deleted because its only production callers switched to `getState`. Its other decisions stand. |
| [Session projections and command lifecycle logging](../../proposed/architecture/2026-07-27-session-projection-and-command-log.md) | The unit contract (`init/apply/view`, whole-value rule, host as the single computation site, `asOfSeq`, higher-seq-wins on the client) is kept. The persistent cache keeps its row form `(sessionId, key, ver, seq, val)` and write points; the row source is `getStates`, and the cold-read recipe is "`open` restore + `getState` advancement". |
| [Projection cache read-only face matches the lifecycle identity](2026-09-19-projection-cache-listing-identity-and-cached-rows.md) | The four-field read-only identity, the five-field fold identity, and the client's `cached`/`sequenced` distinction are kept; the identity decision stays in the cache's two row reads, decoding moves to the State Map. |
| [Asynchronous projection registration and retained readers](2026-10-12-session-projection-registration-handles.md) | `ProjectionHandle.stateOf/readerFor/dispose` are kept and forward to `SessionStateHandle`; "readable and advancing after release" is carried by the State Map's generations. |
| [Session projections as a required reader seam](2026-08-19-session-projection-mandatory-seam.md) | Kept; the registry itself is now a consumer with a required `sessionData` injection. |
| [Serve Session-list rows from a summary key set](2026-10-18-session-list-summary-projections.md) | `summaryKeys()` and the list read are kept; cold rows read `sessionProjections.getProjectionsFromCache(header, keys)`. |
| [Session observations and projection-owned client state](2026-08-25-session-observations-and-projection-owned-client-state.md) | The form of `SessionObservation.projections` is kept; cold observation reads `getProjections(entry.data)`. |

## Alternatives considered

**A separate persistence declaration `declarePersisted({ key, stateVersion, stateSchema })`, registered apart from the computation definition.** Not adopted: a key's computation definition and persisted form share one lifecycle (same generation, same refcount), and two calls make the same-key `stateVersion` conflict a decision across two tables. `stateVersion/stateSchema` are optional fields of `SessionStateRegistration`.

**A "state storage port" interface (`get/put`) in `session-data`, implemented by the cache and resolved by SessionData at runtime.** Not adopted: the abstract layer would gain a port type with exactly one implementation, while the provider is already the layer that connects data to storage. The provider calls `ctx.get('sessionProjectionCache')` for identity-matched rows; decoding and restore live in the registry.

**Move write timing and configuration to the provider.** Not adopted: it changes `cordis.yml` and needs an upgrade guide, and the write points and the storage domain are the cache package's responsibility. Only the written content's source changed.

**Lazy restore of read-mode data on the first `getState`.** Not adopted: it makes the data object look up the cache on the read path and requires `getState` to distinguish "never read" from "no record"; restoring at `open` happens once, writes nothing back, and is synchronous.

**Keep `coldSnapshot` and widen the cache's write entry to a data for the importer.** Not adopted: the cache writes live Sessions only. The importer creates the data through `sessionData.create` and a short-lived Agent whose `session/created` writes the rows ([chat import](../feature/2026-11-11-deepseek-chat-export-import.md)).

**Delete the predecessor-title fallback.** Not adopted: after a Host restart a forked Session's title comes from a record of an earlier format generation. The `acceptLowerFormatVersion: true` option keeps it, and the caller names `['title']`.

**Declare kernel state persistence in this change.** Not adopted: keeping the checkpoint row set identical to the previous one keeps the existing checkpoint assertions; it is a follow-up.

**Write checkpoint rows for released units only for currently registered keys.** Not adopted: a write-out after a plugin unload keeps that unit's last state, pinned by the cache and registry specs. The State Map retains the released generation and its `stateVersion`; `getStates` reports it with `registered: false` and the frozen seq.

**Reject a restored row whose folded state fails the `viewSchema`, refolding from `init`.** Not adopted: the State Map would have to consult the view layer it is supposed to be unaware of, and a view failure would be hidden by a silent refold. The row is kept and the view read throws.

**Keep the deprecated `cachedSnapshot(session, keys?)` on the registry.** Not adopted: its contract was "serve only materialized cells, never fold", which needs a peek into cells the registry no longer holds; adding a peek API to the State Map for a deprecated read was not worth it, and folding would contradict the contract.

**Projection keeps running `apply` itself, SessionData only persists.** Not adopted: state would be computed once in each layer, the provider would still depend on the projection layer, and kernel state could not share one registration, advancement, and persistence with projection units.

**Keep `evaluateState` as the read that belongs to no registered domain.** Not adopted: its only production callers switched to `getState`; a second computation path keyed by object would make "state belongs to SessionData" an exception.

## Consequences

- One registration, advancement, and persistence path serves projection units and kernel state alike; the written record's key set is every `sessionData` registration with a `stateVersion`, which equals the projection unit set today and may exceed it later by design.
- A composition that mounts `@deepseek-ai/dsh-session-projection` needs a `sessionData` provider first; every test harness mounts one, and the [upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.4/session-state-map/guide.md) names the removed facades.
- The cache package no longer depends on the projection package, and `session-data-persisted` depends on the cache package as a peer; a cold read of a long log pays no full fold when its rows restore, and cold observation in `session-query` reads one path.
- A kernel transition that throws stops that key alone; the other keys, projection units included, keep advancing. The warn text names `state` where it named `projection`.
- Follow-ups outside this change: persisted kernel state (`stateVersion/stateSchema` on the three kernel registrations), restoring on a write open, renaming the cache package, deleting the deprecated `snapshot`/`snapshotData` and the deprecated `stateOf(session, key)`, and rewriting the transitional markers on `eventAt/snapshotEvents`.
