---
description: "Session definitions for packages that read, name, or check Session data: event and header types, the Session and SessionStore interfaces, type guards, validators, fork-seed and interrupted-turn repair functions, and the two package entries."
kind: "package-library"
---

# @deepseek-ai/dsh-session

English | [中文](README.zh.md)

## Summary

`dsh-session` gives every package one definition of Session data: the event, header, and sequence types, the `Session` and `SessionStore` interfaces behind `ctx.sessions`, and the validators for one event or for one header with its seed. Code that reads or names Session data imports it to narrow events, check stored records, build a fork seed, or close an interrupted turn. Host code imports the package root; Client code imports `/types`. The package is a library with no composition row: [`dsh-session-store`](../session-store/README.md) provides `ctx.sessions` and owns live sessions.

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

Import this package wherever code reads, names, or checks Session data. It is a library: a composition has no row for it, and importing it provides no service. The plugin [`@deepseek-ai/dsh-session-store`](../session-store/README.md) provides `ctx.sessions`, and its README covers creating, appending to, reading, forking, and flushing sessions.

### When to use it

Depend on this package alone when the code needs only types, type guards, validators, or the pure functions below. That covers Client code and a Host plugin that uses `ctx.sessions`: the root entry declares the type of the service, and the composition loads its provider. Add [`@deepseek-ai/dsh-session-store`](../session-store/README.md) as a dependency when the code constructs a `Session` or a `SessionPreparation`, calls `validateSessionLog` or `foldSurface`, normalizes, compares, or reconstructs request headers, or writes or reads plugin records.

<a id="entry-points"></a>

### Entry points

The package has two entries. Host code imports the root. Client code imports `/types`, and so does a Host file that needs only what `/types` exports. The table names the run-time exports and the main types; [`src/index.ts`](src/index.ts) and [`src/types.ts`](src/types.ts) list every export.

| Entry | Exports | Importers |
|---|---|---|
| `@deepseek-ai/dsh-session` | Everything `/types` exports; `interface Session` and `interface SessionStore`; the declarations of `Context.sessions`, the four `session/*` events, and the Typert `session` lookup; `adoptSessionEvent`, `snapshotSessionEvent`, `checkSessionLog`, `buildSessionHeader`, and `needsInheritedSeedMarker`; `buildForkSeed` and `SessionForkError`; `interruptedTurnClosers`, `ToolCallRecovery`, `TOOL_NOT_STARTED`, and `TOOL_OUTCOME_UNKNOWN`; `encodeSeqRanges` and `decodeSeqRanges`; `KNOWN_SESSION_EVENT_TYPES` and `MESSAGE_PROJECTION_EVENT_TYPES` | Host code |
| `@deepseek-ai/dsh-session/types` | The event, header, and surface types; `SESSION_FORMAT_VERSION`; the constructors `SessionId`, `SessionSeq`, and `SessionLogOffset`; the four type guards; `deriveEventMessage`; `validateSessionEventData`, `validateSurfaceMetadata`, and `assertSourceEventReferences` | Client code; Host files that need only these exports |

The root entry declares `Context.sessions` with the Host type, and the Client declares the same property with its own type in [session-controller](../../api/session-controller/src/client/index.ts). TypeScript rejects two declarations of one property with different types in one program, so Client code never imports the root. `/types` also loads no `node:` module, while the root imports `node:path` for header validation.

A Host plugin that uses the service imports only this package and waits for the provider through `inject`:

```ts
import type { Context } from '@deepseek-ai/cordis'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session'

export const name = 'transcript-log'
export const inject = ['sessions']

export function apply(ctx: Context): void {
  ctx.on('session/event', (session, event) => {
    if (isAppendSurfaceEvent(event)) ctx.logger.info(`session ${session.id}: ${event.type} at seq ${event.seq}`)
  })
}
```

Client code reaches the same guard through `/types`:

