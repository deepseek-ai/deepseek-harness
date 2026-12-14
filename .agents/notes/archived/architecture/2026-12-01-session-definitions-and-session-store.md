# Agent Note: Session definitions and the Session Store are separate packages

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-session-definitions-and-session-store.zh.md)

## Problem

`@deepseek-ai/dsh-session` was at once the package almost every other package imports and the plugin that provides `ctx.sessions`. One root entry exported the event types, the brand constructors, the event type guards, and the validators together with the `Session` class, the `SessionStore` service, and the incremental fold behind `session.surface`.

487 production source files imported the package when it was split. What they used:

| What the file used | Files |
|---|---|
| Types only | 407 |
| Brand constructors, constants, type guards, validators, or other pure functions, and nothing from the service | 56 |
| `Session`, `SessionStore`, or logic that belongs to them | 24 |

Three costs followed from one package holding both.

- **Every consumer depended on the service implementation.** 463 of the 487 files used nothing from the service, yet each of them declared, type-checked against, and on the Host loaded the module that defines it.
- **The Session type was a class.** `ctx.sessions` and every `Session`-typed parameter named the concrete classes. A class with private members is a nominal type, so no other implementation and no test double could satisfy a `Session` parameter, and a package could not name the type without importing the implementation.
- **The entries worked around the mixed root.** The root entry was the plugin entry and the library entry in one module. Client code cannot import it, because it declares the Host type of `Context.sessions` while the Client declares its own. `/types`, `/surface`, and `/fork` existed to offer pieces of the root without the rest of it.

## Decision

The package is two packages.

- **[`@deepseek-ai/dsh-session`](../../../../packages/core/session/README.md)** keeps its name and its place at `packages/core/session`. It holds the definitions: every type, the three declaration merges, the constants, the error type, the type guards, the validators, and the pure functions that other packages call. It is a library and is not loaded as a plugin.
- **[`@deepseek-ai/dsh-session-store`](../../../../packages/core/session-store/README.md)** lives at `packages/core/session-store`. It is the plugin that provides `ctx.sessions`. It holds `Session`, `SessionStore`, `SurfaceManager`, and the logic only those three use.

The Session Store imports the definition package. The definition package never imports the Session Store, at run time or in a type position.

`Session` and `SessionStore` each exist twice under one name. The definition package declares `interface Session` and `interface SessionStore`. The Session Store declares `class Session`, which implements the first, and `class SessionStore`, which implements the second. `Context.sessions`, every event payload, and every consumer signature name the interfaces.

The composition row with id `session` names `@deepseek-ai/dsh-session-store`.

## Placement rules

Each run-time export is placed by the first rule that matches it.

1. **The core goes to the Session Store.** `Session`, `SessionStore`, and `SurfaceManager` are the service. `SessionPreparation` wraps one `Session` and goes with them.
2. **Definitions that exist for other packages stay.** Constants, brand constructors, the error type, and type guards are how other packages read and name Session data. They stay in the definition package.
3. **Validators stay.** A validator checks one event, one header, or one seed against the rules of the format. It is pure, it does not depend on the core, and both the core and other packages call it.
4. **A function with its own entry stays.** `buildForkSeed` had the `/fork` entry, and the type guards, the validators, and `deriveEventMessage` had the `/surface` entry, so that callers could import them without the `Session` class. Whatever such a function calls stays with it. The core itself, and `foldSurface`, which shares its private fold functions with `SurfaceManager`, are the exceptions.
5. **Logic only the core uses goes to the Session Store.** A function called by the core and by other packages also goes there unless rule 3 or rule 4 keeps it: it is part of how the core computes, and it changes with the core.
6. **Everything else stays.** A function the core does not call is not moved.

Rule 5 is why a pure function with outside callers can still move. `canonicalHeader` and `headerEquals` are pure, and `agent-loop` and `token-meter` call them. `Session` folds its request header through `foldRequestHeader`, which is built on `canonicalHeader`, so the three request-header functions are one unit that belongs to the core. `pluginRecordOf` is pure and the core does not call it, but it reads what `appendPluginRecord` writes and shares the record-name grammar with it, so the pair stays together.

Rule 3 has one exception. `validateSessionLog` runs every check that constructing a Session performs, and its body constructs a `SurfaceManager` to do so. It goes to the Session Store. The checks it runs, `checkSessionLog` and the header and seed validators, stay in the definition package and receive the validator they drive as a parameter.

## Placing a new export

Each row is a hypothetical run-time export and the first rule that matches it.

| Addition | Deciding rule | Package |
|---|---|---|
| A class that wraps one `Session` and owns its disposal | 1: it wraps one `Session`, as `SessionPreparation` does | Session Store |
| An error class that `SessionData.fork` throws and callers match with `instanceof` | 2: an error type, as `SessionForkError` is for data forks | definition package |
| A check of a new header field that `checkSessionLog` runs and `session-persistence` also calls | 3: a validator stays although the core calls it | definition package |
| A function that `buildForkSeed` calls to close an open step | 4: what `buildForkSeed` calls stays with it, as `ToolCallRecovery` does | definition package |
| A function that `Session` calls to fold a new request-header event and that `token-meter` also calls | 5: it is part of how the core computes, as `canonicalHeader` is | Session Store |
| A pure function over committed events that `session-query` calls and the core does not | 6: it stays, as `interruptedTurnClosers` does | definition package |

