# Agent Note: Session definitions and the Session Store are separate packages

Status: implemented

English | [中文](2026-12-01-session-definitions-and-session-store.zh.md)

## Problem

`@deepseek-ai/dsh-session` was at once the package almost every other package imports and the plugin that provides `ctx.sessions`. One root entry exported the event types, the brand constructors, the event type guards, and the validators together with the `Session` class, the `SessionStore` service, and the incremental fold behind `session.surface`.

486 production source files imported the package when it was split. What they used:

| What the file used | Files |
|---|---|
| Types only | 406 |
| Brand constructors, constants, type guards, validators, or other pure functions, and nothing from the service | 56 |
| `Session`, `SessionStore`, or logic that belongs to them | 24 |

Three costs followed from one package holding both.

- **Every consumer depended on the service implementation.** 462 of the 486 files used nothing from the service, yet each of them declared, type-checked against, and on the Host loaded the module that defines it.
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

## Where each export lives

The definition package keeps these run-time exports.

| Export | Kind | Rule | Callers |
|---|---|---|---|
| `SessionId`, `SessionSeq`, `SessionLogOffset` | brand constructors | 2 | Most packages, Client code included |
| `SESSION_FORMAT_VERSION` | constant | 2 | The persistence, format, and import packages |
| `KNOWN_SESSION_EVENT_TYPES` | generated constant | 2 | The validators; the persistence packages, `session-format-catalog`, `session-log-deepseek` |
| `MESSAGE_PROJECTION_EVENT_TYPES` | generated constant | 2 | The fold in the Session Store |
| `TOOL_OUTCOME_UNKNOWN`, `TOOL_NOT_STARTED` | constants | 2 | `ToolCallRecovery`; `user-questions` |
| `SessionForkError` | error type | 2 | Thrown by `SessionStore.fork` |
| `isSurfaceEligibleType`, `isSurfaceEvent`, `isAppendSurfaceEvent`, `isReplacementSurfaceEvent` | type guards | 2 | The Client UI packages; `session-controller`, `message-feedback`, `token-meter`, `session-query`, `agent-loop` |
| `validateSessionEventData`, `validateSurfaceMetadata` | validators | 3 | The core, when it appends and when it folds; `adoptSessionEvent`; seed validation; Client code in `session-controller` |
| `assertSourceEventReferences` | validator | 3 | `validateSurfaceMetadata`; the fold in the Session Store |
| `checkSessionLog` | validator | 3 | `Session` construction; `validateSessionLog` |
| `buildSessionHeader`, `needsInheritedSeedMarker` | header and seed functions | 3 | `SessionStore`; `Session` |
| `adoptSessionEvent`, `snapshotSessionEvent` | validate and freeze one event | 3 | `session-persistence`; `session-query` |
| `deriveEventMessage` | pure function | 4 | `SurfaceManager`; `token-meter`, `message-feedback` |
| `buildForkSeed` | pure function | 4 | `SessionStore.fork`; `session-controller`, `client-ui-sidechat` |
| `ToolCallRecovery` | class with state | 4 | The open-turn repair that `buildForkSeed` runs; `agent-loop` |
| `interruptedTurnClosers` | pure function | 6 | `agent-loop`, `session-query` |
| `encodeSeqRanges`, `decodeSeqRanges` | pure functions | 6 | Tests and scripts |

The Session Store has these run-time exports.

| Export | Kind | Rule | Callers |
|---|---|---|---|
| `SessionStore` (default export) | Cordis service | 1 | Composition rows; tests |
| `Session` | class | 1 | `SessionStore`; `session-telemetry-otel`, which calls `Session.fromRestore`; tests |
| `SessionPreparation` | class | 1 | `agent-loop` |
| `appendPluginRecord` | function that appends to a Session | 5 | The experimental packages that own plugin records |
| `pluginRecordOf` | pure function | 5 | The same packages; `action-cards` |
| `foldSurface` | pure function | 4, exception | `session-query` |
| `canonicalHeader`, `headerEquals` | pure functions | 5 | `agent-loop`, `token-meter` |
| `foldRequestHeader` | pure function | 5 | `Session` |
| `validateSessionLog` | function | 3, exception | `deepseek-chat-import`, `session-query`, `session-format-catalog`, `session-persistence-jsonl` |

`SurfaceManager` is not exported. `session.surface` exposes it through `interface SessionSurface` from the definition package.

`MESSAGE_PROJECTION_EVENT_TYPES` is read only by the fold in the Session Store. It stays in the definition package because [gen-persistence-catalog.ts](../../../../scripts/gen-persistence-catalog.ts) writes it into the same generated file as `KNOWN_SESSION_EVENT_TYPES`, and one generated file has one owner.

`ToolCallRecovery` holds state and still stays in the definition package: `buildForkSeed` closes an open turn through it, and rule 4 keeps what `buildForkSeed` calls.

## Source files