```ts client
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'

export function transcriptEvents(events: readonly SessionEvent[]): SessionEvent[] {
  return events.filter(isAppendSurfaceEvent)
}
```

<a id="event-types-and-the-log-format"></a>

### Event types and the log format

`SessionEventMap` maps each event type to its payload, and `SessionEvent` is one committed log entry: `type`, `seq`, `time`, `data`, and, on message-producing events, `surfaceOp` with optional `sourceEventSeqs`. The map is merge-extensible: a package declares its own events by merging into it through `declare module '@deepseek-ai/dsh-session/types'`. A reader must recognize every event type unless the entry carries `ignorable: true`. The generated [persistence catalog](../../../docs/persistence-catalog.md) lists every event with its payload, and a changed declaration follows the [type acknowledgement procedure](../../../docs/cookbook/reviewing-persistence-type-changes.md).

Surface events (`system/message`, `developer/message`, `user/message`, `assistant/message`, `tool/result`) require `surfaceOp` in both typed events and append input. A replacement uses exactly `{ op: 'replace', startSeq, endSeq }`, with inclusive `SessionSeq` endpoints in current surface order. An Assistant message embeds its exact compact provider stream and forbids `sourceEventSeqs`. Known log-only events forbid both metadata fields and never produce a message.

`developer/message` stores tool-addition names and a `headerSeq` reference to an earlier `request/header`. The reference is required exactly when additions are present, and each name must identify exactly one complete schema in that header. Removals name the tool without a header reference. Historical headers remain available across restart, fork, and surface replacement; the current registry and latest header do not select an earlier addition's definition. `sourceEventSeqs` continues to describe derivation and replaced nodes.

`system/message` stores model-visible system text, including source-attributed admissions and the instructions rebuilt on the next model attempt after compaction. Optional source metadata identifies canonical section text separately from source-associated notices; adapters format the recorded blocks for provider requests. The [system-prompt package](../system-prompt/README.md) owns per-Session comparison and prompt assembly. Empty-content system nodes project to no message. The surface fold protects a `system/message` at node 0 from replacements except a system event replacing exactly that node; later system nodes may be shadowed by compaction.

### Identify sessions and log positions

`SessionId` is a type exported by the package root and `/types`. Apply it to an admitted string with `brandString<SessionId>(value)` from `dsh-brand`; branding does not validate or generate an id.

Session log positions use two numeric types. `SessionSeq` identifies an existing event or inclusive event watermark; `SessionLogOffset` identifies a gap, prefix length, or read boundary and may equal the event count. `SessionSeqCursor` adds the `-1` “no event yet” value, while `OptionalSessionSeq` uses `null` when absence is data. The constructors validate non-negative safe integers, and the brands disappear at runtime, so durable JSON and wire values remain ordinary numbers.

### Narrow events with type guards

Four guards report how an event relates to the model-visible surface.

| Guard | True when |
|---|---|
| `isSurfaceEligibleType(type)` | `type` is one of the five message-producing event types |
| `isSurfaceEvent(event)` | The event has such a type and carries `surfaceOp` |
| `isAppendSurfaceEvent(event)` | The event is a surface event whose `surfaceOp` is `'append'` |
| `isReplacementSurfaceEvent(event)` | The event is a surface event whose `surfaceOp` is a `replace` operation |

A human-facing transcript reads the events that `isAppendSurfaceEvent` accepts instead of the surface: a replacement removes the nodes it shadows from the surface, and those nodes are conversation the user already saw.

<a id="validate-events-headers-and-seeds"></a>

### Validate events, headers, and seeds

Each validator checks the value it receives against the format and throws on the first violation. None of them reads a live Session.

