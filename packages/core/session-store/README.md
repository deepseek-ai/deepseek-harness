---
description: "The event-sourced session log and in-memory store for users and maintainers building, inspecting, or extending the durable record behind every agent interaction."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-store

English | [中文](README.zh.md)

## Summary

`dsh-session-store` records every model-visible fact in an append-only session log and derives model history from that record. Consumers can inspect, replay, fork, and flush sessions while preserving historical events; compaction hides superseded entries from the active conversation without deleting them. Sessions remain in memory unless a persistence backend is added, and durability checkpoints wait for configured backends. Choose this package wherever an agent needs a reconstructable session record; it does not call models.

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

Mount `dsh-session-store` wherever a session must exist. It creates and holds event-sourced `Session` instances in memory; durable storage is layered on by a persistence plugin that subscribes to the `session/event` feed.

Session Store builds `Session` and `SessionStore` on the data layer in [`dsh-session-data`](../session-data/README.md). Writable data comes from `ctx.sessionData` (`create`, `open`, and `fork`). `Session.fromData(data, options)` constructs a detached Session and `SessionStore.prepare(data, options)` constructs a store-owned, unentered Session over caller-owned data with the shared `SessionConstructionOptions` (`{ mode: 'create' | 'restore' }`). Publication stays explicit: after `await data.flush()`, the owner enters and announces the Session under its fiber effect and closes the data after teardown. These members reach the definition interfaces through module augmentation, so a program that calls them declares `@deepseek-ai/dsh-session-data` as a dependency.

### When to choose it

This plugin is the only provider of `ctx.sessions` on the Host: a plugin that injects `sessions` stays pending until this plugin loads. A package that only reads, names, or checks Session data imports [`@deepseek-ai/dsh-session`](../session/README.md) and needs no row. A package that imports this package in production code declares it in `peerDependencies`, so that it uses the `Session` class and the validation of the installed store; a bundle whose patch lists the row declares it in `dependencies`.

### Minimal configuration

A composition loads the plugin with one row. The plugin has no configuration fields.

```yaml
- id: session
  name: '@deepseek-ai/dsh-session-store'
```

Shipped profiles give this row the id `session`, and a patch addresses the row by that id. A row that names `@deepseek-ai/dsh-session` does not load, because that package exports no plugin: the Loader logs `invalid plugin, expect function or object with an "apply" method, received object` for the row, and every plugin that injects `sessions` stays pending.

Code that creates a `Context` without the Loader mounts the default export:

```ts
import { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'

const ctx = new Context()
await ctx.use(PersistedSessionDataService)
await ctx.use(SessionStore)
const id = brandString<SessionId>('example')
const data = await ctx.sessionData.create(buildSessionHeader(id))
const session = ctx.sessions.prepare(data, { mode: 'create' })
```

### Exports

The package has one entry, its root. Apart from `SessionPreparationOptions`, the types that these exports name, such as `SessionEvent` and `SessionId`, come from [`@deepseek-ai/dsh-session`](../session/README.md).