| File before the split | After the split |
|---|---|
| `index.ts` | Renamed to the Session Store's `src/index.ts`, which keeps `Session`, `SessionStore`, the plugin record functions, and their private helpers. The definition package has a new `src/index.ts` with the re-exports, the three declaration merges, `adoptSessionEvent`, and `snapshotSessionEvent`. |
| `surface.ts` | Stays in the definition package with the type guards, `deriveEventMessage`, the two validators, and the public types. The fold functions, `foldSurface`, and `SurfaceManager` are in the Session Store's `src/surface.ts`. |
| `validation.ts` | Stays in the definition package. `validateSessionLog` is in the Session Store's `src/validation.ts`. |
| `request-header.ts`, `tool-history.ts`, `preparation.ts` | Renamed into the Session Store. |
| `types.ts`, `known-event-types.ts`, `fork.ts`, `fork-error.ts`, `repair.ts`, `seq-ranges.ts` | Stay in the definition package without change, except that `types.ts` re-exports `surface.ts`. |
| — | `session.ts` and `store.ts` in the definition package declare `interface Session` and `interface SessionStore`. |

A test file lives with the code it exercises. A test that constructs `Session`, `SessionStore`, or `SurfaceManager` is in the Session Store.

## Entry points

The definition package has two entries.

| Entry | Exports | Who imports it |
|---|---|---|
| `@deepseek-ai/dsh-session` | Everything `/types` exports, the two interfaces, the declaration merges, and every other run-time export in the first table above | Host code |
| `@deepseek-ai/dsh-session/types` | Everything `types.ts` declares, and everything `surface.ts` exports: the type guards, `validateSessionEventData`, `validateSurfaceMetadata`, `assertSourceEventReferences`, `deriveEventMessage`, and the public types of the message sequence | Client code, and any package that needs only these |

The root entry carries `declare module '@deepseek-ai/cordis'` with the Host type of `Context.sessions`. The Client declares `Context.sessions` with its own type in [session-controller](../../../../packages/api/session-controller/src/client/index.ts), and two declarations of one property with different types cannot enter one compilation. Client code therefore imports `/types` and never the root.

`/types` is the one entry that Client code can import. `packages/AGENTS.md` asks that `src/types.ts` hold only types. This file is an exception to that rule, as it already was for the brand constructors: it re-exports the functions in `surface.ts`.

The `/surface` and `/fork` entries do not exist. They isolated functions from the `Session` class, and the class is no longer in the package.

The Session Store has one entry, its root. It default-exports `SessionStore`, as a service package does.

## Interfaces and classes

`interface Session` lists the public instance members of the class. `Session.create` and `Session.fromRestore` are static members of the class and are not part of the interface. `interface SessionStore` lists the public methods of the service. The documentation of each member is on the interface.

The class type is nominal: `class Session` has private members, so a value typed as the interface is not assignable to a parameter typed as the class. Three conventions follow.

- **Signatures name the interface.** A function that accepts a Session accepts `Session` from the definition package. This holds inside the Session Store as well: `appendPluginRecord` and the methods of `SessionStore` take the interface.
- **One function narrows, without a run-time check.** `appendPluginRecord` appends through a private method of the class, so it asserts the class behind its interface-typed argument. A `Session` that reaches it was created by the Session Store, because no other implementation is loaded with it. `SessionStore` keeps its entries by the interface and needs no assertion.
- **The factories return the class.** `Session.create` and `Session.fromRestore` return `Session` the class, and `ctx.sessions` returns the interface.
- **A file that needs both names aliases one.** A file that constructs the class and also annotates interface-typed values imports the two under different local names.

Two annotations follow the type that callers hold.

- **`@typert object` is on the interface.** `TypertLookupMap.session` and every Remote signature name the interface, so the interface is the Typert object and the class carries no tag.
- **The three deprecated readers are documented twice.** `eventAt`, `snapshotEvents`, and `ownEvents` carry `@deprecated` on the interface member and on the class member. The lint rule and editors read the tag from the declared type of the value, and a class member does not inherit it from the interface it implements.

`ctx.sessions` is typed by an interface and not by an abstract Cordis `Service`. The [glossary](../../../../docs/glossary.md) requires a class for the Service Definition of a capability seam, which is a capability with interchangeable providers. `ctx.sessions` has one provider. A class in the definition package would make that package depend on Cordis at run time and carry the identity of a service that it does not provide.

## What the Session Store imports

The Session Store imports these run-time exports of the definition package, and every type it needs.

- The brand constructors `SessionSeq` and `SessionLogOffset`.
- The validators `validateSessionEventData`, `validateSurfaceMetadata`, `assertSourceEventReferences`, and `checkSessionLog`.
- `needsInheritedSeedMarker` and `buildSessionHeader`, for constructing a Session.
- `deriveEventMessage` and `MESSAGE_PROJECTION_EVENT_TYPES`, for the fold.
- `buildForkSeed` and `SessionForkError`, for `fork`.

