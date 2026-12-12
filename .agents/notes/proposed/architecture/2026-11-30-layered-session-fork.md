# Agent Note: Layered Session fork for conversation branch and side conversation

Status: proposed

English | [中文](2026-11-30-layered-session-fork.zh.md)

## Problem

A fork creates a new Session, the child, whose event log starts with a stored prefix of another Session, the source, linked by Segment reference or copied as bytes. Two conversation features on `master` fork a Session by `SessionId`: branching a conversation (`session.fork` in [`packages/api/session-controller`](../../../../packages/api/session-controller/src/commands.ts)) and opening a side conversation (`sidechat.fork` in [`packages/experimental/client-ui-sidechat`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts)).

#9063 introduced [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts) and `agents.createFromData` and migrated `SessionCommandController.fork` to them; #9832 removed `SessionStore.fork`. Four structural defects remain on `master`:

1. **Backend divergence in [`SessionPersistence.create`](../../../../packages/session/session-persistence/src/index.ts).** `PersistedSessionDataService.create` validates the full child log in memory and passes `parentSource.events` (the complete child log) to `persistence.create`. The [SQLite backend](../../../../packages/session/session-persistence-sqlite/src/sqlite.ts) drains any active parent writer, verifies that the parent exists and has at least `endSeq` persisted events, discards `events.slice(0, endSeq)`, and links the parent's stored segments. The [JSONL backend](../../../../packages/session/session-persistence-jsonl/src/index.ts) neither drains an active parent writer nor checks whether the parent exists or has `endSeq` stored events on disk: it writes caller-supplied `parentSource.events` verbatim, allowing the two backends to accept different inputs, store divergent prefixes, or leave a partial child directory on JSONL write failure.
2. **Unpersisted cold-read repair cuts in `ReadonlySessionData.fork`.** Opening a crashed Session for reading (`mode: 'read'`) synthesizes in-memory `interrupted` turn closers beyond `persistedEventCount`. `SessionCommandController.fork` resolves cuts over `source.events` without bounding to `persistedEventCount`, and `ReadonlySessionData.fork` accepts `at >= persistedEventCount` (clamping `parentSource.endSeq` with `Math.min`), producing a child whose `inheritedEventCount` exceeds `parentSource.endSeq` or fails SQLite's persisted-prefix check.
3. **Duplicated Host orchestration and manual `seed` assembly in `client-ui-sidechat`.** [`forkSideConversation`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) still calls `buildForkSeed` and `ctx.agents.create({ seed, parentSource, inheritedEventCount })` directly, duplicating source observation, lineage-aware Workspace resolution, `agentPresets` composition, default model wiring, and Workspace attachment from `SessionCommandController.fork` while manually computing `SessionSeq` cuts in feature code.
4. **Inconsistent side-origin queue handling on `session.fork`.** `SessionCommandController.fork` accepts `origin: 'side'`, yet unlike `sidechat.fork` it does not cancel inherited pending `inbox` entries during child `setup`, leaving two Host paths that produce `origin: 'side'` children with different queue invariants; `session.fork` also lacks a `'latest'` cut and a cold-fork (`activate: false`) option for callers such as LiveShare viewer forks that materialize a stored branch without eagerly starting a live `Agent`.

## Proposal

Separate pure Session-log cut resolution and data forking from Host `Agent` activation and feature-specific durable resets across five layers ordered strictly from bottom to top. `SessionPersistence` stores only the child's own continuation after `endSeq` durable parent events; `ReadonlySessionData.fork` enforces `at < (persistedEventCount ?? seq)` and appends structural `continuation` events; `@deepseek-ai/dsh-session-fork` resolves declarative `SessionForkCut` values (`exact`, `latest-completed-turn`, `latest-started`, `message-before`) over `ReadonlySessionData` with zero `sessionQuery`, `RemoteError`, `Agent`, `preset`, or `Workspace` dependencies; and `@deepseek-ai/dsh-api-session-controller` (`ctx.sessionController.forkSession`) owns `observeSession`, `RemoteError` mapping, `ApiSessionAgentController` preset composition, live `agents.createFromData` activation (or cold `child.close()`), and Workspace attachment for both `session.fork` and `sidechat.fork`.

