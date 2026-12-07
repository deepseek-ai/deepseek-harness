# Agent Note: Session data is a service, and request state is defined over it

Status: implemented

English | [中文](2026-12-01-session-data-service.zh.md)

## Problem

The [Session Store split](2026-12-01-session-definitions-and-session-store.md) left `@deepseek-ai/dsh-session` as definitions only and moved `Session` and `SessionStore` into `@deepseek-ai/dsh-session-store`, which provides `ctx.sessions`. The class still held three responsibilities at once: it owned one Session's durable log and write handle, it folded the message surface, and it kept hand-written incremental caches for request state (`headerFold` and `contextFold`).

- **Data had no independent existence.** Creating a Session validated the seed, opened storage, and constructed the object in one step. Resume read the stored log, repaired an interrupted final turn, and wrote the closers inside that same path. A fork built the child seed from the parent's private log. Nothing could hand writable data to the agent factory, and no test could exercise data behaviour without the store.
- **Storage was not swappable.** The only implementation was embedded in the class.
- **Request state was not a definition.** The canonical header after the last `request/header` event and the route metadata after the last `request/context` event were computed by two private loops over private fields. They were correct and incremental, but no value described them, so other code could not name, reuse, register, or persist them.
- **The dependency direction was blocked.** Generic machinery that computes registered session state belongs below the projection layer. The old single package could not depend on `dsh-session-projection` without a cycle, so earlier designs had the data layer ask the projection registry for state.

## Decision

A Session's data is a first-class service seam, and the Session Store is its first consumer.

- **`@deepseek-ai/dsh-session-data`** (new, `packages/core/session-data`) is a library at the bottom of the implementation stack. It owns the data types, the abstract `SessionDataService` (`ctx.sessionData`), the in-memory array implementation, fork construction, and the error codes. It knows nothing about projections, zod, or storage backends, and it does not depend on `dsh-llm`.
- **`@deepseek-ai/dsh-session-data-persisted`** (new plugin, `packages/session/session-data-persisted`) is the provider that stores events through the mounted `ctx.sessionPersistence`. It is thin by construction: it has no `inject`, no startup work, and no dependency on zod or the projection packages.
- **`@deepseek-ai/dsh-session-store`** keeps `Session`, `SessionStore`, and the surface fold, and builds all of them on the data service. It declares the new dependency; `dsh-session` and every domain plugin are unchanged.
- **Dependencies run one way:** store → data → definitions. `agent` and `agent-loop` also name data types through type-only imports and sit on the consumer side of the chain Agent → AgentLoop → user application. The projection registry and cache depend on definitions and on data, importing only the `ReadonlySessionData` type from the latter. The persisted provider depends at run time on data, definitions, and `dsh-session-persistence`, and it also depends on the store: it validates a complete fork child log and a cold read with the Store's `validateSessionLog`, which replays the surface with the message interpreters from `ctx.get('sessions')?.messageProjections`. This is the single in-library exception accepted for now, and the dependencies still form no cycle.

### Session data objects

`ReadonlySessionData` is one Session's validated, deeply frozen header, its inherited fork cut, its committed event log, and its derived reads. `readEvents(range)` and `readonlyView()` are the stable reads; `eventAt` and `snapshotEvents` remain transitional for the projection registry. `SessionData` adds the write side the Session class drives: `append(events)` after validation, `flush()` for events storage has not received yet, and an idempotent `close()` that releases the write handle while the view stays readable. Writable data is owned by whoever acquired it and released with `close()` at teardown; it exists, and can be durably seeded, before any `Session` is constructed.

`evaluateState(definition)` is the data layer's state computation. Given any `SessionStateDefinition<K, S>` — a `key`, an `init(header, inheritedEventCount)`, and a pure `apply(state, event)` that returns the same reference when the event does not change the state — the data object folds its committed events incrementally: the first call folds the whole log from `init`, later calls advance only over events appended since. States are kept per data object and per definition object, so one definition evaluated on one Session twice costs only the delta. No registration is involved; the data object computes whatever definition it is handed. `apply` is a pure transition: when an event changes the state it only allocates the next state object and never freezes it. `evaluateState` returns the reference the data holds internally without freezing it; callers must treat the returned state as read-only. Code that needs an immutable kernel view reads it through `Session.requestHeader()` or `Session.requestContext()`. `getState(key)` over registered states is deliberately not part of this change.