`checkSessionLog`, `assertSourceEventReferences`, and `MESSAGE_PROJECTION_EVENT_TYPES` were not exported from the package before the split. They are the only three run-time exports added for the Session Store. Three types that their signatures name are exported with them: `SessionSeedMode`, `SurfaceTransitionValidator`, and `CheckSessionLogResult`.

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

The other 448 production files import the definition package exactly as they did.

A package that imports the Session Store in production code declares it as a peer dependency, as packages declared `@deepseek-ai/dsh-session` before: `appendPluginRecord` writes through the private log of the installed `Session` class, and `validateSessionLog` must be the installed store's validation. A bundle or runtime manifest that lists composition rows declares the Session Store as a dependency, in place of the definition package where it had listed that package only for its row.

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
- A differential run drove the code from before the split and the code after it with the same 582,692 generated cases through 14 entry points each: `foldSurface`, `SurfaceManager`, `validateSurfaceMetadata`, `validateSessionLog`, and detached Sessions created, restored, and appended to. The cases enumerate every log of two to five events with every replacement range and every form of `sourceEventSeqs`, and add 60,000 seeded random logs. The two outputs are byte-identical. Every error message of `assertSourceEventReferences` and its accepting path occur in them.
- Three deliberate defects in the fold's source-reference call each changed between 3,997 and 12,652 of those outcomes, so the comparison detects a change at that call.
- The compiled JavaScript of `checkSessionLog`, `acceptSeedEvents`, and `replaySurfaceEvent` is byte-identical before and after the parameter type changed.

The differential run covers detached Sessions with plain-data events. It does not drive the `SessionStore` service, listeners, or `fork`; the moved tests cover those.

## Alternatives considered

**Keep one package.** This keeps every import as it was. It also keeps all 486 consumers on the implementation and keeps the Session type a class. Rejected.

**Move only the entity and export what it needs.** `Session` and `SessionStore` move, every pure function stays, and the definition package newly exports `SurfaceManager`, `checkSessionLog`, and `isPluginRecordType` for the one package that needs them. This changes the fewest imports. It leaves the fold, which is the largest part of the implementation, in the definition package, and it grows that package's exports for a single consumer. Rejected.

**Leave only types in the old package.** Every run-time export moves. About 50 production files then import the Session Store, 9 of them in Client code, to reach a type guard or a validator that has nothing to do with the store. Rejected.

**Place by purity alone.** Every pure function stays and every class moves. `foldSurface` and `SurfaceManager` share nine private functions, and `validateSessionLog` constructs a `SurfaceManager`, so purity does not give a cut that the dependency direction allows. Rejected in favor of the ordered rules above.

**Export the class under two names.** The Session Store declares `class StoreSession` and exports it as the value `Session` together with a type alias `Session` for the interface. No file then needs a local alias. The class has a name no caller writes, and the exported `Session` means two things in one module. Rejected: the class is named `Session`.

**Type `ctx.sessions` by an abstract `Service` class.** Described under [Interfaces and classes](#interfaces-and-classes). Rejected.

**Keep `/surface` and `/fork`.** No import changes for their callers. Two more entries remain whose only reason was the `Session` class in the root. Rejected: `/types` serves Client code and the root serves the Host.

**Give the definition package an empty `apply`.** Described under [Composition](#composition). Rejected.

**Move `MESSAGE_PROJECTION_EVENT_TYPES` to the Session Store.** Its only reader is there. The generator would then write two files in two packages from one catalog. Rejected.

**Split the source-reference check.** The fold would keep, in a private function, only the part of `assertSourceEventReferences` that needs the removed nodes, and the definition package would not export the function. The fold reads `event.sourceEventSeqs` a second time at that call, and the whole function validates that second read. When the field is not a plain data property the two reads can differ, and the split form then accepts an event that the whole function rejects. Rejected: the fold calls the unchanged function, which stays in the definition package because `validateSurfaceMetadata` calls it too.

**Add a second row and keep the old one.** A composition lists both packages. Two rows cannot share the id `session`, and overlays address the row by that id. Rejected: the existing row changes its package name.

## Consequences

- **Most consumers are unchanged.** 448 of the 486 production files that imported the package import it as before.
- **A package that calls the Session Store declares it.** The dependency is visible in the manifest of each of those packages. A package that only reads Session data does not declare it.
- **A second implementation can satisfy the types.** A test double or another provider implements `interface Session` and `interface SessionStore`.
- **Two names need care in one file.** A file that uses the class and the interface aliases one of them. Most such files are tests.
- **A stale composition row fails with an error.** The row names a module that is not a plugin, and the Loader says so.
- **`types.ts` re-exports functions.** The file is the Client entry and is no longer only types.
- **The definition package exports three more functions and constants.** `checkSessionLog`, `assertSourceEventReferences`, and `MESSAGE_PROJECTION_EVENT_TYPES` are exported for the Session Store.

## Related

- [Event-sourced sessions](2026-06-11-event-sourced-sessions.md) defines the log that both packages serve.