| Function | Checks |
|---|---|
| `validateSessionEventData(event, subject)` | The request-header fields, the developer role and tool-change blocks, and the tool failure metadata of one event |
| `validateSurfaceMetadata(event)` | The `surfaceOp` and `sourceEventSeqs` of one event, without the log it belongs to |
| `assertSourceEventReferences(event, shadowedSeqs)` | That `sourceEventSeqs` cites only earlier events and includes every node in `shadowedSeqs` |
| `adoptSessionEvent(event)` | What `validateSessionEventData` and `validateSurfaceMetadata` check, and the message of a message event; it deeply freezes that message in place and returns the same object |
| `snapshotSessionEvent(event)` | The same as `adoptSessionEvent`, on a `structuredClone` copy of the event |
| `checkSessionLog(id, header, seed, inheritedEventCount, mode)` | One header, its seed events, and the inherited cut; returns the `CheckSessionLogResult` that the array-backed Session data takes ownership of |

Append, seed/restore, and event adoption/snapshot reject any `header.system` and exactly empty optional request-header fields (`tools: []`, `adapterDefaults: {}`) instead of normalizing input. Tool-result `data.error` is allowed only when the first-class message has `isError === true`; failure identity remains optional. Adoption validates event-local metadata but not referenced history or replacement membership.