### The persisted provider

`PersistedSessionDataService extends SessionDataService`; it implements the protected `createData(header, options)` hook and the write/read `open` overloads.

- The base service's `create(id, meta, options)` builds the current-format header with `buildSessionHeader`, and `create(header, options)` accepts a complete header; the provider's protected `createData(header, options)` validates id, header, and seed with `checkSessionLog`, which no longer replays the surface. For a fork child it appends the inherited seed marker and runs `validateSessionLog` first, because storage receives the complete child log at creation and must never store a log that cannot be replayed. It then creates the storage handle, or stays purely in memory when no backend is mounted.
- `open(id, { mode: 'write' })` takes the write handle first, which excludes a concurrent resume of the same id. It reads the stored log, synthesizes closers for an interrupted final turn with `interruptedTurnClosers`, validates the repaired log, and stores the closers before any Session exists.
- `open(id, { mode: 'read' })` reads the complete log, releases the handle immediately, closes an interrupted final turn in memory only, validates, and maps a validation failure to `HarnessError` with code `SESSION_DATA_CORRUPT`. It returns a snapshot that records `persistedEventCount`.

`SESSION_DATA_READONLY` is what read-only data rejects `append` with, and `SESSION_DATA_SERVICE_UNAVAILABLE` is what `create`, `open`, and the `fork` of bound data reject with once the service instance expired with its plugin, and what array data rejects `fork` with.

### Agent sessions start from data

`AgentLoop.createAgent` and `AgentLoop.create` call `ctx.sessionData.create(id, meta, options)`, which builds the header, and hand the result to `ctx.sessions.prepare(data, { mode: 'create' })`; the loop then owns flush, enter, announce, and agent teardown in its ordered transaction. `resume` opens the stored data for writing, prepares it with `mode: 'restore'`, flushes, and initializes the Agent. Store `create(data, { mode })` is the synchronous enter/announce convenience for callers outside that loop; they keep data flush and close.

Surface replay moved out of log validation: `checkSessionLog` in the definition package checks one log without a surface, and `replaySurfaceEvents` in the Session Store drives the validator. For a log with several invalid points the first reported error can therefore differ from the earlier interleaved check.

### Members contributed by module augmentation

The data package augments `@deepseek-ai/dsh-session` with `Session.readonlyView(): ReadonlySessionData` and `SessionStore.prepare(data, options): Session`. Classes in the Session Store implement both interfaces, and `Session.fromData(data, options)` is the class-level constructor over the same data and mode; `SessionConstructionOptions` carries the shared `{ mode: 'create' | 'restore' }`. The [construction decision](2026-12-04-session-construction-over-data.md) owns ownership, failure, fork, and mode boundaries.

### Request state as definitions

`session-store/src/request-header.ts`, which already owned `canonicalHeader` and `headerEquals`, now declares `requestHeaderStateDefinition` and `requestContextStateDefinition`. They stay internal to the package: only the Session reads them, so the root entry does not re-export them. Each is a plain `{ key, init, apply }` object: `init` is `null`, and only the matching event produces a new state — the canonicalized header, or a copy of the route metadata. The transitions are pure and only allocate the next state; they never freeze it. The owning Session, on first handing a kernel state to a reader through `Session.requestHeader()` or `Session.requestContext()`, deep-freezes that state once and keeps returning the same frozen object. Intermediate states that no reader receives therefore incur no freezing cost. `Session` reads them with `this.data.evaluateState(requestHeaderStateDefinition) ?? undefined`; the `null` initial state maps onto the interface's `undefined`. Detached sessions built by the static factories read the same values as store-owned ones, because the computation lives on whichever data object they hold.

## What this change deliberately leaves out

