---
description: "The persisted SessionData service for compositions and maintainers creating, opening, forking, or debugging in-memory Session logs that the mounted session persistence backend stores."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-data-persisted

English | [中文](README.zh.md)

## Summary

`dsh-session-data-persisted` lets Agents create new Sessions, resume stored Sessions for writing, read stored Sessions as snapshots, and start fork children with their complete inherited log. Each open Session keeps its events in memory, and the mounted session persistence backend stores them. Without a backend, created Sessions stay in memory and every open reports `SessionPersistenceNotFoundError`. Choose it for every composition that creates or resumes Agents; the shipped base and SDK bundles mount it. The main cost is one complete in-memory log per open Session.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this service beside the session store and a persistence backend. The Agent factory and Session readers reach it as `ctx.sessionData`.

### When to choose it

Choose it whenever a composition mounts the Agent loop, which injects `sessionData`. It is the shipped provider of the `SessionDataService` definition in [`dsh-session-data`](../../core/session-data/README.md). AgentLoop tests that need no storage can mount `MemorySessionDataService` from [`dsh-agent-loop-testkit`](../../test-support/agent-loop-testkit/README.md) instead.

### Minimal configuration

```yaml
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config:
    root: /absolute/path/to/session-logs
- name: '@deepseek-ai/dsh-session-data-persisted'
```

The service has no configuration fields. It does not inject `sessionPersistence`: every `create` and `open` call resolves `ctx.sessionPersistence` in the service's isolation domain at call time. A backend can therefore load, unload, or reload without reloading this service, and data created while no backend is mounted stays in memory only.

### Create Session data

`create(header, options)` validates the header, seed, and inherited cut, while `create(id, meta, options)` builds the header first; either form then asks the mounted backend for a write handle. Ordinary creation passes no events to the backend; the data writes its seed and any events appended before the Session enters the store at its first `flush()`. A fork child (`parentSource` present) gets its inherited marker appended, passes surface replay with the store's message projections, and gives the backend the events after the parent prefix as the fork continuation, so an invalid fork log fails before anything is stored and the backend takes the inherited prefix from the parent's stored log. The service forwards `signal` to the backend during creation. Without a backend, `create` returns the same data class without a write handle; its `flush()` and `close()` do nothing.