`checkSessionLog` checks only event envelopes, sequences, and inherited cuts. Surface replay is a separate step: constructing a Session replays the accepted events through a surface validator, while [`validateSessionLog`](../session-store/README.md#validate-a-log) in the Session Store runs both checks over a complete log without constructing a Session.

`buildSessionHeader(id, meta?)` builds the current-format header from caller-supplied `SessionHeaderMeta` fields for callers that create data through `ctx.sessionData.create(header, options?)` or write persistence directly; `createdAt` defaults to the current time and `isSeeded` to false. The result is neither validated nor frozen; the data provider validates it when it receives the header. `needsInheritedSeedMarker(header, events, inheritedEventCount)` reports whether a seeded log lacks `session/end-seed { inherited: true }` at its cut, the condition under which Session construction appends that marker to a borrowed seed; an earlier ancestor marker does not count.

<a id="derived-history"></a>

### Derived history

`deriveEventMessage(event, projectedMessages?)` returns the message that one event derives to, or `null` when the event produces none. The surface event types (`system/message`, `developer/message`, `user/message`, `assistant/message`, `tool/result`) supply their recorded message identities and content; empty-content system and developer nodes project to no message. Embedded Assistant streams and `assistant/attempt` events remain replay and diagnostic data only. Ordinary prompts and injected context project without automatic type- or source-specific wrappers. Producers own any framing in their recorded content. The Session Store [caches the derived history](../session-store/README.md#derived-history) of a live Session and applies message projections.

<a id="build-a-fork-seed"></a>

### Build a fork seed

`buildForkSeed(events, boundary)` places an inherited marker after the copied events, adds missing error tool results only for the open step, and closes that step and turn with a `forked` reason. Closed steps and turns remain unchanged, including historical missing results. The function does not check `boundary`: the caller passes the sequence number of an existing event in a log that is contiguous from zero. The returned array holds the source event objects themselves, followed by the new marker and closers. `SessionData.fork(childId, { at, meta? })` builds the child through `buildForkCreation` and the mounted `sessionData` provider.

<a id="close-an-interrupted-turn"></a>

### Close an interrupted turn

`interruptedTurnClosers(events)` returns the events that close the open tail turn of a stored log: an error `tool/result` for each tool request of the open step that has no result, then `step/end` when a step is open, then `turn/end` with reason `interrupted`. Their sequence numbers continue the log, and their time is that of the last stored event. A log without an open turn returns an empty array. The function changes nothing; the caller appends the returned events.

The error code is `TOOL_NOT_STARTED` when the log holds no `tool/call` for the request, and `TOOL_OUTCOME_UNKNOWN` when it holds the call without a result. [Model Experience](#model-experience) quotes the text of both results.

`ToolCallRecovery` provides the same tracking for a live step: a driver passes each committed event to `observe()` and reads the pending results from `results()` before it closes the step.

### Encode sequence ranges

`encodeSeqRanges(values)` and `decodeSeqRanges(value, maxEntries?)` convert a `sourceEventSeqs` list between its in-memory form and a shorter JSON form. Encoding replaces each run of three or more consecutive sequence numbers with an inclusive `[start, end]` pair, so `[1, 2, 3, 5, 6, 9]` becomes `[[1, 3], 5, 6, 9]`; a list that is not strictly increasing is returned as a copy without pairs. Decoding expands the pairs and throws a `TypeError` when the value is not an array, when an entry is neither a non-negative safe integer nor a `[start, end]` pair with `start <= end`, when the expanded list exceeds `maxEntries`, or when a list with pairs is not strictly increasing.

### Known event types

`KNOWN_SESSION_EVENT_TYPES` is the set of every `SessionEventMap` member declared in this repository. A reader refuses a log that contains an event type outside this set unless the event carries `ignorable: true`. `MESSAGE_PROJECTION_EVENT_TYPES` is the subset whose events change existing message content and therefore need a registered message projection. Both sets are generated into [`src/known-event-types.ts`](src/known-event-types.ts): `pnpm run gen-persistence-catalog` writes the file, and `pnpm run verify-persistence-catalog` rejects a stale one.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the package realizes the behavior above; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

The package contains the definitions that every writer and reader of a Session log shares, and no object that owns a log. Each function takes the events or the header it works on as arguments; `ToolCallRecovery` is the one class with mutable state, and it keeps pending tool requests, not events. The package never imports the Session Store, at run time or in a type position, so a consumer of these definitions does not load the implementation of the store.

Each model attempt that reaches settlement commits one event: `assistant/message` carries the assembled model-visible message plus its compact timed stream, while `assistant/attempt` retains a failed, retried, cancelled, or stream-error attempt without adding model history. A hard process loss before settlement leaves no durable attempt stream.

### Interfaces and classes

`interface Session` and `interface SessionStore` are the types of every Session-typed parameter, every `session/*` event payload, and `ctx.sessions`. The Session Store declares the classes that implement them under the same names, and the member documentation is on the interfaces ([`src/session.ts`](src/session.ts), [`src/store.ts`](src/store.ts)). `Session.fromData(data, options)` is the retained static class constructor; `SessionStore.prepareFromData(data, options)` is contributed to the interface by the data package's module augmentation. [Interface and class names](../session-store/README.md#interface-and-class-names) covers a file that uses both, and the [Agent Note](../../../.agents/notes/implemented/architecture/2026-12-01-session-definitions-and-session-store.md) records why an interface types the service.

### Request headers

`request/header` stores a full canonical snapshot of the non-history request envelope with reason `initial`, `resume`, `change`, or `series`. An explicit message-series start, a surface replacement, or a plugin-owned message change writes a `series` snapshot when the envelope is unchanged; a simultaneous change uses `startsSeries: true`. Same-series steps, retries, and ordinary later turns inherit the latest snapshot. `adapterDefaults` distinguishes values resolved by the adapter from explicit settings. This self-contained record supports partial-window rendering and exact reconstruction at the cost of growth per message series; the [reconstructable-requests Agent Note](../../../.agents/notes/implemented/architecture/2026-07-05-reconstructable-requests.md) owns the detail. The Session Store [reconstructs the header](../session-store/README.md#the-request-header) from these events.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Root entry: re-exports, the declarations of `Context.sessions`, the `session/*` events, and the Typert lookup, `adoptSessionEvent`, `snapshotSessionEvent` |
| [`src/types.ts`](src/types.ts) | `SessionEventMap`, `SessionEvent`, `UserMessage`, `SessionHeader`, `TurnEndReasonMap`; the `/types` entry |
| [`src/session.ts`](src/session.ts), [`src/store.ts`](src/store.ts) | `interface Session` and `interface SessionStore` |
| [`src/surface.ts`](src/surface.ts) | Type guards, `deriveEventMessage`, event-data and surface-metadata validators, surface types |
| [`src/validation.ts`](src/validation.ts) | Header, event-envelope, sequence, and inherited-cut validation shared by Session construction and `validateSessionLog`; header construction |
| [`src/fork.ts`](src/fork.ts), [`src/fork-error.ts`](src/fork-error.ts) | `buildForkSeed`; `SessionForkError` and its codes |
| [`src/repair.ts`](src/repair.ts) | Shared tool-result recovery for failed steps, interrupted logs, and fork seeds |
| [`src/seq-ranges.ts`](src/seq-ranges.ts) | Range form of `sourceEventSeqs` lists |
| [`src/known-event-types.ts`](src/known-event-types.ts) | Generated sets of known and message-projection event types |

### Shared recovery

`ToolCallRecovery` tracks unanswered requests from committed events without retaining event history. AgentLoop observes live steps; crash recovery and fork-seed construction replay their prefixes through `openTurnClosers`. Live failures and crash recovery use interrupted-result wording by default; fork construction passes the fork cause to select its distinct retry guidance. The caller appends recovery results before closing the step ([reference](../agent-loop/README.md)).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

The package-level contract is enough for most consumers; read these when you need the surrounding domain.

- [Session Store](../session-store/README.md) — the plugin that provides `ctx.sessions`: creating, appending to, reading, forking, and flushing sessions.
- [Session subsystem](../../../docs/subsystems/session.md) — the full event vocabulary, surface types, and generated service API.
- [Generated persistence catalog](../../../docs/persistence-catalog.md) — every session event with its payload and declaration site.
- [Core group map](../README.md) — how the core packages compose.
- [Session definitions and the Session Store are separate packages](../../../.agents/notes/implemented/architecture/2026-12-01-session-definitions-and-session-store.md) — which export lives in which package, and why.

-----

<a id="model-experience"></a>
## Model Experience

### Tool-result recovery and fork results

#### What the model sees

If recovery finds an assistant tool request with no durable `tool/call`, its synthetic `TOOL_NOT_STARTED` result says `The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.` If a durable `tool/call` has no result, its `TOOL_OUTCOME_UNKNOWN` result says `The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown. Decide whether to retry from the tool semantics: retry only if the operation is read-only or idempotent; if it may have side effects, first verify external state or ask the user. Do not retry blindly.` Fork-generated results describe only the inherited records: the parent may have started or completed a call after the selected event. `TOOL_NOT_STARTED` means the prefix contains no start record; `TOOL_OUTCOME_UNKNOWN` means it contains a start but no result. Both tell the model to retry only read-only or idempotent operations without further checks; operations with side effects require external verification or user input. See the [fork reference](src/fork.ts).

#### Token effect

Zero tokens in an intact session. Each repaired call adds its retained risk-specific error text to later requests.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the Session definitions need special care. They are current package constraints, not a task backlog.

- **`SESSION_FORMAT_VERSION` names the [current logical representation](../../../docs/session-format-status.md)** — the current reader rejects retired `header.system` and validates `system/message` payloads and protected-head rewrites. Historical headers and events belong to adjacent format packages; the [adjacent migration chain](../../session/session-format-catalog/README.md) converts supported history before constructing `Session`, and the write-open path publishes only the current-format successor. Equal-version unknown events require the envelope's explicit `ignorable` marker, which does not promise safe structural migration ([mechanism](../../../.agents/notes/implemented/architecture/2026-08-31-released-session-format-migrations.md)). [Reader compatibility](../../../.agents/notes/implemented/process/2026-10-08-session-reader-compatibility-review.md) determines whether a change needs a version increase.
- **`TurnEndReasonMap` omits the ACP-named `refusal` / `max_turn_requests` variants** — producer-gated: they land when an adapter or the loop first emits them.
- **`/types` is the Client entry and not a types-only module** — Client code cannot import the root ([Entry points](#entry-points)), so `src/types.ts` re-exports the functions of `src/surface.ts`, and every module that `/types` loads must stay free of `node:` imports.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
