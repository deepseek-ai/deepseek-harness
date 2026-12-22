---
description: "Session data layer for package authors: the read-only and writable views of one Session's header, inherited cut, and event log, the State Map of registered states folded over that log, fork at an inclusive event, and the abstract ctx.sessionData service that creates and opens the data."
kind: "package-library"
---

# @deepseek-ai/dsh-session-data

English | [中文](README.zh.md)

## Summary

`dsh-session-data` defines what a Session is built from: `ReadonlySessionData` and `SessionData` carry one Session's header, inherited cut, and event log, plus the write handle that stores appended events. Any data reads the states registered on its service, folded incrementally over its own log, and forks child data at an inclusive event. `SessionDataService` is the abstract `ctx.sessionData` service whose provider creates and opens data. The package is a library with no plugin row; it also augments the `Session` interface with `readonlyView` and the `SessionStore` interface with `prepare`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to use it

Reach for this package when code implements Session storage or reads Session data directly. The [Session Store](../session-store/README.md) builds its `Session` and `SessionStore` on it, AgentLoop creates and resumes Sessions through `ctx.sessionData`, Session Query observes cold sessions through read-only data, and the Session Controller forks through `SessionData.fork`. Applications mount a provider plugin such as [`dsh-session-data-persisted`](../../session/session-data-persisted/README.md); this package itself registers nothing.

### Entry point

```ts
import { ArraySessionData, SessionDataService, SESSION_DATA_READONLY } from '@deepseek-ai/dsh-session-data'
import type { ReadonlySessionData, SessionData, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'
```

`ctx.sessionData.create(id, meta?, options?)` builds and validates a new Session's header and seed; `create(header, options?)` accepts a complete header instead and returns writable `SessionData` that no Session has been built from yet. `ctx.sessionData.open(id, { mode: 'write' })` returns writable data for a stored Session resumed for writing; `open(id, { mode: 'read' })` returns a `ReadonlySessionData` snapshot whose `persistedEventCount` counts only stored events.

Pass `signal` to `create` or `fork` to cancel while waiting for writable data. The service forwards the signal to storage. If cancellation wins, the call rejects without waiting for storage. The service closes any writer that arrives later and logs a warning if closing fails. The ID may remain in use until the writer closes. Cancellation preserves any data already committed.