### Terms

- **Session:** an immutable header and an append-only event log numbered `0, 1, 2, …`.
- **Source and child:** the Session from whose stored prefix the fork copies or links events, and the newly created Session.
- **Cut (`at`):** the inclusive `SessionSeq` of the last stored source event inherited by the child. A cut of `9` means the child inherits events `0 .. 9` (`endSeq` and `inheritedEventCount` are both `10`).
- **Continuation:** the child's own initial events starting at `endSeq` — always `session/end-seed { inherited: true }`, followed by `forked` finishing events (`tool/result`, `step/end`, `turn/end { reason: { kind: 'forked' } }`) when `at` lies inside an open turn.
- **Stored, loaded, live:** a stored Session exists only in persistence; a loaded Session holds its header and events in memory as `ReadonlySessionData` or `SessionData`; a live Session is entered in `ctx.sessions` with a published `Agent` in `ctx.agents`.
- **Main Session and auxiliary Session:** a main Session has `origin: undefined` in its header; auxiliary Sessions carry `origin: 'side'` (side conversation) or `origin: 'subagent'` (delegated subagent, which cannot be the source of a side conversation).
- **Setup:** pre-publication work run inside `agents.createFromData` after the `Session` enters `ctx.sessions` and before the `Agent` is published (`installModelSelection`, `agentPresets.mount`, and durable reset events).

### End-to-end steps of a Host conversation fork

1. `ctx.sessionController.forkSession` observes the source through `ctx.sessionQuery.observeSession(sessionId)` without starting an `Agent` for a cold source, mapping missing sources to `RemoteError('session/not-found')`.
2. The caller's `plan(source)` callback validates `source.header` eligibility (such as refusing `side` or `subagent` sources for a side conversation) and returns a declarative `SessionForkCut` plus activation and `setup` options — never reading `source.events` or computing `SessionSeq` arithmetic itself.
3. `sessionController` resolves the source's owning `Workspace` (walking `parentSession` lineage when needed) and, when `agentPresets` is mounted, resolves the child's `agentPreset` through `ApiSessionAgentController` before any child data is written.
4. `forkSessionData` in `@deepseek-ai/dsh-session-fork` reads the source events through `source.cursor + 1`, resolves `SessionForkCut` within `persistedEventCount` (throwing `SessionForkError` when unsatisfied, which `sessionController` maps to `RemoteError('session/fork-unavailable')`), and calls `source.data.fork(childId, { at, meta })`.
5. `ReadonlySessionData.fork` validates the child log (`[0..at]` plus `continuation`) in memory and commits it atomically through `SessionDataService.create` and `SessionPersistence.create` (`parentSource.continuation`), returning writable child `SessionData`.
6. For a cold fork (`activate: false`), `sessionController` closes the child `SessionData` handle (`await child.close()`); for a live fork (`activate: true`, default), `sessionController` activates the child via `ctx.agents.createFromData` using `ApiSessionAgentController` (`composeAgent`, `agentOptions`, optional `clearInheritedInbox`, and optional `afterPresetMount` resets), and then attaches `childId` to the resolved `Workspace`.

Example of step 5 when the source has an open turn at events `6 .. 9` and the resolved cut is `9`:

```text
source                              child
0-5  completed turns                0-5  inherited
6    turn/start                     6    inherited
7    step/start                     7    inherited
8    assistant/message              8    inherited
9    tool/call  (no result yet)     9    inherited
10   ... source continues           10   session/end-seed { inherited: true }
                                    11   tool/result (error: tool outcome not in inherited prefix)
                                    12   step/end
                                    13   turn/end { turn, reason: { kind: 'forked' } }
```

Events `10 .. 13` are the child's `continuation`, committed atomically with the `0 .. 9` parent prefix.

### The five layers