`create`, `fork` and `open(id, { mode: 'write', signal })` follow the [writer cancellation rules](../../core/session-data/README.md#use-this-package). If the backend returns a write handle after cancellation, the service closes it without reading the log.

### Open stored Session data

`open(id, { mode: 'write' })` takes the backend's write handle, reads the complete stored log, and closes an interrupted final turn with synthetic closers. It stores those closers before returning, so the returned data already matches storage. The data owns the handle until `close()`; `close()` is idempotent, and `flush()` and `close()` run in call order, so a failed flush does not block a later close. A read or repair failure releases the handle and rejects with the original error.

`open(id, { mode: 'read' })` reads the complete stored log, releases the read handle before returning, and keeps interrupted-turn closers in memory only; a reader never writes to storage. The result is a read-only snapshot (`ReadonlyPersistedSessionData`) whose `persistedEventCount` counts only the stored events and whose `append` rejects with `SESSION_DATA_READONLY`. A stored log that fails Session validation rejects with `SESSION_DATA_CORRUPT`, carrying the validation message and cause. When `ctx.sessionProjectionCache` is mounted, a read open seeds the data's State Map from the rows whose identity matches the opened data (`checkpointRowsFor`), folding each seeded key to the log end to validate its row; a row the registered `stateVersion`, `stateSchema`, or transition rejects is dropped and that key folds from `init` on its first read. The open never throws for a row. `getStatesFromCache(header, keys?, options?)` decodes the rows the cache accepts for a header (`checkpointRowsForHeader`), running no transition and opening no log; `options.acceptLowerFormatVersion: true` also accepts a record written under a lower Session format version, never a higher one.

Both modes reject with `SessionPersistenceNotFoundError` from `dsh-session-persistence` when no backend is mounted or the backend reports the Session absent. Errors raised by the backend pass through unchanged.

### Fork Session data

Created and opened data, writable or read-only, binds the `sessionData` service instance that created or opened it for its whole lifetime, and a service mounted later never adopts the data. `fork` enters through that bound service's `create` and binds the child to the same instance. The instance expires when its plugin unloads or restarts: from then on `create` and `open` reject with `SESSION_DATA_SERVICE_UNAVAILABLE` before touching storage, so a fork of data bound to an expired instance is refused and nothing is stored, as it would be if the Session's persistence had failed; an old Session is forked again by opening it through the current service. The check precedes storage, so nothing stored is ever left without its data. State reads go through the State Map the base service holds: `getState(key)` on any data of this service reads the registered key's cell, which a read open may have seeded from the projection cache.

`fork(childId, { at, meta?, signal? })` creates writable child data through the bound `sessionData` service's `create`, with this Session as the parent source and events `[0..at]` as the inherited prefix. The shared parent prefix ends at `at + 1`, the child's `inheritedEventCount`. The fork rejects with `SessionForkError` code `INVALID_BOUNDARY` when `at` is not a stored event of the data, which includes a cut at or beyond `persistedEventCount`, where data opened for reading holds interrupted-turn closers that storage does not, and with `SESSION_DATA_SERVICE_UNAVAILABLE`, before any storage access, when the bound service has expired.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the service divides work with storage; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The service builds on the array-backed Session data in `dsh-session-data`. `ReadonlyPersistedSessionData` holds all persisted-data behavior: the bound `sessionData` service, an optional owned persistence write handle with a count of the events that handle already stores, `persistedEventCount` for data opened for reading, and the `fork` override, because forking goes through the bound `sessionData` service. `flush()` appends the unstored suffix, and a serial queue orders `flush()` and `close()`; both do nothing without a handle. The inherited `writable` flag separates the two kinds of instance: `PersistedSessionData`, which `create` and a write open return, only sets it. Crash repair runs above storage: the backend returns the physically valid log, and the service adds the interrupted-turn closers. After the Agent loop enters the Session into the store, the backend's `session/event` listener routes live events into the same write handle by Session id, so `flush()` covers only events appended before that point. `create` and `open` refuse on an expired instance before any storage access and construct the data bound to the service itself afterwards, so a service that unloads while storage creates the handle still receives its data.

`ReadonlyPersistedSessionData` and `PersistedSessionData` are defined in [`src/data.ts`](src/data.ts) and can be imported from the `@deepseek-ai/dsh-session-data-persisted/src/data.ts` subpath for implementation or test use. The plugin root exports only `PersistedSessionDataService`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `PersistedSessionDataService`, creation, and both open modes |
| [`src/data.ts`](src/data.ts) | `ReadonlyPersistedSessionData` and its writable subclass `PersistedSessionData`: in-memory logs with forks and an optional owned write handle with ordered flush and close |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the Session data interfaces to the storage they reach.

- [Session data package](../../core/session-data/README.md) — the Session data interfaces, the service definition, incremental state evaluation, and fork at an event.
- [Session persistence seam](../session-persistence/README.md) — the write and read handles this service opens.
- [JSONL backend](../session-persistence-jsonl/README.md) — the shipped backend, its lazy materialization, and its live-event routing.
- [Session persistence subsystem](../../../docs/subsystems/persistence.md) — backend-neutral storage semantics.
- [Agent loop testkit](../../test-support/agent-loop-testkit/README.md) — the non-durable service for AgentLoop tests.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the interrupted-turn closers that `dsh-session` defines, which a write open stores and a read open adds in memory.

#### KV Cache effect

None of its own; closers append after the stored history, so the reusable request prefix stays intact.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the service does not yet own. They are current package constraints, not a task backlog.

- **Live events reach storage through the backend, not through the data** — after the Session enters the store, the persistence backend's `session/event` listener stores each committed event; `flush()` writes only events appended before that point.
- **Each open Session holds its complete log in memory** — both open modes read the whole stored log before returning.
- **Memory-only data cannot be reopened** — without a backend, `open` reports `SessionPersistenceNotFoundError` even for a Session this service created.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