After a successful call, close the data yourself or pass it to [`ctx.agents.createFromData(data, { signal })`](../agent/README.md#use-this-package). Calling this method transfers ownership immediately, even if Agent startup fails.

### Read-only and writable data

`ReadonlySessionData` exposes `header`, `inheritedEventCount`, `seq`, `isEmpty`, the optional `persistedEventCount`, `readEvents(from?, to?)`, `eventAt(seq)`, `snapshotEvents(from?, to?)`, `getState(key)`, `getStates(keys?)`, and `fork(childId, options)`. `eventAt` and `snapshotEvents` are synchronous transitional reads; new code uses `readEvents`. `SessionData` adds `append(events)`, `flush()`, `close()`, and `readonlyView()`, and owns its write handle until `close()`; a read-only instance rejects `append` with `HarnessError` code `SESSION_DATA_READONLY`. A writable instance returns one cached forwarding read-only view from `readonlyView()`, a read-only instance returns itself, and views stay readable after the data closes; `Session.readonlyView()`, added by module augmentation, returns that same view.

<a id="register-and-read-state"></a>

### Register and read state

A `SessionStateDefinition` is a key, the state of the empty log, and a pure transition. `ctx.sessionData.register(registration)` installs it on the calling context's fiber and returns the registration's effect disposer, which also awaits to a `SessionStateHandle` (`stateOf(subject)`, `readerFor(subject)`, `dispose()`); a `SessionStateRegistration` may add `stateVersion` and `stateSchema`, the persisted form the projection cache stores and a read open restores; the two come together, and `stateVersion` is a non-negative integer, or `register` throws synchronously. The service holds the State Map: one cell per registered key and data view, advanced by a prepended `session/event` listener and by reads. `data.getState(key)` returns `{ value, meta, error? }` at the log end; `getStates(keys?)` reads several keys as one `SessionStateSnapshot` with `asOfSeq`. `meta` carries `seq`, `stateVersion`, `registered`, and `error`: a transition that throws stops its key at the accepted prefix for that data, reports the thrown value as `error`, and folds nothing more, while other keys keep advancing. Registrants sharing a key share the first definition; the last release keeps the generation's cells readable with `registered: false` until the key registers again from `init`.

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

`apply` should return `state` itself for events that do not change it. The returned state is shared by reference and is not frozen; do not mutate it. The Session Store registers its kernel definitions (`requestHeaderStateDefinition`, `requestContextStateDefinition`, `toolHistoryStateDefinition`) on `sessionData`, and its `Session.requestHeader()`, `Session.requestContext()`, and `Session.toolHistory()` read them by key. A provider's `getStatesFromCache(header, keys?, options?)` decodes the stored rows for a header, running no transition and opening no log (`options.acceptLowerFormatVersion: true` also accepts a record written under a lower Session format version); the base service serves nothing.

### Fork child data

`fork(childId, { at, meta?, signal? })` creates writable child data through the `sessionData` service of the data's context. The child log inherits events `[0..at]`, marks the inherited cut, and closes a turn left open at `at` with forked results; the backend commits the complete child log at creation. The child header inherits the source `cwd` unless `meta.cwd` overrides it; other header fields come only from `meta`. The shared parent prefix ends at `at + 1`, the child's `inheritedEventCount`; a cut at or beyond `persistedEventCount` is not stored and is rejected with `SessionForkError` code `INVALID_BOUNDARY`.

### Errors

| Code | Raised when |
|---|---|
| `SESSION_DATA_CORRUPT` | A read open finds a stored log that fails Session validation; `cause` carries the validation error |
| `SESSION_DATA_READONLY` | `append` is called on read-only data |
| `SESSION_DATA_SERVICE_UNAVAILABLE` | `create` or `open` is called on a `sessionData` service instance that has expired with its plugin, or the core array data rejects `fork`, which it does not implement |

A stored Session that is absent, or a missing persistence backend, surfaces `SessionPersistenceNotFoundError` from `dsh-session-persistence` through the provider. Forking at an event the data does not contain raises `SessionForkError` with code `INVALID_BOUNDARY` from `dsh-session`.

### Module augmentation

Loading the package root augments the definitions that `dsh-session` declares: `Session.readonlyView(): ReadonlySessionData` and `SessionStore.prepare(data, options): Session`. `prepare` constructs synchronously without taking ownership, flushing, entering, or announcing; its caller flushes the data and runs the lifecycle. It takes the shared `SessionConstructionOptions` `{ mode: 'create' | 'restore' }`. `Session.fromData(data, options)` is the static class constructor over the same data and mode. A program that calls these members must import this package and declare the dependency; importing only types from `dsh-session` does not expose them.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/data.ts`](src/data.ts) | Data interfaces, the State Map types, `SessionDataService` with `register`/`getState`/`getStates`, `Context.sessionData`, error codes, and `buildForkCreation` |
| [`src/state.ts`](src/state.ts) | `SessionStateRegistry`: the registration table, per-view cells, the event advance, keyed reads, and checkpoint row decoding and restore |
| [`src/data-array.ts`](src/data-array.ts) | `ReadonlyArraySessionData`, `ArraySessionData`, the forwarding read-only view, and `appendInheritedSeedMarker` |
| [`src/augment.ts`](src/augment.ts) | The module augmentation of `SessionStore` with `prepare` |
| [`src/augment-session.ts`](src/augment-session.ts) | The module augmentation of `Session` with `readonlyView` |

`ReadonlyArraySessionData` holds all array behavior; the `writable` flag alone separates it from `SessionData`'s array implementation `ArraySessionData`. Its constructor takes the `sessionData` service the data binds for its lifetime, the service that creates it; providers extending the class reach it through the protected `service` getter, and a service mounted later never adopts the data. A `SessionDataService` instance expires when its plugin unloads or restarts: `create` and a provider's `open` first call the protected `assertLive(id)`, which rejects with `SESSION_DATA_SERVICE_UNAVAILABLE` once the instance expired, before any storage access, so an expired instance stores nothing and construction has no fallible step after storage was written. `fork` on service-backed data enters through the bound service's `create` and therefore binds the child to that same service, or is refused once the service expired. `getState` and `getStates` forward to the bound service, whose `SessionStateRegistry` keys every cell by the data's read-only view and advances it to the log end on read. The data of a `Session` keeps its own event array beside the surface log the class already holds; every append commits to both. `buildForkCreation` computes the seeded child header, `buildForkSeed` log, and parent source bounds that a provider's `fork` passes to `create`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`dsh-session`](../session/README.md) — the event, header, and interface definitions the data carries.
- [`dsh-session-store`](../session-store/README.md) — `Session` and `ctx.sessions`, built on this data, and the three kernel state definitions it registers.
- [`dsh-session-data-persisted`](../../session/session-data-persisted/README.md) — the provider that stores events through the mounted persistence backend.
- [Sessions subsystem](../../../docs/subsystems/session.md#session-data) — the data section of the Session reference.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **A cell belongs to one data view.** New data over the same log starts from `init` again; a Session, its data, and the data's read-only view share one cell per key.
- **Returned states are not frozen.** `getState` and handle reads return the state by reference, and freezing is left to the reader that exposes it; `Session.requestHeader()` and `Session.requestContext()` deep-freeze each new state. Deep-freezing every intermediate state would cost more than most definitions need.
- **Array data cannot fork or open.** `fork` on array data rejects with `SESSION_DATA_SERVICE_UNAVAILABLE` because the class does not create children through its service; opening stored data is the provider's job.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