| Export | Use |
|---|---|
| `SessionStore` (default export) | The service that a composition row or `ctx.use()` loads; it provides `ctx.sessions` |
| `Session` | The class of every Session built over Session data; `Session.fromData(data, options)` is its detached constructor |
| `SessionPreparation`, `SessionPreparationOptions` | Wraps one unpublished Session; disposing it calls the `release` callback from its options once |
| `appendPluginRecord`, `pluginRecordOf` | [Write and read experimental plugin records](#write-experimental-plugin-records) |
| `foldSurface` | Replays `surfaceOp` markers and message projections over a complete event log |
| `canonicalHeader`, `headerEquals` | Normalize and compare request headers |
| `Session.readRequestHeader(data)` | Read the latest canonical header from Session data. Returns `null` before the first request and `undefined` if the state is unavailable. |
| `validateSessionLog` | [Validates a header and its events](#validate-a-log) without constructing a Session |

The package-internal `src/request-header.ts` also declares the request-header and route-metadata state definitions that `Session.requestHeader()` and `Session.requestContext()` read by key, and `src/tool-history.ts` declares the tool-history state definition that `Session.toolHistory()` reads by key; the Store registers all three on `sessionData`; they are not root exports.

### Create and inspect sessions

Obtain writable data from `ctx.sessionData.create(id, meta?, options?)` or the complete-header `create(header, options?)`, from `ctx.sessionData.open(id, { mode: 'write' })` for a stored Session, or from a parent data's `fork`. `ctx.sessions.prepare(data, options)` performs only the synchronous Session construction with the store's registered projections, leaves data ownership with the caller, and does not enter or announce. The caller must `await data.flush()` before entering, then enter and announce under the owning fiber effect and close the data after teardown. `mode: 'create'` marks new data, including fork data, and `mode: 'restore'` marks an opened stored log.

`Session.fromData(data, options)` applies the same construction without a store. `get(id)` and `list()` find live sessions. Independent instances accept events without sending `session/event`; writes after store entry require a completed `session/created` announcement, and removal disables writes. Failed announcement or removal leaves writes disabled, and `session/disposed` is emitted only for an instance whose announcement began.

```text
const data = await ctx.sessionData.create(buildSessionHeader(sessionId))
const session = ctx.sessions.prepare(data, { mode: 'create' })
ctx.sessions.get(sessionId)      // the live session
ctx.sessions.list()              // every live session, in creation order
```

<a id="interface-and-class-names"></a>

### Interface and class names

`ctx.sessions` and its methods return `interface Session`, which [`@deepseek-ai/dsh-session`](../session/README.md) declares, and the functions of this package that accept a Session take that interface. `Session.fromData(data, options)` returns the class this package exports under the same name. The class has private members, so TypeScript accepts it where the interface is required and rejects the interface where the class is required. A file that uses both names imports them under different local names:

```ts
import { Session } from '@deepseek-ai/dsh-session-store'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'

export function detached(data: SessionData): SessionInterface {
  return Session.fromData(data, { mode: 'create' })
}
```

<a id="validate-a-log"></a>

### Validate a log

`validateSessionLog(header, events?, inheritedEventCount?, eventState?, projections?)` runs every check that constructing a Session performs, in the same two-phase order and with the same errors as that construction, without constructing one. Without `eventState` it checks borrowed seed values that were copied before validation; with `detached` or `shared-frozen` it validates and deeply freezes the adopted header in place and leaves events uncopied. The Session identity comes from `header.id`, and no in-memory inherited marker is appended. `checkSessionLog` in `dsh-session` runs the header, event-envelope, sequence, and inherited-cut checks; surface replay runs afterwards, when the Session is constructed or inside `validateSessionLog`, so a log that is invalid in several places can report a different first error than an interleaved per-event check.

<a id="append-and-derive"></a>

### Append and derive

`session.append(type, data, opts?)` commits one typed event. It rejects read-only instances before reading payload fields, snapshots and freezes valid JSON, then rechecks write permission before committing and notifying observers. A store-owned Session dispatches the synchronous `session/before-append` bail with its owner carrier and the frozen candidate before writing: the first returned `Error` rejects with that same thrown value, an unexpected throw propagates unchanged, and `undefined` accepts. A rejected append changes neither the log, derived state, nor event feed. `session.deriveMessages()` projects the log into the `Message[]` the model sees, incrementally and cached:

```text
session.append('user/message', { role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } },
  { surfaceOp: 'append' })
session.deriveMessages()         // the derived model history
```

Plugins declare content-changing events with `@messageProjection` and register a pure definition through `ctx.sessions.registerMessageProjection()`. Session calls the definition before accepting an event and caches its immutable message updates. Missing definitions reject append and restore; unloading a used definition also blocks cached reads. `Session.fromData(data, { projections })` and `foldSurface(events, projections)` require explicit definitions; `ctx.sessions.prepare` uses the registered set. Reconstructors pass the fold's `projectedMessages` to `deriveEventMessage()`; live instance methods apply the same projections automatically. [Plugin-owned message projections](../../../docs/subsystems/session.md#plugin-owned-message-projections) defines ownership and offline assembly.

The [log format](../session/README.md#event-types-and-the-log-format) defines the `surfaceOp` and `sourceEventSeqs` that each event type requires, and an append that breaks it throws.

### Read the log

`session.seq` reads the current log length without materializing an array, and `session.eventAt(seq)` reads one accepted, deeply frozen event by sequence number. `session.snapshotEvents(fromSeq?, toSeqExclusive?)` materializes a frozen, stable snapshot of a half-open range; a complete current snapshot is cached until the next append. `eventAt()`, `snapshotEvents()`, and `ownEvents()` are deprecated: existing logic may remain unmigrated for now, but new production calls are prohibited. Repository test files may use these three readers under their scoped lint allowance ([policy](../../../docs/defensive-patterns/conversation-and-session.md)). Callers that only need a length use `seq`.

<a id="write-experimental-plugin-records"></a>

### Write experimental plugin records

`appendPluginRecord(session, type, data)` appends one plugin record for a package under `packages/experimental/`; the `verify-plugin-record-callers` check rejects any other production caller in this repository. Plugins outside this repository must not call it either, although no repository check can inspect them.

Declare each record in `PluginRecordMap` through `@deepseek-ai/dsh-session/types`, with a description and an explicit payload type annotation in the owning experimental package's `src/`. Names use `plugin:<owner>/<record>`, where `owner` is the package name after removing the legacy `@deepseek-ai/dsh-experimental-` prefix when present, otherwise `@deepseek-ai/dsh-`; for example, `plugin:pi-extensions/entry`. TypeScript checks each name and payload against its declaration; the writer's runtime JSON snapshot rejects values that cannot be preserved losslessly. Put extension-defined or other dynamic names inside the payload of a declared record.

The [experimental persistence catalog](../../../docs/experimental-persistence-catalog.md) lists current plugin-record declarations with their owners, descriptions, payload type annotations, and source files. These declarations remain separate from `SessionEventMap`, expanded persistence schemas, released type history, and `KNOWN_SESSION_EVENT_TYPES`. Records carry `ignorable: true`: a build that does not recognize one retains and skips it on read. Records never enter the model-visible surface. Resume and fork carry them with the rest of the log; Session format migration keeps them on a best-effort basis.

`pluginRecordOf(event)` returns an event as a record, or `undefined` for any other event; a `ctx.sessionProjections` unit that passes each event to it rebuilds plugin state on resume. Its `data` remains `unknown` even when the current map declares the name. The owner validates it before use because earlier builds can write different payloads, and the V3-to-V4 format edge can rename an unknown ignorable V3 event into the same `plugin:` namespace. Removing or renaming a declaration does not discard stored records. The [ignorable events decision](../../../.agents/notes/implemented/architecture/2026-08-30-retain-ignorable-external-session-events.md) owns the compatibility policy.

<a id="fork-a-session"></a>

### Fork a session

`data.fork(childId, { at, meta?, signal? })` on writable or read-only Session data creates writable child data through that data context's `sessionData` service. `at` is the required inclusive source event seq: the child inherits `[0..at]`, receives the tagged inherited marker, and closes an open tail with forked tool results and step/turn closers. The shared parent prefix ends at `at + 1`, the child's `inheritedEventCount`; on read-only data a cut at or beyond `persistedEventCount` is not stored and is rejected with `SessionForkError` code `INVALID_BOUNDARY`.

To start an Agent, use `ctx.agents.createFromData(child, options)`. To manage the child directly, publish it through `ctx.sessions.prepare(child, { mode: 'create' })`, `await child.flush()`, `enter`, and `announce`; the caller owns the data and closes it after teardown. A rejected boundary throws `SessionForkError` with code `INVALID_BOUNDARY` from `@deepseek-ai/dsh-session`; array data, which does not implement fork, rejects with `SESSION_DATA_SERVICE_UNAVAILABLE`.

`SessionHeader.isSeeded` reports whether fork history exists without exposing a positional integer. `Session.inheritedEventCount` retains the exact checked `SessionLogOffset`; `ownEvents()` returns events at and after that cut, and `isOwnSeq(seq)` accepts only an existing child-owned position.

`session.append(type, data, ...opts)` appends one event and returns that event. `session.append(inputs)` accepts a readonly array of positional `[type, data, ...opts]` tuples (`SessionEventInput`) and returns the committed events in input order; an empty array appends nothing. Array admission checks every frozen candidate with `session/before-append` in order and validates the complete group before changing the log or message surface, so observers read the complete committed group. Persistence listeners retain their own durability rules; array admission alone does not guarantee crash-atomic storage.

### Flush durable state

`ctx.sessions.flush(session)` dispatches the awaited durability checkpoint: every persistence listener flushes and the call settles after all of them. A producer that needs an immediate durability barrier awaits it instead of assuming the write-behind drained.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the package realizes the behavior above; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

The package is built on event sourcing: a `Session` is an append-only log of typed `SessionEvent`s, and everything else — model history, transcripts, telemetry, titles, persistence — derives from that stream. The surface is a derived projection: an incremental manager validates append candidates, advances the ordered view from committed events, and tracks `replaceGeneration` for positional replacements and `contentGeneration` for replacements and plugin-owned message changes. Model-visible means logged: anything that reaches a model request must be reconstructable from the log.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `SessionStore` service, Session construction lifecycle, and `flush` |
| [`src/surface.ts`](src/surface.ts) | Ordered surface projection, replacement validation, `foldSurface` |
| [`src/validation.ts`](src/validation.ts) | `validateSessionLog`: the checks of Session construction without a Session |
| [`src/request-header.ts`](src/request-header.ts) | `request/header` folding and reconstruction |
| [`src/tool-history.ts`](src/tool-history.ts) | Tool definitions and updates reconstructed from request headers and developer messages |
| [`src/preparation.ts`](src/preparation.ts) | `SessionPreparation`: ownership of one unpublished Session |
| [`dsh-session`](../session/README.md) | Event types, the `Session` and `SessionStore` interfaces, validators, fork seed, and repair |
| [`dsh-util-values`](../../util/values/README.md) | Shared lossless JSON validation and detached snapshots |

### Append validation

Every append uses the shared iterative `snapshotJsonValue()` pass, which reads, validates, and copies each nested value once, so a stateful getter cannot supply one value to validation and another to storage. Non-lossless-JSON payloads (BigInt, cycles, sparse arrays, `-0`, exotic prototypes) are rejected at the append site, before any backend flush. The append path constructs each `SessionSeq`; surface events additionally validate marker shape, cited source-event sequences, and complete shadowed-node coverage for replacements.

<a id="derived-history"></a>

### Derived history

`deriveMessages()` caches deep-frozen projections and returns a fresh array per call. Plugin-owned projections change derived content without mutating recorded messages. Replacements and projection decisions invalidate the cache. [`deriveEventMessage`](../session/README.md#derived-history) in `@deepseek-ai/dsh-session` defines the message that each event derives to.

`surface.systemNodes` exposes current system sequences and whether their logged content arrays are empty, in surface order. Each read scans the current surface nodes, so the list reflects actual replaced positions; citations outside a replaced range do not remove nodes.

<a id="the-request-header"></a>

### The request header

The loop logs a full canonical `request/header` snapshot (call config, adapter defaults, assembled tool schemas — the rendered system prompt is a `system/message` surface node, not header state) at each loop-instance boundary and on change; `requestHeaderStateDefinition.apply` reconstructs it by selecting the latest snapshot, `session.requestHeader()` returns that state incrementally, and every conversation request is a pure function of the log. Route metadata (`request/context`) is separate logged state appended only when the provider, model, capacity, or `systemPromptUpdate` mode differs; it records the actual prepared call's mode after prompt and user admission, rather than supplying that admission decision.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

The package-level contract is enough for most consumers; read these when you need the surrounding domain.

- [Session definitions](../session/README.md) — the event types, log format rules, validators, and interfaces that this plugin implements.
- [Session subsystem](../../../docs/subsystems/session.md) — the full event vocabulary, surface types, and generated service API.
- [Persistence subsystem](../../../docs/subsystems/persistence.md) — how backends make this log durable.
- [Core subsystem](../../../docs/subsystems/core.md) — the loop that writes and derives from sessions.
- [Core group map](../README.md) — how the core packages compose.

-----

<a id="model-experience"></a>
## Model Experience

### Derived message history

#### What the model sees

The model receives the complete messages from `system/message`, `developer/message`, `user/message`, `assistant/message`, and `tool/result` surface entries with logged projections applied, the system prompt first. Identities, roles, sources, and unmodified blocks retain their original values; projections never mint identities. Direct prompts and injected context remain separate `user/message` events whose sources preserve their attribution. Embedded streams, `assistant/attempt`, boundaries, and other log-only facts add no message.

#### Token effect

Appended surface entries are resent on later steps. A `replace` surface operation removes the shadowed entries from future inputs without deleting their raw log records.

#### KV Cache effect

Appended surface entries preserve reusable prefixes. A `replace` operation invalidates reuse from the first shadowed message even though the underlying event log stays append-only.

### Logged request header

#### What the model sees

The session reconstructs active tool schemas and call config from request headers; provider-specific deferred and retained declarations are derived at dispatch. `toolHistory()` reads the pure state definition the Store registers on `sessionData`, folded over committed headers and developer messages, applying only appended events after the first read. It resolves additions through their historical `headerSeq`, returns immutable snapshots, and restarts declarations on an explicit request series or a changed retained definition. Restoring a retained name with an unchanged definition continues the series; the recorded addition re-offers it. Both loop requests and compaction calls use this state. Headers lacking matching update records use complete active declarations. Same-name schema changes are allowed and invalidate prefix reuse even on `in-history` routes; registration-time rejection against historical tools is deferred. The system prompt remains part of `deriveMessages()`; header events add no message or prompt copy.

#### Token effect

Zero duplicate tokens from logging. The system nodes and schemas still incur their normal per-request cost.

#### KV Cache effect

Logging causes no invalidation, and exact reconstruction preserves request-prefix identity. A later header with changed config or schemas may invalidate reuse from its first difference; a prompt change that replaces surface node 0 invalidates reuse from the first token, while an in-history append keeps the prefix through the cached history reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the session store needs special care. They are current package constraints, not a task backlog.

- **Fork through Session data** — forks use `data.fork(childId, { at, meta?, signal? })` on a live Session's view or read-only data and therefore require a mounted `sessionData` service. Fork closes only the open tail; it does not repair missing results in previously closed steps.
- **No session tree beyond fork** — a pi-style entry tree over branched sessions is deferred unless a consumer needs more than boundary-based forking.
- **`appendPluginRecord` requires this package's class** — its parameter type is `interface Session`, but it commits through a private method of the class without a run-time type check, so an object that only implements the interface fails with a `TypeError`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