| Layer | Package | Responsibility | Fork operation | What it does not know |
|---|---|---|---|---|
| 1. `SessionPersistence` | `packages/session/session-persistence*` | Drain active parent writer, verify `endSeq` stored events, link or copy `[0..endSeq)` plus `continuation` | `create` with `parentSource.continuation` | Turns, cut strategies, features, Agents |
| 2. `SessionData` | `packages/core/session-data` | Validate `at < (persistedEventCount ?? seq)`, build child header and `continuation`, validate full child log in memory, store via `SessionDataService.create` | `ReadonlySessionData.fork(childId, { at, meta })` | Which cut is semantically useful, `RemoteError`, Agents |
| 3. `dsh-session-fork` | `packages/session/session-fork` | Pure Session-log cut resolution (`SessionForkCut` → `SessionSeq`) over `ReadonlySessionData`, throwing `SessionForkError` when unsatisfied, then delegating to `source.fork` | `forkSessionData(source, childId, options)` and `resolveForkBoundary(log, cut)` | `sessionQuery`, `RemoteError`, `Agent`, `agentPresets`, `agentDefaultModel`, `Workspace`, feature names |
| 4. `Session` and `Agent` | `packages/core/session-store`, `packages/core/agent` | Turn any writable `SessionData` into a live `Session` and `Agent` | None (`agents.createFromData` / `agents.resume`) | That the `SessionData` came from a fork |
| 5. Host API and feature callers | `packages/api/session-controller`, `packages/experimental/client-ui-sidechat` | Observe source by `SessionId`, map `SessionForkError` to `RemoteError('session/fork-unavailable')`, compose `agentPreset`, activate live `Agent` (or close cold), run `setup` resets, attach `Workspace` | `ctx.sessionController.forkSession(sessionId, plan)` called by `session.fork` and `sidechat.fork` | Raw `events`, `persistedEventCount`, cut `seq` arithmetic, storage backend internals |

#### Layer 1: SessionPersistence

`SessionPersistence.create` receives the child header and `parentSource` carrying `{ sessionId, endSeq, continuation }` instead of the full child event array.

```ts ignore-check
interface SessionPersistenceCreateOptions {
  readonly signal?: AbortSignal
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    /** Number of leading stored source events that the child inherits. */
    readonly endSeq: SessionLogOffset
    /** The child's own first events; `continuation[0].seq` equals `endSeq`. */
    readonly continuation: readonly SessionEvent[]
  }
}
```

- When `parentSource` is present, `parentSource.endSeq` defines the inherited prefix length (`inheritedEventCount`, if also passed, must equal `endSeq`; standalone `inheritedEventCount` remains for unparented seeded creation).
- Both SQLite and JSONL first wait for any open writer handle of `parentSource.sessionId` in this process to flush its accepted events, then verify that the stored parent exists and has at least `endSeq` durable events.
- SQLite links the child to the parent's stored segments through `endSeq` and writes `continuation` into the child's head segment. JSONL reads the parent's first `endSeq` stored events from disk (using the parent's stored encoding/compression) and writes them followed by `continuation` into the child artifact, cleaning up any created directory or handle state if creation fails before commit.
- `create` rejects when the parent is absent, requires format migration on JSONL read, has fewer than `endSeq` stored events after draining its writer, has `endSeq === 0` on a seeded header, or collides with an existing child id. Stored on-disk formats do not change.

#### Layer 2: SessionData

`ReadonlySessionData.fork` takes an exact `SessionSeq` cut `at` and optional `SessionForkMeta`:

```ts ignore-check
interface ReadonlySessionData {
  fork(childId: SessionId, options: { at: SessionSeq, meta?: SessionForkMeta, signal?: AbortSignal }): Promise<SessionData>
}
```

1. Verify `0 <= at < (this.persistedEventCount ?? this.seq)` and `events[at]?.seq === at`. Any `at` pointing at or beyond `persistedEventCount` (the in-memory `interrupted` closers synthesized during a read-only open) throws `SessionForkError` (`INVALID_BOUNDARY`), guaranteeing `inheritedEventCount === parentSource.endSeq === at + 1` without clamping.
2. Build the child header from `meta` (inheriting `source.header.cwd` unless overridden) with `isSeeded: true`.
3. Build `continuation`: `session/end-seed { inherited: true }` at `at + 1`, plus `openTurnClosers` with reason `forked` if `[0..at]` leaves an open turn.
4. Validate the complete in-memory child log (`[0..at]` + `continuation`) in `SessionDataService.create`, pass `continuation = log.events.slice(parentSource.endSeq)` to `SessionPersistence.create`, and return writable `SessionData`.