The paragraphs under [Placement rules](#placement-rules) decide the two exports that the rule order alone does not: `pluginRecordOf`, placed with `appendPluginRecord` by rule 5, and `validateSessionLog`, the exception to rule 3.

## Where each export lives

The definition package keeps these run-time exports.

| Export | Kind | Rule | Callers |
|---|---|---|---|
| `SessionId`, `SessionSeq`, `SessionLogOffset` | brand constructors | 2 | Most packages, Client code included |
| `SESSION_FORMAT_VERSION` | constant | 2 | The persistence, format, and import packages |
| `KNOWN_SESSION_EVENT_TYPES` | generated constant | 2 | The validators; the persistence packages, `session-format-catalog`, `session-log-deepseek` |
| `MESSAGE_PROJECTION_EVENT_TYPES` | generated constant | 2 | The fold in the Session Store |
| `TOOL_OUTCOME_UNKNOWN`, `TOOL_NOT_STARTED` | constants | 2 | `ToolCallRecovery`; `user-questions` |
| `SessionForkError` | error type | 2 | Thrown by `SessionData.fork` |
| `isSurfaceEligibleType`, `isSurfaceEvent`, `isAppendSurfaceEvent`, `isReplacementSurfaceEvent` | type guards | 2 | The Client UI packages; `session-controller`, `message-feedback`, `token-meter`, `session-query`, `agent-loop` |
| `validateSessionEventData`, `validateSurfaceMetadata` | validators | 3 | The core, when it appends and when it folds; `adoptSessionEvent`; seed validation; Client code in `session-controller` |
| `assertSourceEventReferences` | validator | 3 | `validateSurfaceMetadata`; the fold in the Session Store |
| `checkSessionLog` | validator | 3 | Session data providers; `validateSessionLog` |
| `buildSessionHeader`, `needsInheritedSeedMarker` | header and seed functions | 3 | `SessionDataService.create`, `buildForkCreation`; Session Store validation |
| `adoptSessionEvent`, `snapshotSessionEvent` | validate and freeze one event | 3 | `session-persistence`; `session-query` |
| `deriveEventMessage` | pure function | 4 | `SurfaceManager`; `token-meter`, `message-feedback` |
| `buildForkSeed` | pure function | 4 | `buildForkCreation`; `session-controller`, `client-ui-sidechat` |
| `ToolCallRecovery` | class with state | 4 | The open-turn repair that `buildForkSeed` runs; `agent-loop` |
| `interruptedTurnClosers` | pure function | 6 | `agent-loop`, `session-query` |
| `encodeSeqRanges`, `decodeSeqRanges` | pure functions | 6 | Tests and scripts |

The Session Store has these run-time exports.

| Export | Kind | Rule | Callers |
|---|---|---|---|
| `SessionStore` (default export) | Cordis service | 1 | Composition rows; tests |
| `Session` | class | 1 | `SessionStore`; `Session.fromData` callers; tests |
| `SessionPreparation` | class | 1 | `agent-loop` |
| `appendPluginRecord` | function that appends to a Session | 5 | The experimental packages that own plugin records |
| `pluginRecordOf` | pure function | 5 | The same packages; `action-cards` |
| `foldSurface` | pure function | 4, exception | `session-query` |
| `canonicalHeader`, `headerEquals` | pure functions | 5 | `agent-loop`, `token-meter` |
| `foldRequestHeader` | pure function | 5 | `Session` |
| `validateSessionLog` | function | 3, exception | `deepseek-chat-import`, `session-query`, `session-format-catalog`, `session-persistence-jsonl` |

`SurfaceManager` is not exported. `session.surface` exposes it through `interface SessionSurface` from the definition package.

The Session Store exports one type-only name, `SessionPreparationOptions`, the options of `SessionPreparation`. Every other type-only export of the two packages is in the definition package.

[verify-plugin-record-callers](../../../../scripts/verify-plugin-record-callers.ts) rejects a production caller of `appendPluginRecord` outside `packages/experimental/` and exempts the owning module, the Session Store's `src/index.ts`.

`MESSAGE_PROJECTION_EVENT_TYPES` is read only by the fold in the Session Store. It stays in the definition package because [gen-persistence-catalog.ts](../../../../scripts/gen-persistence-catalog.ts) writes it into the same generated file as `KNOWN_SESSION_EVENT_TYPES`, and one generated file has one owner.

`ToolCallRecovery` holds state and still stays in the definition package: `buildForkSeed` closes an open turn through it, and rule 4 keeps what `buildForkSeed` calls.

## Where each declaration lives

A top-level declaration that no entry exports is placed with the code that refers to it. *Used by* names the top-level declarations of the same package that refer to it. *Placed with* names the entry exports, or `SurfaceManager`, that reach it through those references, and the rule that places them; for a declaration merge, it names the entry that carries the merge. *File export* marks a declaration that its file exports and no entry re-exports.

The definition package has 32 such declarations, three of them declaration merges, and the Session Store has 27.

The definition package, `packages/core/session/src`:

| Declaration | Kind | File | Used by | Placed with |
|---|---|---|---|---|
| `declare module '@deepseek-ai/cordis'` | declaration merge | `index.ts` | — | The root entry: it types `Context.sessions` and the `session/created`, `session/disposed`, `session/event`, and `session/flush` events for the Host |
| `declare module '@deepseek-ai/dsh-typert-protocol'` | declaration merge | `index.ts` | — | The root entry: `TypertLookupMap.session` names `interface Session`, which `/types` does not export |
| `OpenTurnCloseCause` | type, file export | `repair.ts` | `openTurnClosers`, `ToolCallRecovery` | `buildForkSeed`, `ToolCallRecovery` (rule 4); `interruptedTurnClosers` (rule 6) |
| `CLOSER_TEXT` | constant | `repair.ts` | `ToolCallRecovery` | `ToolCallRecovery` (rule 4) |
| `openTurnClosers` | function, file export | `repair.ts` | `buildForkSeed`, `interruptedTurnClosers` | `buildForkSeed` (rule 4); `interruptedTurnClosers` (rule 6) |
| `EncodedSeq` | type, file export | `seq-ranges.ts` | `encodeSeqRanges` | `encodeSeqRanges` (rule 6) |
| `isStrictlyIncreasing` | function | `seq-ranges.ts` | `encodeSeqRanges`, `decodeSeqRanges` | `encodeSeqRanges`, `decodeSeqRanges` (rule 6) |
| `assertSeq` | function | `seq-ranges.ts` | `decodeSeqRanges` | `decodeSeqRanges` (rule 6) |
| `SURFACE_EVENT_TYPES` | constant | `surface.ts` | `isSurfaceEligibleType`, `isSurfaceEvent`, `validateSessionEventData` | `isSurfaceEligibleType`, `isSurfaceEvent` (rule 2); `validateSessionEventData` (rule 3) |
| `isRecord` | function | `surface.ts` | `validateSessionEventData` | `validateSessionEventData` (rule 3) |
| `isEventSeq` | function | `surface.ts` | `validateSessionEventData`, `assertSourceEventReferences`, `isReplaceOp` | `validateSessionEventData`, `assertSourceEventReferences`, `validateSurfaceMetadata` (rule 3) |
| `isReplaceOp` | function | `surface.ts` | `surfaceOpOf` | `validateSurfaceMetadata` (rule 3) |
| `surfaceOpOf` | function | `surface.ts` | `validateSurfaceMetadata` | `validateSurfaceMetadata` (rule 3) |
| `declare module '@deepseek-ai/dsh-typert-protocol'` | declaration merge | `types.ts` | — | `/types`: `TypertResourceMap.session` and `RemoteErrorDetailsMap['session/not-found']` name only `SessionId`, and Client code compiles against them |
| `validateSessionHeader` | function | `validation.ts` | `validateRestoredSessionHeader`, `snapshotSessionHeader` | `checkSessionLog` (rule 3) |
| `validateRestoredSessionHeader` | function, file export | `validation.ts` | `checkSessionLog` | `checkSessionLog` (rule 3) |
| `snapshotSessionHeader` | function, file export | `validation.ts` | `checkSessionLog` | `checkSessionLog` (rule 3) |
| `assertSessionEventEnvelope` | function | `validation.ts` | `validateSeedEvent` | `checkSessionLog` (rule 3) |
| `assertCurrentLlmShape` | function | `validation.ts` | `assertSessionEventEnvelope` | `checkSessionLog` (rule 3) |
| `assertAssistantSettlementShape` | function | `validation.ts` | `assertCurrentLlmShape` | `checkSessionLog` (rule 3) |
| `allowedAdapterKeys` | constant | `validation.ts` | `assertAdapterDefaults` | `checkSessionLog` (rule 3) |
| `assertAdapterDefaults` | function | `validation.ts` | `assertCurrentLlmShape` | `checkSessionLog` (rule 3) |
| `isMessageEventType` | function | `validation.ts` | `assertCurrentLlmShape`, `assertMessageEventShape` | `adoptSessionEvent`, `checkSessionLog` (rule 3) |
| `MESSAGE_ROLE_BY_TYPE` | constant | `validation.ts` | `assertMessageEventShape` | `adoptSessionEvent`, `checkSessionLog` (rule 3) |
| `assertSystemSectionMetadata` | function | `validation.ts` | `assertMessageEventShape` | `adoptSessionEvent`, `checkSessionLog` (rule 3) |
| `assertMessageEventShape` | function, file export | `validation.ts` | `adoptSessionEvent`, `assertCurrentLlmShape` | `adoptSessionEvent`, `checkSessionLog` (rule 3) |
| `hasProviderModel` | function | `validation.ts` | `assertCurrentLlmShape`, `assertMessageEventShape` | `adoptSessionEvent`, `checkSessionLog` (rule 3) |
| `validateSeedEvent` | function, file export | `validation.ts` | `acceptSeedEvents` | `checkSessionLog` (rule 3) |
| `replaySurfaceEvent` | function, file export | `validation.ts` | `acceptSeedEvents` | `checkSessionLog` (rule 3) |
| `acceptSeedEvents` | function, file export | `validation.ts` | `checkSessionLog` | `checkSessionLog` (rule 3) |
| `isInheritedSeedMarker` | function | `validation.ts` | `needsInheritedSeedMarker`, `validateInheritedCut` | `needsInheritedSeedMarker`, `checkSessionLog` (rule 3) |
| `validateInheritedCut` | function, file export | `validation.ts` | `checkSessionLog` | `checkSessionLog` (rule 3) |

Of these file exports, `fork.ts` imports `openTurnClosers`, `index.ts` imports `assertMessageEventShape`, and `tests/repair.spec.ts` imports `openTurnClosers` and `OpenTurnCloseCause`. No file imports the other seven.

The Session Store, `packages/core/session-store/src`:

| Declaration | Kind | File | Used by | Placed with |
|---|---|---|---|---|
| `SessionCallback` | type | `index.ts` | `collectSessionCallbacks`, `invokeContainedSessionObservers` | `Session`, `SessionStore` (rule 1) |
| `collectSessionCallbacks` | function | `index.ts` | `Session`, `SessionStore` | `Session`, `SessionStore` (rule 1) |
| `invokeContainedSessionObservers` | function | `index.ts` | `Session`, `SessionStore` | `Session`, `SessionStore` (rule 1) |
| `SessionEntry` | interface | `index.ts` | `Session`, `SessionStore`, `attachments` | `Session`, `SessionStore` (rule 1) |
| `attachments` | constant | `index.ts` | `Session`, `SessionStore` | `Session`, `SessionStore` (rule 1) |
| `PLUGIN_RECORD_TYPE` | constant | `index.ts` | `isPluginRecordType` | `Session` (rule 1); `pluginRecordOf` (rule 5) |
| `isPluginRecordType` | function | `index.ts` | `assertPluginRecordEvent`, `pluginRecordOf` | `Session` (rule 1); `pluginRecordOf` (rule 5) |
| `assertPluginRecordEvent` | function | `index.ts` | `Session` | `Session` (rule 1) |
| `commitPluginRecord` | `let` binding | `index.ts` | `Session`, `appendPluginRecord` | `Session` (rule 1); `appendPluginRecord` (rule 5) |
| `snapshotAppend` | function | `index.ts` | `Session`, `createAppendEvent` | `Session` (rule 1) |
| `createAppendEvent` | function | `index.ts` | `Session` | `Session` (rule 1) |
| `sameSchema` | function | `request-header.ts` | `headerEquals` | `headerEquals` (rule 5) |
| `isRecord` | function | `surface.ts` | `assertDeveloperHeader` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `SurfaceFoldState` | interface | `surface.ts` | `SurfaceManager`, `createFoldState`, `replacementRange`, `assertSystemHeadRewrite`, `planSurfaceEvent`, `applySurfaceEvent`, `applySurfacePlan` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `SurfaceReplacePlan` | interface | `surface.ts` | `SurfacePlan`, `replacementRange` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `SurfacePlan` | type | `surface.ts` | `SurfaceManager`, `planSurfaceEvent`, `applySurfacePlan` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `createFoldState` | function | `surface.ts` | `SurfaceManager`, `foldSurface` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `assertDeveloperHeader` | function | `surface.ts` | `planSurfaceEvent` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `replacementRange` | function | `surface.ts` | `planSurfaceEvent` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `isDeepEqualJson` | function | `surface.ts` | `assertToolResultRewrite` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `assertToolResultRewrite` | function | `surface.ts` | `planSurfaceEvent` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `assertSystemHeadRewrite` | function | `surface.ts` | `planSurfaceEvent` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `planSurfaceEvent` | function | `surface.ts` | `SurfaceManager`, `applySurfaceEvent` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `applySurfaceEvent` | function | `surface.ts` | `SurfaceManager`, `foldSurface` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `applySurfacePlan` | function | `surface.ts` | `SurfaceManager`, `applySurfaceEvent` | `SurfaceManager` (rule 1); `foldSurface` (rule 4, exception) |
| `SurfaceManager` | class, file export | `surface.ts` | `Session`, `validateSessionLog` | Rule 1: it is the core, and `Session` and `validateSessionLog` construct it |
| `ToolHistoryProjection` | class, file export | `tool-history.ts` | `Session` | `Session` (rule 1) |

Of these file exports, `index.ts` imports both and `validation.ts` imports `SurfaceManager`. `tests/surface.spec.ts` and `tests/message-projections.spec.ts` import `SurfaceManager` from `src`, and `tests/tool-history.spec.ts` imports `ToolHistoryProjection`.

## Source files

| File before the split | After the split |
|---|---|
| `index.ts` | Renamed to the Session Store's `src/index.ts`, which keeps `Session`, `SessionStore`, the plugin record functions, and their private helpers. The definition package has a new `src/index.ts` with the re-exports, the Cordis and `TypertLookupMap` declaration merges, `adoptSessionEvent`, and `snapshotSessionEvent`. |
| `surface.ts` | Stays in the definition package with the type guards, `deriveEventMessage`, the three validators, and the public types. The fold functions, `foldSurface`, and `SurfaceManager` are in the Session Store's `src/surface.ts`. |
| `validation.ts` | Stays in the definition package. `validateSessionLog` is in the Session Store's `src/validation.ts`. |
| `request-header.ts`, `tool-history.ts`, `preparation.ts` | Renamed into the Session Store. |
| `types.ts`, `known-event-types.ts`, `fork.ts`, `fork-error.ts`, `repair.ts`, `seq-ranges.ts` | Stay in the definition package without change, except that `types.ts` re-exports `surface.ts`. |
| — | `session.ts` and `store.ts` in the definition package declare `interface Session` and `interface SessionStore`. |

A test file lives with the code it exercises. A test that constructs `Session`, `SessionStore`, or `SurfaceManager` is in the Session Store.

## Tests

Vitest runs the 24 `.spec.ts` files. The two `.type-test.ts` files hold no run-time tests; `pnpm run typecheck` compiles them through `tsconfig.host.json`.

| File | Package | What it exercises |
|---|---|---|
| `append.type-test.ts` | definition package | Types of single and multiple `append` input on `interface Session` |
| `gen-persistence-catalog.spec.ts` | definition package | Failure paths of [gen-persistence-catalog.ts](../../../../scripts/gen-persistence-catalog.ts), which writes `known-event-types.ts` |
| `json.spec.ts` | definition package | `snapshotJsonValue` and `isJsonValue` from `@deepseek-ai/dsh-util-values` |
| `repair.spec.ts` | definition package | `ToolCallRecovery`, `openTurnClosers`, and `interruptedTurnClosers` |
| `seq-ranges.spec.ts` | definition package | `encodeSeqRanges` and `decodeSeqRanges` |
| `append.spec.ts` | Session Store | `Session.append` with several events |
| `canonical-envelopes.spec.ts` | Session Store | Canonical event payloads and surface metadata on every entry path, `adoptSessionEvent` and `snapshotSessionEvent` included |
| `check-session-log.spec.ts` | Session Store | Malformed Session headers, seeds, and inherited cuts rejected by `checkSessionLog` |
| `derived-cache.spec.ts` | Session Store | The derived-message cache and `Session.deriveEventMessage` |
| `developer-header.spec.ts` | Session Store | Developer request-header references through append, restore, fork, and `foldSurface` |
| `fork.spec.ts` | Session Store | retained seeded-child and open-tail close behavior through data construction |
| `message-projections.spec.ts` | Session Store | Registered message projections in live Sessions and in `foldSurface` |
| `plugin-records.spec.ts` | Session Store | `appendPluginRecord` and `pluginRecordOf` |
| `plugin-records.type-test.ts` | Session Store | Payload and record-name types of `appendPluginRecord` and `pluginRecordOf` |
| `preparation.spec.ts` | Session Store | `SessionPreparation` disposal |
| `properties.spec.ts` | Session Store | Properties over generated logs: deterministic derivation, contiguous `seq`, replay from a seed |
| `request-header.spec.ts` | Session Store | `canonicalHeader`, `headerEquals`, `foldRequestHeader`, and `Session.requestContext` |
| `scoped.spec.ts` | Session Store | Scoped dispatch of Session events and `ctx.sessions.flush` |
| `sequence-types.spec.ts` | Session Store | `SessionSeq`, `SessionLogOffset`, and the other log positions at restore and fork |
| `session-log.spec.ts` | Session Store | `validateSessionLog`, `buildSessionHeader`, and `needsInheritedSeedMarker` |
| `session.spec.ts` | Session Store | `Session` construction, seeding, appends, and derivation; `SessionStore` creation, entry, announcement, and detachment |
| `store-construction.spec.ts` | Session Store | `prepare` and synchronous `create` construction and owner effect lifecycle |
| `store-membership.spec.ts` | Session Store | Write access of a Session as the store announces and releases it |
| `surface.spec.ts` | Session Store | `foldSurface`, `SurfaceManager`, surface options of `Session.append`, and the surface type guards |
| `tool-history.spec.ts` | Session Store | `Session.toolHistory` and `ToolHistoryProjection` |
| `typert.spec.ts` | Session Store | The `session` Typert lookup in either service load order |

The definition package's tests construct no `Session`, so the Session Store's tests exercise most of the definition package's other run-time exports: the type guards in `surface.spec.ts`, `adoptSessionEvent` and `snapshotSessionEvent` in `canonical-envelopes.spec.ts`, `buildSessionHeader` and `needsInheritedSeedMarker` in `session-log.spec.ts`, `SessionForkError` in `session-data.spec.ts` and `persisted.spec.ts`, and the validators through Session construction and appends.

## Entry points

The definition package has two entries.

| Entry | Exports | Who imports it |
|---|---|---|
| `@deepseek-ai/dsh-session` | Everything `/types` exports; the two interfaces and the other type exports of `src/index.ts`; the declaration merges; and every other run-time export in the first table under [Where each export lives](#where-each-export-lives) | Host code |
| `@deepseek-ai/dsh-session/types` | Everything `types.ts` declares, and everything `surface.ts` exports: the type guards, `validateSessionEventData`, `validateSurfaceMetadata`, `assertSourceEventReferences`, `deriveEventMessage`, and the public types of the message sequence | Client code, and any package that needs only these |

The root entry carries `declare module '@deepseek-ai/cordis'` with the Host type of `Context.sessions`. The Client declares `Context.sessions` with its own type in [session-controller](../../../../packages/api/session-controller/src/client/index.ts), and two declarations of one property with different types cannot enter one compilation. Client code therefore imports `/types` and never the root.

`/types` is the one entry that Client code can import. `packages/AGENTS.md` asks that `src/types.ts` hold only types. This file is an exception to that rule, as it already was for the brand constructors: it re-exports the functions in `surface.ts`.

The `/surface` and `/fork` entries do not exist. They isolated functions from the `Session` class, and the class is no longer in the package.

The Session Store has one entry, its root. It default-exports `SessionStore`, as a service package does.

## Importing from the two packages

In the table, *root* is `@deepseek-ai/dsh-session`, `/types` is `@deepseek-ai/dsh-session/types`, and *store* is `@deepseek-ai/dsh-session-store`. Client code imports from `/types` only. A name that the root and `/types` both export is one declaration.

The root exports 72 names, 27 of them at run time. `/types` exports 45 of those names, 12 of them at run time. The Session Store exports 12 names, 11 of them at run time, and two of those, `default` and `SessionStore`, are one class.

| Import | Kind | Specifier |
|---|---|---|
| `SessionId` | brand constructor and type | root, `/types` |
| `SessionSeq` | brand constructor and type | root, `/types` |
| `SessionLogOffset` | brand constructor and type | root, `/types` |
| `SESSION_FORMAT_VERSION` | constant | root, `/types` |
| `KNOWN_SESSION_EVENT_TYPES` | generated constant | root |
| `MESSAGE_PROJECTION_EVENT_TYPES` | generated constant | root |
| `TOOL_OUTCOME_UNKNOWN` | constant | root |
| `TOOL_NOT_STARTED` | constant | root |
| `SessionForkError` | error type | root |
| `isSurfaceEligibleType` | type guard | root, `/types` |
| `isSurfaceEvent` | type guard | root, `/types` |
| `isAppendSurfaceEvent` | type guard | root, `/types` |
| `isReplacementSurfaceEvent` | type guard | root, `/types` |
| `validateSessionEventData` | validator | root, `/types` |
| `validateSurfaceMetadata` | validator | root, `/types` |
| `assertSourceEventReferences` | validator | root, `/types` |
| `checkSessionLog` | validator | root |
| `buildSessionHeader` | header function | root |
| `needsInheritedSeedMarker` | seed function | root |
| `adoptSessionEvent` | validates and freezes one event | root |
| `snapshotSessionEvent` | validates and freezes a copy of one event | root |
| `deriveEventMessage` | pure function | root, `/types` |
| `buildForkSeed` | pure function | root |
| `ToolCallRecovery` | class with state | root |
| `interruptedTurnClosers` | pure function | root |
| `encodeSeqRanges` | pure function | root |
| `decodeSeqRanges` | pure function | root |
| `SessionStore` | Cordis service class, the default export and a named export | store |
| `Session` | class | store |
| `SessionPreparation` | class | store |
| `appendPluginRecord` | function that appends to a Session | store |
| `pluginRecordOf` | pure function | store |
| `foldSurface` | pure function | store |
| `canonicalHeader` | pure function | store |
| `headerEquals` | pure function | store |
| `foldRequestHeader` | pure function | store |
| `validateSessionLog` | function | store |
| `SessionSeqCursor`, `OptionalSessionSeq` | sequence types | root, `/types` |
| `SessionHeader`, `SessionHeaderMeta`, `SessionOrigin` | header types | root, `/types` |
| `EpochHeader`, `RequestContext`, `RequestHeaderReason` | request-header types | root, `/types` |
| `SessionEventMap`, `SessionEventType`, `SessionEvent`, `SessionEventInput` | event types | root, `/types` |
| `SurfaceEventType`, `SurfaceEvent`, `SurfaceOp`, `SurfaceIntent` | surface event types | root, `/types` |
| `TurnEndReasonMap`, `TurnEndReason`, `TurnEndCancelCause`, `AgentCancelCause` | turn-end types | root, `/types` |
| `SessionConstructionOptions`, `SessionSeedEventState` | construction and seed-state types | root, `/types` |
| `PluginRecordType`, `PluginRecordMap`, `PluginRecord` | plugin record types | root, `/types` |
| `SessionSurface`, `SystemSurfaceNode`, `SurfaceFoldResult`, `SurfaceFoldReplacement` | surface and fold result types | root, `/types` |
| `SessionMessageProjection`, `SessionMessageProjectionContext` | message projection types | root, `/types` |
| `Session`, `SessionStore` | the two interfaces | root |
| `SessionForkErrorCode`, `SessionSeedMode`, `SurfaceTransitionValidator`, `CheckSessionLogResult` | error code and validator types | root |
| `AssistantMessage`, `DeveloperMessage`, `SystemMessage`, `ToolResultMessage`, `UserMessage` | message types re-exported from `@deepseek-ai/dsh-llm` | root |
| `SessionPreparationOptions` | options of `SessionPreparation` | store |

The `exports` field of each manifest maps the specifiers to files:

| Specifier | Resolves to |
|---|---|
| `@deepseek-ai/dsh-session` | `lib/index.js`, the tsdown bundle of the compiled `src/index.ts`; types from `lib/types/index.d.ts` |
| `@deepseek-ai/dsh-session/types` | `lib/types/types.js`, the unbundled compiler output of `src/types.ts`; types from `lib/types/types.d.ts` |
| `@deepseek-ai/dsh-session-store` | `lib/index.js`, the tsdown bundle of the compiled `src/index.ts`; types from `lib/types/index.d.ts` |
| `@deepseek-ai/dsh-session-store/locale/*.json` | The plugin metadata in `locale/` |
| `@deepseek-ai/dsh-session/src/*`, `@deepseek-ai/dsh-session-store/src/*` | The source files. No production file imports through them; a test of `session-format-catalog` imports `MESSAGE_PROJECTION_EVENT_TYPES` from `@deepseek-ai/dsh-session/src/known-event-types.ts`. |

## Interfaces and classes

`interface Session` lists the public instance members of the class. `Session.fromData` is a static member of the class and is not part of the interface. `interface SessionStore` lists the public methods of the service, including the `prepare` data method contributed by augmentation. The documentation of each member is on the interface.

The data-layer package `dsh-session-data` also contributes members to these two interfaces through module augmentation: `Session.readonlyView` and `SessionStore.prepare`. The augmentation targets this package's entry point `@deepseek-ai/dsh-session`; a program that calls these members must load `@deepseek-ai/dsh-session-data` and declare the dependency.

The class type is nominal: `class Session` has private members, so a value typed as the interface is not assignable to a parameter typed as the class. Four conventions follow.

- **Signatures name the interface.** A function that accepts a Session accepts `Session` from the definition package. This holds inside the Session Store as well: `appendPluginRecord` and the methods of `SessionStore` take the interface.
- **One function narrows, without a run-time check.** `appendPluginRecord` appends through a private method of the class, so it asserts the class behind its interface-typed argument. A `Session` that reaches it was created by the Session Store, because no other implementation is loaded with it. `SessionStore` keeps its entries by the interface and needs no assertion.
- **Static construction returns the class.** `Session.fromData` returns `Session` the class, and `ctx.sessions` returns the interface.
- **A file that needs both names aliases one.** A file that constructs the class and also annotates interface-typed values imports the two under different local names.

Two annotations follow the type that callers hold.

- **`@typert object` is on the interface.** `TypertLookupMap.session` and every Remote signature name the interface, so the interface is the Typert object and the class carries no tag.
- **The three deprecated readers are documented twice.** `eventAt`, `snapshotEvents`, and `ownEvents` carry `@deprecated` on the interface member and on the class member. The lint rule and editors read the tag from the declared type of the value, and a class member does not inherit it from the interface it implements.

`SessionStore` registers the `session` Typert lookup when `ctx.typert` is loaded. The registration names `@deepseek-ai/dsh-session#Session`, the interface, as the Host type and `@deepseek-ai/dsh-session/types#SessionId` as the wire type, and resolves an id through `ctx.sessions.get`.

`ctx.sessions` is typed by an interface and not by an abstract Cordis `Service`. The [glossary](../../../../docs/glossary.md) requires a class for the Service Definition of a capability seam, which is a capability with interchangeable providers. `ctx.sessions` has one provider. A class in the definition package would make that package depend on Cordis at run time and carry the identity of a service that it does not provide.

## What the Session Store imports

The Session Store imports these run-time exports of the definition package, and every type it needs.

- The brand constructors `SessionSeq` and `SessionLogOffset`.
- The validators `validateSessionEventData`, `validateSurfaceMetadata`, `assertSourceEventReferences`, and `checkSessionLog`.
- `deriveEventMessage` and `MESSAGE_PROJECTION_EVENT_TYPES`, for the fold.

`checkSessionLog`, `assertSourceEventReferences`, and `MESSAGE_PROJECTION_EVENT_TYPES` were not exported from the package before the split. They are the only three run-time exports added for the Session Store. Three types that their signatures name are exported with them: `SessionSeedMode`, `SurfaceTransitionValidator`, and `CheckSessionLogResult`.

## Dependencies between the two packages

[verify-package-dependencies](../../../../scripts/verify-package-dependencies.ts) derives the dependency sections of both manifests from their imports and checks them, because `HOST_DEPENDENCY_PACKAGES` in [package-dependency-policy.ts](../../../../scripts/package-dependency-policy.ts) lists both packages, with `dsh-llm`, as Host-only packages. A type-only import and an import from tests need `devDependencies`, unless `REQUIRED_SERVICE_PEERS` lists the imported package for the importing package; then it needs `peerDependencies` and `devDependencies`. A run-time import in Host source needs `peerDependencies` and `devDependencies` when `PEER_REQUIRED_HOST_EXPORTS` lists the export, and `dependencies` when `SAFE_HOST_DEPENDENCY_EXPORTS` lists the export or `DUPLICATE_SAFE_PACKAGES` lists the package. The table lists every dependency of the two manifests.

| Package | `@deepseek-ai/dsh-session` | `@deepseek-ai/dsh-session-store` | Reason |
|---|---|---|---|
| The other package | not declared | `peerDependencies`, `devDependencies` | The definition package never imports the Session Store. The Session Store imports the run-time exports listed under [What the Session Store imports](#what-the-session-store-imports), and `PEER_REQUIRED_HOST_EXPORTS` lists each of them because the Session Store checks, folds, and forks logs with the installed copy. |
| `@deepseek-ai/cordis` | `peerDependencies`, `devDependencies` | `peerDependencies`, `devDependencies` | `verify-package-dependencies` requires Cordis in both sections of every package it checks. The definition package names Cordis only in a `declare module`; the Session Store extends `Service`. |
| `@deepseek-ai/dsh-scope` | `devDependencies` | `peerDependencies`, `devDependencies` | The definition package imports the `Scoped` type. The Session Store calls `scopeOf` and `scopeTarget`, which `PEER_REQUIRED_HOST_EXPORTS` lists. |
| `@deepseek-ai/dsh-llm` | `peerDependencies`, `devDependencies` | `dependencies` | The definition package imports and re-exports message types, and its tests create messages. Its published Session event types are built from those message types, so `REQUIRED_SERVICE_PEERS` lists `dsh-llm` for the definition package and the types resolve wherever the definition package is installed. The Session Store calls `callConfigEquals`, which `SAFE_HOST_DEPENDENCY_EXPORTS` lists because messages are plain data. |
| `@deepseek-ai/dsh-brand` | `dependencies` | `dependencies` | Both call `brandString` at run time, and the definition package also calls `brandNumber`. `DUPLICATE_SAFE_PACKAGES` lists the package. |
| `@deepseek-ai/dsh-util-values` | `dependencies` | `dependencies` | Both call `deepFreeze` and `snapshotJsonValue` at run time. `DUPLICATE_SAFE_PACKAGES` lists the package. |
| `@deepseek-ai/dsh-typert-protocol` | `devDependencies` | not declared | The definition package names `TypertLookup` and `TypertResource` in its declaration merges. The Session Store does not import the package. |
| `@deepseek-ai/dsh-typert-registry` | not declared | `devDependencies` | The Session Store's `tests/typert.spec.ts` loads `TypertRegistry`. |

Both `tsconfig.json` files reference the projects of cosmokit, Cordis, brand, values, llm, scope, and the Typert protocol, and the Session Store's also references `../session`.

## Composition

`@deepseek-ai/dsh-session` has no default export and no `apply` function. A composition names `@deepseek-ai/dsh-session-store` in the row with id `session`. The row keeps its id, so an overlay that addresses the row by id applies as before.

A row that still names `@deepseek-ai/dsh-session` fails when the Loader starts it: Cordis rejects a module with neither a default export nor `apply` as an invalid plugin, and the Loader logs that error for the row. An empty `apply` in the definition package would let such a row load and do nothing. The composition would then start without `ctx.sessions` and without an error, and every plugin that injects `sessions` would wait.

The plugin metadata under `locale/` belongs to the plugin and is in the Session Store package.

## Callers that changed

| Change | Production files | Packages |
|---|---|---|
| Import `Session`, `SessionPreparation`, the plugin record functions, `foldSurface`, the request-header functions, or `validateSessionLog` from the Session Store | 24 | `session-query`, `token-meter`, `client-ui-forge`, `agent-loop`, `forge-session`, `timeline`, `worktree`, `deepseek-chat-import`, `session-format-catalog`, `session-persistence-jsonl`, `client-ui-sidechat`, `translator`, `action-cards`, `session-telemetry-otel` |
| Import `/types` where the file imported `/surface` | 12 | The Client code of `session-controller`, `ui-chat`, `ui-conversation`, `ui-deliverables`, `ui-schedule`, and `ui-user-questions`; the Host code of `compaction-image-offload`, `message-feedback`, and `session-format-catalog` |
| Import the root where the file imported `/fork` | 2 | `session-controller`, `client-ui-sidechat` |

The other 449 production files import the definition package exactly as they did.

Two test-support source files changed the same way: `test-support/agent-loop-testkit/src/index.ts` imports the Session Store, and `test-support/session-snapshot/src/suite.ts` imports `/types` where it imported `/surface`.

A package that imports the Session Store in production code declares it as a peer dependency, as packages declared `@deepseek-ai/dsh-session` before: `appendPluginRecord` writes through the private log of the installed `Session` class, and `validateSessionLog` must be the installed store's validation. A bundle or runtime manifest that lists composition rows declares the Session Store as a dependency, in place of the definition package where it had listed that package only for its row.

Workspace manifests declare the two packages in these sections:

| Section | `@deepseek-ai/dsh-session` | `@deepseek-ai/dsh-session-store` |
|---|---|---|
| `peerDependencies` and `devDependencies` | 117 | 15 |
| `dependencies` | 3 | 4 |
| `devDependencies` only | 99 | 114 |

The four manifests with the Session Store in `dependencies` are the `base` and `sdk-minimal` bundles and `cua-mcp`, whose composition patches carry the `session` row, and `python/sdk-runtime`, the dependency closure of the single-executable build.

The 114 packages that declare the Session Store only in `devDependencies` use it outside production code: their tests, benchmarks, scripts, or fixture rows construct a `Session`, load the plugin, or call `appendPluginRecord` and `pluginRecordOf`.

## Edits that are not moves

Two edits change text and not behavior. The rest of the split moves declarations between files and adds `export` to three of them.

**Three validators name a structural type.** `checkSessionLog`, `acceptSeedEvents`, and `replaySurfaceEvent` receive a validator as a parameter and call only its `validateNext`. The parameter was typed as the `SurfaceManager` class and is typed as `SurfaceTransitionValidator`, an interface with that one method. A type annotation is erased at compile time, so the compiled functions are the same.

**`isRecord` exists in both packages.** The three-line object check is private to the validators in the definition package and private to the fold in the Session Store. The two copies are identical.

The fold calls `assertSourceEventReferences` exactly as it did before the split. The function is unchanged and gains only `export`.

## Commit history

The change is a sequence of commits, and the first contains only renames: `index.ts`, `request-header.ts`, `tool-history.ts`, `preparation.ts`, the tests that exercise them, and `locale/` move to the Session Store without an edit. Later commits edit the moved files, recreate the definition package's `index.ts`, and cut the fold out of `surface.ts`.

The pull request is merged with a merge commit. `git log --follow` on a file in the Session Store then reaches the history of the file it was renamed from. The fold is in a new file, so `git blame -C` is needed to attribute its lines to the commits that wrote them in `surface.ts`. A squash merge would remove the rename commit and with it the link between the Session Store's `index.ts` and its earlier history.

## Verification

- `pnpm run typecheck` compiles the definition package before the Session Store. A type or value import from the Session Store into the definition package would make the two project references circular and fail that build.
- The tests that exercised the moved code moved with it. Their imports and the type annotations that must name the interface changed; no assertion, expected message, test name, or test data did. The 687 tests of the two packages are the same 687 tests by name as before the split, and all pass.
- A differential run drove the code from before the split and the code after it with the same 582,692 generated cases through 14 entry points each: `foldSurface`, `SurfaceManager`, `validateSurfaceMetadata`, `validateSessionEventData`, `validateSessionLog`, and detached Sessions created, restored, and appended to. The cases enumerate every log of two to five events with every replacement range and every form of `sourceEventSeqs`, and add 60,000 seeded random logs. The two outputs are byte-identical. Every error message of `assertSourceEventReferences` and its accepting path occur in them.
- Three deliberate defects in the fold's source-reference call each changed between 3,997 and 12,652 of those outcomes, so the comparison detects a change at that call.
- The compiled JavaScript of `checkSessionLog`, `acceptSeedEvents`, and `replaySurfaceEvent` is byte-identical before and after the parameter type changed.

The differential run covers detached Sessions with plain-data events. It does not drive the `SessionStore` service, listeners, or `fork`; the moved tests cover those.

## Alternatives considered

**Keep one package.** This keeps every import as it was. It also keeps all 487 consumers on the implementation and keeps the Session type a class. Rejected.

**Move only the entity and export what it needs.** `Session` and `SessionStore` move, every pure function stays, and the definition package newly exports `SurfaceManager`, `checkSessionLog`, and `isPluginRecordType` for the one package that needs them. This changes the fewest imports. It leaves the fold, which is the largest part of the implementation, in the definition package, and it grows that package's exports for a single consumer. Rejected.

**Leave only types in the old package.** Every run-time export moves. About 50 production files then import the Session Store, 9 of them in Client code, to reach a type guard or a validator that has nothing to do with the store. Rejected.

**Place by purity alone.** Every pure function stays and every class moves. `foldSurface` and `SurfaceManager` share ten private functions, and `validateSessionLog` constructs a `SurfaceManager`, so purity does not give a cut that the dependency direction allows. Rejected in favor of the ordered rules above.

**Export the class under two names.** The Session Store declares `class StoreSession` and exports it as the value `Session` together with a type alias `Session` for the interface. No file then needs a local alias. The class has a name no caller writes, and the exported `Session` means two things in one module. Rejected: the class is named `Session`.

**Type `ctx.sessions` by an abstract `Service` class.** Described under [Interfaces and classes](#interfaces-and-classes). Rejected.

**Keep `/surface` and `/fork`.** No import changes for their callers. Two more entries remain whose only reason was the `Session` class in the root. Rejected: `/types` serves Client code and the root serves the Host.

**Give the definition package an empty `apply`.** Described under [Composition](#composition). Rejected.

**Move `MESSAGE_PROJECTION_EVENT_TYPES` to the Session Store.** Its only reader is there. The generator would then write two files in two packages from one catalog. Rejected.

**Split the source-reference check.** The fold would keep, in a private function, only the part of `assertSourceEventReferences` that needs the removed nodes, and the definition package would not export the function. The fold reads `event.sourceEventSeqs` a second time at that call, and the whole function validates that second read. When the field is not a plain data property the two reads can differ, and the split form then accepts an event that the whole function rejects. Rejected: the fold calls the unchanged function, which stays in the definition package because `validateSurfaceMetadata` calls it too.

**Add a second row and keep the old one.** A composition lists both packages. Two rows cannot share the id `session`, and overlays address the row by that id. Rejected: the existing row changes its package name.

## Consequences

- **Most consumers are unchanged.** 449 of the 487 production files that imported the package import it as before.
- **A package that calls the Session Store declares it.** The dependency is visible in the manifest of each of those packages. A package that only reads Session data does not declare it.
- **A second implementation can satisfy the types.** A test double or another provider implements `interface Session` and `interface SessionStore`.
- **Two names need care in one file.** A file that uses the class and the interface aliases one of them. Most such files are tests.
- **A stale composition row fails with an error.** The row names a module that is not a plugin, and the Loader says so.
- **`types.ts` re-exports functions.** The file is the Client entry and is no longer only types.
- **The definition package exports three more functions and constants.** `checkSessionLog`, `assertSourceEventReferences`, and `MESSAGE_PROJECTION_EVENT_TYPES` are exported for the Session Store.
- **The runtime API catalog documents `ctx.sessions` from the interface.** The `sessions` entry of [api-catalog.ts](../../../../packages/extensions/cordis-host-runner/src/api-catalog.ts) takes its summary and members from `interface SessionStore`.
- **The runtime API catalog omits four Session types.** Its type list contains no `Session`, `SessionEventInput`, `SessionSurface`, or `SystemSurfaceNode`. `runtimeTypes` in [cordis-catalog.ts](../../../../packages/typert/generator/src/cordis-catalog.ts) omits every type name that more than one package declares; both packages declare `Session`, and the other three are reachable only through it. The generator makes no exception for `Session`.
- **The definition package's root is a library entry.** [verify-plugin-entry-exports](../../../../scripts/verify-plugin-entry-exports.ts) checks only plugin entries and does not check it. The Session Store's root is a service plugin entry, and `verify-plugin-entry-exports` accepts its nine value exports besides `SessionStore` because [plugin-entry-existing-exports.ts](../../../../scripts/plugin-entry-existing-exports.ts) lists them.

## Related

- [Event-sourced sessions](2026-06-11-event-sourced-sessions.md) defines the log that both packages serve.
- [Session surface](2026-06-18-session-surface.md) owns the ordered projection that `SurfaceManager` maintains and `foldSurface` computes.
- [Every LLM request is reconstructable from the session log](2026-07-05-reconstructable-requests.md) owns the request-header snapshots that `foldRequestHeader` selects.
- [Retain ignorable session events for external plugins](2026-08-30-retain-ignorable-external-session-events.md) owns the plugin records that `appendPluginRecord` writes and `pluginRecordOf` reads.
- [Canonical V3 Session event envelopes](2026-09-06-v3-canonical-session-envelopes.md) owns the event-local rules that the validators of the definition package check.
- [Plugin-owned message projections](2026-09-11-plugin-owned-message-projections.md) owns `SessionMessageProjection` and the inventory of events that need one, `MESSAGE_PROJECTION_EVENT_TYPES`.
- [Plugin entries must not add value exports](../process/2026-11-04-plugin-entry-value-exports.md) owns the rule under which the Session Store's root lists its value exports.
- [Session construction consumes Session data](2026-12-04-session-construction-over-data.md) owns which construction members live on the class, Store, and data service.
