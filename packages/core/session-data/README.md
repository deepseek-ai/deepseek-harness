---
description: "Session data layer for package authors: the read-only and writable views of one Session's header, inherited cut, and event log, incremental state evaluation over that log, fork at an inclusive event, and the abstract ctx.sessionData service that creates and opens the data."
kind: "package-library"
---

# @deepseek-ai/dsh-session-data

English | [中文](README.zh.md)

## Summary

`dsh-session-data` defines what a Session is built from: `ReadonlySessionData` and `SessionData` carry one Session's header, inherited cut, and event log, plus the write handle that stores appended events. Any data evaluates a state definition over its own log incrementally and forks child data at an inclusive event. `SessionDataService` is the abstract `ctx.sessionData` service whose provider creates and opens data. The package is a library with no plugin row; it also augments the `Session` and `SessionStore` interfaces with `readonlyView`, `prepare`, and `create`.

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

### Read-only and writable data

`ReadonlySessionData` exposes `header`, `inheritedEventCount`, `seq`, `isEmpty`, the optional `persistedEventCount`, `readEvents(from?, to?)`, `eventAt(seq)`, `snapshotEvents(from?, to?)`, `evaluateState(definition)`, and `fork(childId, options)`. `eventAt` and `snapshotEvents` are synchronous transitional reads; new code uses `readEvents`. `SessionData` adds `append(events)`, `flush()`, `close()`, and `readonlyView()`, and owns its write handle until `close()`; a read-only instance rejects `append` with `HarnessError` code `SESSION_DATA_READONLY`. A writable instance returns one cached forwarding read-only view from `readonlyView()`, a read-only instance returns itself, and views stay readable after the data closes; `Session.readonlyView()`, added by module augmentation, returns that same view.

<a id="evaluate-state-by-definition"></a>

### Evaluate state by definition

A `SessionStateDefinition` is a key, the state of the empty log, and a pure transition. `evaluateState(definition)` returns the state at the current log end: the first call for a definition object starts from `definition.init(header, inheritedEventCount)` and applies every committed event in order; later calls with the same object apply only the events appended since. Each data object keeps its own folds, keyed by the definition object, and a view shares its source's folds.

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

The definer owns the definition and passes the same object on every read. `apply` should return `state` itself for events that do not change it. The returned state is shared by reference and is not frozen; do not mutate it. No registration is involved: the Session Store owns `requestHeaderStateDefinition` and `requestContextStateDefinition`, the first two definitions, and its `Session.requestHeader()` and `Session.requestContext()` evaluate them over the Session's data.

### Fork child data

`fork(childId, { at, meta? })` creates writable child data through the `sessionData` service of the data's context. The child log inherits events `[0..at]`, marks the inherited cut, and closes a turn left open at `at` with forked results; the backend receives the complete child log at creation. The child header inherits the source `cwd` unless `meta.cwd` overrides it; other header fields come only from `meta`. For read-only data the shared parent prefix ends at `persistedEventCount` when that is smaller than `at + 1`. Hand the child to `ctx.agents.createFromData(child, { mode: 'create', ... })`.

### Errors

| Code | Raised when |
|---|---|
| `SESSION_DATA_CORRUPT` | A read open finds a stored log that fails Session validation; `cause` carries the validation error |
| `SESSION_DATA_READONLY` | `append` is called on read-only data |
| `SESSION_DATA_SERVICE_UNAVAILABLE` | `create` or `open` is called from a context that resolves no `sessionData` service, or the core array data rejects `fork`, which it does not implement |

A stored Session that is absent, or a missing persistence backend, surfaces `SessionPersistenceNotFoundError` from `dsh-session-persistence` through the provider. Forking at an event the data does not contain raises `SessionForkError` with code `INVALID_BOUNDARY` from `dsh-session`.

### Module augmentation

Loading the package root augments the definitions that `dsh-session` declares: `Session.readonlyView(): ReadonlySessionData` and `SessionStore.prepare(data, options): Session`. `prepare` constructs synchronously without taking ownership, flushing, entering, or announcing; its caller flushes the data and runs the lifecycle. It takes the shared `SessionConstructionOptions` `{ mode: 'create' | 'restore' }`. `Session.fromData(data, options)` is the static class constructor over the same data and mode. A program that calls these members must import this package and declare the dependency; importing only types from `dsh-session` does not expose them.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/data.ts`](src/data.ts) | Data interfaces, `SessionStateDefinition`, `SessionDataService`, `Context.sessionData`, error codes, and `buildForkCreation` |
| [`src/data-array.ts`](src/data-array.ts) | `ReadonlyArraySessionData`, `ArraySessionData`, the forwarding read-only view, incremental state evaluation, and `appendInheritedSeedMarker` |
| [`src/augment.ts`](src/augment.ts) | The module augmentation of `Session` and `SessionStore` |

`ReadonlyArraySessionData` holds all array behavior; the `writable` flag alone separates it from `SessionData`'s array implementation `ArraySessionData`. Its constructor takes the `sessionData` service the data binds for its lifetime; providers extending the class reach it through the protected `service` getter, and a service mounted later never adopts the data. `SessionDataService.create` and a provider's `open` resolve that service from the calling context with `resolveService` before any storage access, normally the service itself, and reject with `SESSION_DATA_SERVICE_UNAVAILABLE` when the context resolves none; the resolved service is what the data is constructed with, so construction has no fallible step after storage was written. `fork` on service-backed data enters through the bound service's `create` and therefore binds the child to the service that `create` resolves at that moment, which is the replacement after a provider reload. `evaluateState` reads a `WeakMap` from definition object to the last state and the number of events it reflects, then applies the definition to each later event in order. The data of a `Session` keeps its own event array beside the surface log the class already holds; every append commits to both. `buildForkCreation` computes the seeded child header, `buildForkSeed` log, and parent source bounds that a provider's `fork` passes to `create`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`dsh-session`](../session/README.md) — the event, header, and interface definitions the data carries.
- [`dsh-session-store`](../session-store/README.md) — `Session` and `ctx.sessions`, built on this data, and the two kernel state definitions.
- [`dsh-session-data-persisted`](../../session/session-data-persisted/README.md) — the provider that stores events through the mounted persistence backend.
- [Sessions subsystem](../../../docs/subsystems/session.md#session-data) — the data section of the Session reference.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **Evaluation is the interim main read.** Definitions are evaluated by the data that holds them; there is no registration, no read by key, and no snapshot of several states. Registered definitions read by key arrive with the projection-registry integration.
- **A fold belongs to one data object.** New data over the same log starts from `init` again; only the read-only view of the same data shares its folds.
- **Returned states are not frozen.** `evaluateState` returns the state by reference, and freezing is left to the reader that exposes it; `Session.requestHeader()` and `Session.requestContext()` deep-freeze each new state. Deep-freezing every intermediate state would cost more than most definitions need.
- **Array data cannot fork or open.** `fork` on array data rejects with `SESSION_DATA_SERVICE_UNAVAILABLE` because the class does not create children through its service; opening stored data is the provider's job.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