Layer 2 guarantees structural log validity and atomic `forked` closure so a later cold open never misclassifies an intentionally mid-turn fork as a crash (`interrupted`). It touches no business state (`inbox`, `todos`, `plan`, `goal`) and makes no guarantee about what conversation content or UI presentation results from a caller-chosen `at`.

#### Layer 3: Pure Session-layer fork (`dsh-session-fork`)

`@deepseek-ai/dsh-session-fork` (`packages/session/session-fork`) depends only on `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-session-data`, and `@deepseek-ai/dsh-util-values` (plus type-only `MessageId` from `@deepseek-ai/dsh-llm`). Because it takes `ReadonlySessionData` rather than `ctx.sessionQuery` and throws `SessionForkError` rather than `RemoteError`, it pulls in neither `session-store` / `session-title` / `tool-todo` nor `dsh-typert-protocol`, and any non-HTTP caller holding `ReadonlySessionData` can reuse it directly.

`resolveForkBoundary(log, cut)` resolves `SessionForkCut` over `stored = events.slice(0, persistedEventCount)` (excluding read-only in-memory `interrupted` closers), and `forkSessionData(source, childId, { cut, toSeqExclusive, meta, signal })` reads `source.readEvents(0, toSeqExclusive)` (bounded by `source.persistedEventCount`), throws `SessionForkError` when `cut` has no valid target, and delegates to `source.fork(childId, { at, meta, signal })`:

- **`{ kind: 'exact', seq }`:** caller-selected `SessionSeq`. Rejects only when `stored` is empty or `seq` lies outside `0 .. stored.length - 1`. Any open step or turn at `seq` is closed structurally with `forked` events; the caller owns the semantic and UI result (including whether cutting at `turn/start` before any visible `user/message` renders as an empty conversation).
- **`{ kind: 'latest-completed-turn' }`:** turn-granularity cut at the last `turn/end` in `stored`, extended across trailing standalone metadata events (`session/title`, between-turn compaction replacements, `compaction/end`) and stopping before the next `turn/start`, appended `user/message`, or `agent/inbox/spliced`; rejects when `stored` contains no `turn/end`.
- **`{ kind: 'latest-started' }`:** `stored.at(-1)!.seq` once `stored` contains at least one `turn/start`; rejects on an empty or metadata-only Session that has not started a turn. On a live source (`persistedEventCount === undefined`), `toSeqExclusive` bounds selection to the observed in-memory cursor rather than an unflushed disk counter so a turn already completed in memory is never sliced mid-turn while Layer 1 drains the writer.
- **`{ kind: 'message-before', messageId }`:** log-structural cut immediately before a specific `user/message` inside a Turn within `stored`, provided as a reusable cut primitive for message-targeted branching/retraction:

| Position of `user/message` `messageId` in `stored` | Resolved cut `at` | Notes |
|---|---|---|
| Absent, outside every Turn (e.g. post-`turn/end` compaction replacement), or only queued in `agent/inbox/spliced` | Rejects (`SessionForkError`) | Target is not an admitted in-turn `user/message` |
| First input `user/message` of Turn `T`, Step `1` | Completed prefix of Turn `T - 1` strictly before Turn `T`'s `turn/start` (rejects when `T === 1` has no preceding `turn/end`) | Drops Turn `T`'s opening `turn/start` / `step/start` shell |
| First input `user/message` of Step `k > 1` inside Turn `T` (mid-turn steering after Step `k - 1`'s `step/end`) | Step `k - 1`'s `step/end` plus any standalone non-`step/start`, non-`inbox/spliced` event before Step `k` | Preserves Turn `T`'s completed steps `1 .. k - 1` and tool results; Layer 2 closes Turn `T` with `forked` |
| Second or later input `user/message` inside the same Step `k` | Last non-`runtime-context` event before `messageId` in Step `k` | Preserves earlier message(s) in Step `k` and closes Step `k` / Turn `T` with `forked` (leaving those earlier messages without an assistant reply until a new turn runs) |

#### Layer 4: Session and Agent

`packages/core/session-store` and `packages/core/agent` expose no fork method. `ctx.agents.createFromData(child, { mode: 'create', agentOptions, setup })` activates writable `SessionData`, and cold children closed at creation later activate through `ctx.agents.resume`. (`dsh-subagent` remains the sole non-conversation caller of `CreateAgentOptions.parentSource` on `master` and is outside this Note's scope.)

#### Layer 5: Host API activation (`dsh-api-session-controller`) and feature callers

No separate `agent-fork` package or stateful `ctx.sessionForks` service is introduced: activating a forked `SessionData` is ordinary Host Agent composition, already owned by [`ApiSessionAgentController`](../../../../packages/api/session-controller/src/agent.ts) (`composeAgent` for `installModelSelection` and `agentPresets`, and `agentOptions` with dynamic getters for `provider`, `model`, and `reasoningEffort` from `agentDefaultModel`).

`ctx.sessionController.forkSession(sessionId, plan)` runs the linear Host pipeline: observe `source` via `ctx.sessionQuery.observeSession` → invoke `plan(source)` → reject `activate: false` with `RemoteError('session/fork-unavailable')` when `sessionPersistence` is unmounted → resolve the owning `Workspace` across `parentSession` lineage → resolve `agentPreset` linearly through `ApiSessionAgentController` → call `forkSessionData(source.data, childId, { cut, toSeqExclusive: source.cursor + 1, meta })` (mapping `SessionForkError` to `RemoteError('session/fork-unavailable', error.message, { sessionId })`) → either close `child` cold (`activate: false`) or publish a live `Agent` via `ctx.agents.createFromData` (running `clearInheritedInbox` before `agentPresets.mount` and optional `afterPresetMount` after `agentPresets.mount`) → attach `childId` to the `Workspace`.

- **`session.fork` (Branch, in `dsh-api-session-controller`):** maps omitted `atSeq` to `{ kind: 'latest-completed-turn' }`, `atSeq: 'latest'` to `{ kind: 'latest-started' }`, and numeric `atSeq` to `{ kind: 'exact', seq }`. Supports `activate: false` for cold main-Session branches (such as LiveShare viewer forks or background branch creation that defer `Agent` startup until opened). When `origin: 'side'` is requested on `session.fork`, it requires `activate !== false`, refuses `side` and `subagent` sources, sets `{ origin: 'side', parentSession }`, and sets `clearInheritedInbox: true` so generic `session.fork` never produces a side child with lingering queued parent input.
- **`sidechat.fork` (Side conversation, in `dsh-client-ui-sidechat`):** refuses `side` and `subagent` sources in `plan(source)` and delegates to `ctx.sessionController.forkSession` with `cut: { kind: 'latest-started' }`, `meta: { origin: 'side', parentSession }`, `clearInheritedInbox: true`, initial side-title assignment (`initialSideTitle` via `sessionTitle.rename`), and `afterPresetMount` clearing inherited `todos` (`todo/write []`), `plan` (`plan/mode { active: false }`), and `goal` (`goal/change` `operation: 'clear'`).

### Durable log state inheritance

Every projection folds inherited events (`seq < inheritedEventCount`) with the same pure transition rules regardless of `header.origin`. Projections never skip inherited `agent/inbox/spliced` events based on `origin`: skipping `< inheritedEventCount` insertions breaks replay of existing logs that later recorded `removedCount` splices, resurrects discarded queued input when an ordinary branch is later forked from a side conversation, strips historical steering markers from Client transcript views, and blocks parent-child Segment checkpoint sharing.

All durable state resets therefore happen as explicit events appended during live `Agent` `setup`, never inside `SessionPersistence` or `SessionData.fork`:

| Durable state | Main Session branch (`origin: undefined`) | Side conversation (`origin: 'side'`) |
|---|---|---|
| Messages, compaction summaries, request header, system prompt sections, tool history | Inherited | Inherited |
| Model selection, Agent preset, permission preset, sandbox mode, approval policy, `cwd` | Inherited (live route uses dynamic `provider` / `model` / `reasoningEffort` fallback) | Inherited (same dynamic default model fallback) |
| Title, token usage, statistics, turn outline | Inherited (Client may rename live branch) | Token usage/outline inherited; `sidechat.fork` records numbered initial side title in `setup` |
| Worktree records | Inherited, marked as not created by the child | Same |
| Queued input (`inbox`) | `latest-completed-turn` stops before post-turn `agent/inbox/spliced`; `exact` cuts preserve point-in-time `inbox` (identical across cold and live branches) | Cleared in `setup` by durable `canceled` `agent/inbox/spliced` events (`agent.inbox.clear()`) on both `sidechat.fork` and `session.fork({ origin: 'side' })` |
| Todo list, plan mode, and goal | Inherited in log (process-local goal continuation stays disarmed until resumed; todo resets on next turn) | Cleared on demand in `sidechat.fork` `setup` via durable `todo/write []`, `plan/mode { active: false }`, and `goal/change` (`operation: 'clear'`); `session.fork({ origin: 'side' })` clears `inbox` only |
| Unopened step claims (`session/end-seed`), retry counters, open user questions, action cards, subagent catalog, team tasks | Not inherited (scoped to own events `>= inheritedEventCount` or reset at `session/end-seed`) | Not inherited |

Parent and child coexist independently for both Branch and Side conversation; neither feature mutates or archives the source Session's log or transfers process-local handles (terminals, schedules, file-change baselines, LiveShare rooms) away from the source (`sidechat` only records the new side conversation id on the source asynchronously after publication).

### Order and failure guarantees

- If `plan(source)`, preset resolution, cut resolution (`SessionForkError`), or `SessionPersistence.create` fails before commit, no child artifact or directory remains on disk and no write handle leaks.
- If `ctx.agents.createFromData` fails after `forkSessionData` commits the child, `createFromData` closes the child `SessionData` write handle; the child remains a valid balanced stored Session on disk.
- If `workspace.attachSession(childId)` fails after publication (or after cold close), the error is reported as `RemoteError('session/workspace-attach-failed', ..., { sessionId: childId, workspaceId })`.

### Relation to existing records

- #9063 landed `SessionData`, `SessionDataService`, `ReadonlySessionData.fork`, `agents.createFromData`, and `SessionCommandController.fork`; #9832 removed `SessionStore.fork`.
- The [Session capability protocols](2026-09-10-session-capability-protocols.md) proposal placed `fork` on a live-session service; this Note places data fork on `ReadonlySessionData` (with cut resolution in `@deepseek-ai/dsh-session-fork`) and keeps live Agent activation in `@deepseek-ai/dsh-api-session-controller`.

### Pull request sequence

| Step | Change | Kind | Requires |
|---|---|---|---|
| 1 | Replace `parentSource.events` with `parentSource.continuation` in `SessionPersistence.create` (both SQLite and JSONL drain active parent writers, verify `endSeq` stored events, and clean up failed creates) and reject `at >= persistedEventCount` in `ReadonlySessionData.fork` | Interface | Nothing (#9063 and #9832 are merged) |
| 2 | Add pure Session-layer `@deepseek-ai/dsh-session-fork` (`resolveForkBoundary` and `forkSessionData` over `ReadonlySessionData` supporting `exact`, `latest-completed-turn`, `latest-started`, and `message-before`), expose `ctx.sessionController.forkSession` (with `atSeq: 'latest'`, `activate: false` cold fork, dynamic `reasoningEffort` model fallback, and `origin: 'side'` `inbox` clearing), and migrate `client-ui-sidechat` onto it | Behavior | Step 1 |

## Alternatives considered

**Have `SessionPersistence` synthesize `forked` turn-closing events, or store a cut without `continuation` and append closers afterward.** Rejected. Turn-closing rules and model-facing tool-error wording belong to `@deepseek-ai/dsh-session`, not storage backends; writing closers in a second step would expose an unfinished turn between writes that a write open would misclassify as `interrupted`.

**Put `ctx.sessionQuery`, `RemoteError`, `Agent` activation, `agentPresets`, or a separate `agent-fork` package in Layer 3.** Rejected. `dsh-session-query` depends on `session-store`, `session-title`, and `tool-todo`, and `RemoteError('session/fork-unavailable')` belongs to the API protocol. Keeping `@deepseek-ai/dsh-session-fork` strictly over `ReadonlySessionData` and `SessionForkError` keeps `packages/session/` free of API, Agent, preset, and Workspace dependencies, while reusing `ApiSessionAgentController` in `dsh-api-session-controller` avoids duplicating `composeAgent` in a separate `agent-fork` package.

**Discard the entire enclosing Turn when `message-before` targets a mid-turn steering message.** Rejected. A steering `user/message` opening step `k > 1` runs after steps `1 .. k - 1` and their tool results have already completed in the log; cutting at step `k - 1`'s `step/end` preserves completed work and closes Turn `T` cleanly with `forked`.

**Skip inherited `inbox` events inside the `inbox` projection fold by reading `header.origin` instead of writing durable `canceled` splices.** Rejected. Skipping `< inheritedEventCount` insertions breaks replay of logs with subsequent `removedCount` splices, resurrects discarded queued input when branching from a side conversation, strips steering markers from Client views, and prevents parent-child Segment checkpoint sharing.

**Define `{ kind: 'latest-started' }` on a live Session by the unflushed on-disk event count.** Rejected. Live writers buffer accepted events asynchronously; cutting at the last flushed disk offset can slice into a turn that already emitted `turn/end` in memory. Bounding to the observed in-memory cursor while Layer 1 drains the active writer preserves completed turns.

## Acceptance criteria

- `SessionPersistence.create` with `parentSource` receives only `{ sessionId, endSeq, continuation }`, drains any active parent writer, verifies `endSeq` stored events on both SQLite and JSONL, leaves no partial child artifact on failure, and produces identical child logs across both backends.
- `ReadonlySessionData.fork` rejects `at >= persistedEventCount` with `SessionForkError` (`INVALID_BOUNDARY`), so `inheritedEventCount` always equals `parentSource.endSeq`.
- `@deepseek-ai/dsh-session-fork` depends on no `session-query`, `typert-protocol`, `Agent`, `agentPresets`, `agentDefaultModel`, or `Workspace` package; unsatisfied semantic cuts (`latest-completed-turn`, `latest-started`, `message-before`) and out-of-range `exact` cuts throw `SessionForkError`, mapped by `ctx.sessionController.forkSession` to `RemoteError('session/fork-unavailable')`.
- `client-ui-sidechat` no longer calls `buildForkSeed` or `ctx.agents.create({ seed, parentSource })`; both `session.fork` and `sidechat.fork` route through `ctx.sessionController.forkSession` and `@deepseek-ai/dsh-session-fork`.
- `session.fork` supports `atSeq: 'latest'` and cold `activate: false` main-Session forks (closing `SessionData` without starting an `Agent`), and clears inherited pending `inbox` whenever `origin === 'side'`; `sidechat.fork` preserves its numbered initial title and durable `inbox`, `todo`, `plan`, and `goal` resets.

## Risks

- **Crashed source opened read-only vs resumed for write:** because `persistedEventCount` excludes in-memory `interrupted` closers, `{ kind: 'latest-completed-turn' }` on an unrepaired crashed Session selects the previous persisted `turn/end` (omitting the crashed final turn) until a write open durably repairs that turn with `interrupted`, whereas `{ kind: 'latest-started' }` includes the crashed turn up to `persistedEventCount - 1` and closes the child with `forked`.
- **JSONL parent read on fork creation:** JSONL `create` with `parentSource` now opens and sequentially reads (and decompresses, when compressed) the parent's first `endSeq` stored events instead of writing caller-supplied `events`, so an unmigrated or unreadable parent log on disk fails fork creation immediately just as cold read and SQLite do.
- **Same-step `message-before` cuts:** cutting before a second or later input `user/message` inside step `k` closes step `k` and Turn `T` with `forked`, leaving the earlier input message(s) of step `k` in a closed turn without an assistant reply until a subsequent turn is started.
- **Cold-forked Sessions without deletion:** a child created with `activate: false` and never resumed remains in persistence until Session deletion is supported.