Registering state definitions with `SessionDataService`, advancing them on every committed event, reading them by key (`getState`), snapshotting all registered states, and persisting registered states are not part of this change. They arrive with the projection-sinking follow-up, which registers request state as projection definitions carrying their persisted form and moves registration and advancement into the data service. Until then two interim facts hold: `evaluateState` is the only way to read a derived state, and checkpoint rows for `requestHeader` and `requestContext` are not written. Those two rows are host-only, no client view reads them, their values are still computed on demand, and checkpoint rows are disposable derived data, so an existing cache without them stays valid. `SessionProjectionRegistry` keeps its existing `snapshot(session, keys?)`; internally its cells are keyed by the read-only view of that Session's data, and it additionally exposes `snapshotData(data, keys?)` for reads from a read-only data view. `hydrate` and `hydratePrepared` accept `Session | ReadonlySessionData`. The provider registers no kernel states and does not read the registry: `evaluateState` on the data and registry reads are independent of each other. The projection cache accepts prepared read-only data, and cold observation in `session-query` opens data through `ctx.sessionData.open(id, { mode: 'read' })` and exposes the read-only data as `SessionObservation.data`. Checkpoints, views, and change feeds are otherwise unchanged.

## Alternatives considered

**Keep the two private folds.** This is master's shape and preserves request-state behaviour exactly, but no value would describe a state, and the follow-up would have to rewrite the folds from scratch. Rejected in favour of definitions evaluated on the data object.

**Put the request-state definitions in `dsh-session-data`.** The data package would then be the registrant as well as the consumer, and it would have to depend on `dsh-llm` for `callConfigEquals`. Who uses a state registers it; the Session interface is what promises `requestHeader()` and `requestContext()`, and the Session Store is where master already keeps their pure functions. Rejected.

**Expose fold primitives such as `foldThrough` on the data interface.** These describe an implementation technique rather than a capability, and their only future caller is the projection registry. Rejected; `evaluateState` is the single, definition-driven entry.

**Port the earlier draft's registry-backed reads.** `stateOf(definition)` delegating to the projection registry, a typed key overload, and a registry-owned `stateSnapshot` gave the data layer reads, but they were overturned because two layers computed state and the provider had to depend on the projection layer. Rebuilding them as they were would mean writing code this series knows will be removed. Deferred to the follow-up, in the form where states register into the data service.

**A separate `dsh-session-request` package for the kernel projections.** It existed only because the store could not depend on the projection layer. After the split it can, so the definitions live in the Session Store and no new package is created.

**Keep the provider thick.** Having the provider register kernel projections would make storage depend on the projection layer and zod. Rejected; the registration moves to the Session Store with the follow-up.

## Consequences

- A Session's data is an object and a service. Agent sessions are created, resumed, read, and forked from `ctx.sessionData`, and a memory implementation can replace the persisted one without touching the Session Store or the loop.
- Most consumers keep importing `dsh-session` unchanged; packages that name data types or drive data import `dsh-session-data`, and the production compositions mount `dsh-session-data-persisted`.
- `evaluateState` is a public, definition-taking read. It is expected to remain after the follow-up as the way data outside any registered domain computes state, and it may be internalized if that need disappears.
- Request state is now two named definitions with stable keys. The follow-up only has to register them and switch the primary read to the key; the transitions themselves are final.
- The four private fold fields and the two hand-written loops are replaced by two kernel state definitions; the class keeps `frozenHeader` and `frozenContext` so it can freeze each new kernel state once and then hand the same object to readers.
- No persisted format changes: header, events, markers, and closers are written exactly as before.
- The series also carries the empty-seed behaviour change from a separately reviewed PR, documented in its own upgrade guide.

## Related

- [Session definitions and the Session Store are separate packages](2026-12-01-session-definitions-and-session-store.md) owns the split this builds on.
- [Session surface](2026-06-18-session-surface.md) owns the ordered view that `SurfaceManager` maintains and that `Session.fromData` replays.
- [Deprecate synchronous session event reads](2026-09-09-deprecate-synchronous-session-event-reads.md) owns the transitional reads `ReadonlySessionData` carries.
- The `dsh-session-data-package` upgrade guide under `docs/upgrade-guide/v0.2.3-alpha.3/` lists the new packages and specifiers.
- [Session construction consumes Session data](2026-12-04-session-construction-over-data.md) owns the construction, ownership, and fork boundaries.
