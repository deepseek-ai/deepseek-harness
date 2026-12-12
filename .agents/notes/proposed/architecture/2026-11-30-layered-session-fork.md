# Agent Note: Layered Session fork for branch, rewind, edit, and side conversation

Status: proposed

English | [中文](2026-11-30-layered-session-fork.zh.md)

## Problem

A fork creates a new Session, the child, whose event log starts with the first events of another Session, the source, stored as a shared prefix or as a copy. Four conversation features use forks: branching a conversation, rewinding it, editing an earlier message, and opening a side conversation.

#9063 introduced [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts), `agents.createFromData`, and the removal of `SessionStore.fork`, and migrated the Session Controller [fork command](../../../../packages/api/session-controller/src/commands.ts) to them. Four structural problems remain across the codebase and open pull requests:

1. Storage still receives the complete child log. `ReadonlySessionData.fork` builds the full `seed` array and passes all events through `SessionDataService.create` into [`SessionPersistence.create`](../../../../packages/session/session-persistence/src/index.ts) (`parentSource.events`). The SQLite backend already discards the leading `endSeq` events and links the parent segments, while the JSONL backend writes `parentSource.events` verbatim without draining an active parent writer or verifying the parent log.
2. Callers outside Session Controller — notably the [side conversation fork](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) — still bypass `ReadonlySessionData.fork` and pass a full `seed` array with `parentSource` to `agents.create`.
3. `ReadonlySessionData.fork` still accepts a cut pointing at an in-memory `interrupted` finishing event synthesized during a read open, producing a child whose `inheritedEventCount` exceeds its shared `parentSource.endSeq`.
4. Durable log inheritance and live Agent runtime handoffs are conflated across open pull requests (`sessionForks` and `agent/forked` in #9142 and #9153, side conversation setup in #9475 and #9669). Log-derived state such as queued input (issue 9179) must agree across stored, restarted, and live children, whereas process-local resources attached to a live Agent (persistent terminals, active schedules, file-change baselines, live-share rooms, right-sidebar tabs) live outside the Session log and only move when a new Session replaces its source (issue 2351).

## Proposal

All features share one cold data-fork primitive across `SessionPersistence` and `SessionData`, while each feature owns its own cut selection, optional live Agent creation (`agents.createFromData`), durable state resets, and post-creation runtime handoffs. No shared layer receives a feature name or a full `seed` of inherited events.

### Terms

- **Session:** a header and an event log. The header holds fixed facts such as the id and the working directory. The log holds events numbered 0, 1, 2, and so on. Events are only added at the end.
- **Source and child:** the Session that the child takes its first events from, and the new Session.
- **Cut:** the number of the last source event that the child inherits. A cut of 9 means that the child inherits events 0 to 9 (`endSeq` is 10).
- **Stored, loaded, live:** three conditions of one Session. A stored Session exists only in persistence. A loaded Session also has its header and events in memory as a `SessionData` object. A live Session also has a `Session` object in the Session store and an Agent that can run turns.
- **Main Session and side conversation:** a main Session has no `origin` (or `origin: 'rewind'`) in its header; a side conversation has `origin: 'side'`.
- **Setup:** the work a feature performs on the child inside `agents.createFromData` after the `Session` enters the Session store and before the `Agent` is published, such as attaching presets, binding model selection, and recording durable reset events.
- **Supersede handoff:** transferring process-local and non-session runtime resources from a replaced source Session to its replacement child after the child becomes live.

### The steps of every fork

1. Read the source as `ReadonlySessionData`. If the source is live, use its data in memory. Otherwise read it from persistence without starting an Agent for the source.
2. Select the exact cut `at` from the source's stored events.
3. Build the child header and the child's continuation events (`ReadonlySessionData.fork`).
4. Store the child in one commit (`SessionPersistence.create`). After this step the child is a complete stored Session that any reader can open.
5. Optional: make the child live with `agents.createFromData`, running the feature's `setup` (or close the loaded `SessionData` to leave the child stored).
6. Optional: the feature performs post-creation runtime actions on the child (such as sending a prompt) and on the source (such as running supersede handoffs and stopping and archiving the source).

Step 3 always adds one marker event after the inherited events. If the cut is inside an unfinished turn, step 3 also adds the events that finish that turn. Example: the source has an unfinished turn at events 6 to 9, and the cut is 9.

```text
source                              child
0-5  completed turns                0-5  inherited
6    turn/start                     6    inherited
7    step/start                     7    inherited
8    assistant/message              8    inherited
9    tool/call  (no result yet)     9    inherited
10   ... the source continues       10   session/end-seed { inherited: true }
                                    11   tool/result (error: the result is not in the inherited events)
                                    12   step/end
                                    13   turn/end { turn, reason: { kind: 'forked' } }
```

Events 10 to 13 belong to the child. They are called the continuation in this Note.

### The layers

| Layer | Its task | Its fork operation | What it does not know |
|---|---|---|---|
| `SessionPersistence` | Store and read bytes | `create` with `parentSource.continuation` | Turns, features, Agents |
| `SessionData` | One loaded Session: header, events, state reads | `fork` at an exact stored cut `at` | Why the fork happens, which cut is useful, Agents |
| `dsh-session-fork` (pure Session-layer library) | Observe a stored or live source, resolve `SessionForkCut` over cursor-bounded stored events, reject unsatisfied cuts with `session/fork-unavailable`, and run `SessionData.fork` to return child `SessionData` | `forkSessionData(ctx, sessionId, plan)` and pure `resolveForkBoundary(log, cut)` | Agents, `agentPresets`, `agentDefaultModel`, Workspaces, feature names, supersede handoffs |
| `Session` and Agent | Make a loaded `SessionData` live and run turns | None. A fork child becomes live through `agents.createFromData` or `agents.resume` like any other Session | That the Session is a fork child |
| Host API (`dsh-api-session-controller`) and feature callers | Source `header` eligibility, declarative `cut` choice, live Agent activation (`composeAgent` preset mount, default model route, `clearInheritedInbox`, `afterPresetMount` resets) or cold `child.close()`, Workspace attachment, and runtime handoffs | `ctx.sessionController.forkSession(sessionId, plan)` called by `session.fork`, `sidechat.fork`, and `rewind.rewind` | Raw `events`, `persistedEventCount`, cut `seq` arithmetic, storage backend internals |

#### Layer 1: SessionPersistence

`create` receives the child header and `parentSource` carrying the source id, the number of inherited events (`endSeq`), and the continuation. It stores a child whose log consists of the source's first `endSeq` stored events followed by the continuation.

```ts ignore-check
interface SessionPersistenceCreateOptions {
  readonly signal?: AbortSignal
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    /** Number of leading source events that the child inherits. */
    readonly endSeq: SessionLogOffset
    /** The child's own first events; the first one has seq `endSeq`. */
    readonly continuation: readonly SessionEvent[]
  }
}
```

- When `parentSource` is present, the inherited prefix length is determined by `parentSource.endSeq` (`inheritedEventCount` if supplied must equal `endSeq`; standalone `inheritedEventCount` remains only for unparented seeded creation).
- The backend reads or links the source's stored events itself. SQLite links the child to the source's stored segments. JSONL reads the source's first `endSeq` stored events and copies them before `continuation`. The caller cannot observe the difference.
- Both backends first wait for an open writer of the source to drain and flush its accepted events so recently committed live events are durable before the cut check runs.
- The inherited events and the continuation are stored in one commit. A reader sees either no child or the complete child.
- `create` rejects when the source does not exist, when the source has fewer than `endSeq` stored events after flushing an active writer, when `endSeq` is zero on a seeded header, or when the child id already exists.
- The backend does not inspect event payloads to find turns, and it receives no feature name.

The change from the present interface replaces `parentSource.events` (the complete child log) with `parentSource.continuation`. Stored formats do not change.

#### Layer 2: SessionData

`ReadonlySessionData.fork` receives an exact cut `at` and optional child header fields.

```ts ignore-check
interface ReadonlySessionData {
  fork(childId: SessionId, options: { at: SessionSeq, meta?: SessionForkMeta }): Promise<SessionData>
}
```

It performs four steps:

1. Verify that `at` is an existing contiguous event of this Session that is stored or accepted for storage (`at < (this.persistedEventCount ?? this.seq)`). Cuts pointing at in-memory `interrupted` finishing events appended only for a read open are rejected with `SessionForkError` (`INVALID_BOUNDARY`), so `inheritedEventCount` and `parentSource.endSeq` are always both `at + 1`.
2. Build the child header from `meta` (inheriting `source.header.cwd` when `meta.cwd` is omitted) and set `isSeeded: true`.
3. Build the continuation: `session/end-seed { inherited: true }` at `at + 1`, followed by `openTurnClosers` with cause `forked` when the cut lies inside an open turn.
4. Validate the resulting child log and store it through `SessionDataService.create`, passing only `continuation` to `SessionPersistence.create`, then return the child as writable `SessionData`.

This layer's sole responsibility is making the sliced log structurally valid and closed: it writes only `session/end-seed { inherited: true }` and, when the cut is inside an open turn, the `forked` finishing events (`tool/result`, `step/end`, `turn/end { reason: { kind: 'forked' } }`), because [the session package](../../../../packages/core/session/src/repair.ts) owns the rules for a valid log and never touches business state (`inbox`, `todo`, or `plan`) or guarantees what conversation content or UI presentation results from a caller-chosen `at`. Without the `forked` finishing events stored atomically at creation, opening a cold child later would misclassify the open turn as a crash and record `interrupted`.

#### Layer 3: Pure Session-layer fork (`dsh-session-fork`)

`@deepseek-ai/dsh-session-fork` (`packages/session/session-fork`) sits directly above `SessionData` as a stateless Session-layer library (`forkSessionData` and `resolveForkBoundary`). It starts no `Agent` and has no dependency on `dsh-agent`, `dsh-agent-default-model`, `dsh-agent-preset-registry`, or `dsh-workspace`.

In `forkSessionData(ctx, sessionId, plan)`, `ctx.sessionQuery.observeSession(sessionId)` opens a cold or live read observation (mapping missing sources to `session/not-found`), and `plan(source)` inspects `source.header` and `source.projections` before any event read to return `{ cut, meta }`. After `plan(source)` resolves, `forkSessionData` snapshots `source.data.readEvents(0, source.cursor + 1)` on the exact observation cut of `source.projections`, resolves `cut` within `persistedEventCount` (excluding read-only in-memory `interrupted` closers), throws `RemoteError('session/fork-unavailable', detail, { sessionId })` when unsatisfied, and calls `source.data.fork(childId, { at, meta })` to return writable child `SessionData` and `source.header`:

- **Exact event (`{ kind: 'exact', seq }`):** the caller-selected `SessionSeq`. Rejected with `session/fork-unavailable` naming the last stored `seq` only when the source has no stored events or `seq` lies outside `0 .. persistedLength - 1` (including read-only in-memory `interrupted` closers). Any open step or turn at `seq` is closed structurally with `forked` events; the caller owns the semantic choice, with no guarantee on business completeness or whether an early cut before a visible message renders as an empty Session.
- **Latest completed turn (`{ kind: 'latest-completed-turn' }`):** turn-granularity cut at the end of the last completed turn (`turn/end`) within the stored prefix, plus trailing non-turn standalone metadata events up to the next `turn/start`, appended `user/message`, or `agent/inbox/spliced`; rejected with `session/fork-unavailable` when no completed turn exists.
- **Message-before (`{ kind: 'message-before', messageId }`):** unified cut shared by Rewind and Edit, cutting immediately before the target `user/message` inside a Turn within the stored prefix (rejecting missing IDs, standalone messages outside every Turn such as post-turn compaction summaries, and queued `inbox` items not yet admitted as `user/message`): when `messageId` is the first input `user/message` of Turn `T`'s first step, resolves Turn `T - 1`'s completed prefix strictly before Turn `T`'s `turn/start` (dropping Turn `T`'s opening `turn/start` / `step/start` shell, and rejecting with `session/fork-unavailable` when `T === 1` has no preceding completed Turn); when `messageId` opens a later step `k > 1` inside Turn `T` (a mid-turn steering message after step `k - 1`'s `step/end`), cuts at step `k - 1`'s `step/end` (plus any trailing standalone event before step `k`'s `step/start` or `agent/inbox/spliced`), preserving Turn `T`'s earlier completed steps and tool results while `ReadonlySessionData.fork` closes Turn `T` with `forked`; when an earlier input `user/message` precedes `messageId` within the same step `k`, cuts at the last non-`runtime-context` event before `messageId` in step `k`, preserving the earlier message(s) in step `k` and closing step `k` and Turn `T` with `forked`.
- **Latest started (`{ kind: 'latest-started' }`):** the last stored event (`seq - 1` on a live source, `persistedEventCount - 1` on a read-opened source) once at least one `turn/start` exists; rejected with `session/fork-unavailable` on a blank or metadata-only Session that has not started a turn. On a live source, selecting from the cursor-bounded in-memory log rather than an unflushed disk counter prevents cutting inside a turn that has already completed in memory; Layer 1 drains the live writer before linking or copying.

#### Layer 4: Session and Agent

`packages/core/session-store` and `packages/core/agent` have no fork operation. `agents.createFromData(child, { mode: 'create', agentOptions, setup })` makes any loaded `SessionData` live: it prepares the `Session`, enters it into the Session store, runs `setup`, and publishes the `Agent`. A stored child that is not made live at creation closes its `SessionData` handle and later becomes live through `agents.resume` like any other stored Session. `SessionStore.fork` is already gone (#9063), and `CreateAgentOptions.parentSource` is removed from `agents.create` (`seed` remains only for non-fork history import and test replay).

#### Layer 5: Host API activation (`dsh-api-session-controller`) and feature callers

No separate `agent-fork` package or stateful `ctx.sessionForks` service sits above `dsh-session-fork`: activating a forked `SessionData` is ordinary Host Agent activation, which `@deepseek-ai/dsh-api-session-controller` (`ApiSessionAgentController`) already owns as the single place that resolves and mounts `agentPresets` (`composeAgent`), binds `installModelSelection` and `agentDefaultModel`, and coordinates Workspace attachment.

`ctx.sessionController.forkSession(sessionId, plan)` chains Layer 3 with Host activation and Workspace attachment: it runs the caller's `plan(source)`, resolves the child's `agentPreset` through `ApiSessionAgentController` before `forkSessionData` writes the child, then either closes the returned `SessionData` cold (`activate: false`, requiring a mounted `sessionPersistence` provider) or activates it through `ctx.agents.createFromData` (running `clearInheritedInbox` before preset mount and optional `afterPresetMount` after preset mount), and finally attaches the child to the source's owning Workspace (walking `parentSession` lineage when needed). All conversation fork entrypoints call `ctx.sessionController.forkSession` with declarative parameters instead of reading `events`, `persistedEventCount`, or `resolveForkBoundary`:

- **`session.fork` (Branch, inside `dsh-api-session-controller`):** passes `{ kind: 'latest-completed-turn' }` or `{ kind: 'exact', seq }` and `activate` (plus `origin: 'side'` when requested on the generic RPC).
- **`sidechat.fork` (`dsh-client-ui-sidechat`):** refuses non-main sources in `plan(source)` and passes `cut: { kind: 'latest-started' }`, `meta: { origin: 'side', parentSession }`, `clearInheritedInbox: true`, and `afterPresetMount` to drop inherited `todo` and `plan`.
- **`rewind.rewind` and Edit (`dsh-client-ui-rewind`):** refuses disallowed sources in `plan(source)`, passes `cut: { kind: 'message-before', messageId }`, `meta: { origin: 'rewind', parentSession }`, and `clearInheritedInbox: true` to `ctx.sessionController.forkSession`, and then runs its own post-publication supersede handoffs and source archiving.

### Durable state inheritance vs live Agent runtime resources

Fork handles two distinct kinds of state differently: durable state folded from the Session event log, and process-local or external resources attached to a live Agent or `SessionId`.

#### Durable log state

Inherited events are part of the child's log, and every projection folds them with the same pure transition rules regardless of `header.origin`. Projections do not skip events below `inheritedEventCount` based on `origin`: skipping inherited `agent/inbox/spliced` insertions would break replay on existing logs that later recorded `removedCount` splices, would resurrect discarded queued input when a main-Session branch is later forked from a side conversation, would strip historical steering-message markers from Client transcript views, and would prevent sharing Segment checkpoints between a main parent and a side conversation child.

Instead, every business-level state reset belongs strictly to Agent creation (`agents.createFromData` `setup`, `agent/created`, and post-publication orchestration), never to storage or `SessionData.fork`: cold Branch preserves inherited state and needs no reset events, while every feature that clears `inbox` or resets `todo` or `plan` creates a live Agent and writes explicit durable events (`agent.inbox.clear()` recording `agent/inbox/spliced` with `outcome: 'canceled'`, `todo/write []`, `plan/mode false`) in its own `setup`:

| Durable state | Main Session child (Branch, Rewind, Edit) | Side conversation (`origin: 'side'`) |
|---|---|---|
| Messages, compaction summaries, request header, system prompt sections, tool history | Inherited | Inherited |
| Model selection, Agent preset, permission preset, sandbox mode, approval policy, working directory | Inherited | Inherited (default model route includes dynamic `reasoningEffort` fallback) |
| Title, token usage, statistics, turn outline | Inherited | Inherited |
| Worktree records | Inherited, marked as not created by the child | Same |
| Queued input (`inbox`) | Branch inherits; Rewind and Edit clear by durable `canceled` `agent/inbox/spliced` events | Cleared by durable `canceled` `agent/inbox/spliced` events |
| Todo list and plan mode | Inherited (todo clears on first child turn) | Reset on demand by durable `todo/write []` and `plan/mode false` events (#9669) |
| Goal | Inherited in log; process-local continuation stays inactive until resumed | Inactive (side notice injected via runtime context reading `header.origin`) |
| Unopened step claims (`session/end-seed`), retry counters, open user questions, action cards, team tasks | Not inherited (scoped to own events `>= inheritedEventCount` or reset at `session/end-seed`) | Not inherited |

#### Live Agent runtime and external resources

Process-local handles and non-session storage keyed by `SessionId` — interactive PTY terminals (`terminal-controller`), scheduled follow-ups (`schedule`), file-change baselines (`workspace-changes`), live-share rooms (`liveshare`), right-sidebar tab layouts, and an active Agent's running turn — are not part of `SessionData`.

- **Coexisting forks (Branch, Side conversation):** parent and child coexist independently. No runtime resource is moved from the source, and no fork event is broadcast to unrelated plugins.
- **Source-replacing forks (Rewind, Edit):** after `agents.createFromData` publishes the replacement child, the feature runs explicit supersede handoffs (such as `session/superseded`) so terminal, schedule, workspace-change, live-share, and UI tab owners rebind to the child, and then stops active work on the source and archives it.

### The four features

| Feature | Source | Cut | Child header | After the child is stored | Effect on the source |
|---|---|---|---|---|---|
| Branch | Stored or live | Latest completed turn (`{ kind: 'latest-completed-turn' }`), or caller-selected exact `seq` (`{ kind: 'exact', seq }`) | `cwd`, `agentPreset` | Make live (or leave stored for cold fork) and attach to the source's workspace; Client assigns a numbered title | None |
| Rewind | Stored or live; main Session (or side conversation once supported) | Immediately before the retracted message (`{ kind: 'message-before', messageId }`) | `cwd`, `agentPreset`, `origin: 'rewind'` (or copied `origin: 'side'` once side-conversation rewind lands), `parentSession` | Make live (`setup` cancels inherited `inbox`), attach to workspace without a numbered title, run supersede handoffs, stop and archive source, open child | Stopped and archived; its log is unchanged |
| Edit | As rewind | Same `{ kind: 'message-before', messageId }` cut as Rewind | As rewind | As rewind, restoring the retracted draft into the composer or submitting the edited prompt | As rewind |
| Side conversation | Stored or live; a main Session | Latest started stored event (`{ kind: 'latest-started' }`: `seq - 1` when live, `persistedEventCount - 1` when read-opened) | `cwd`, `agentPreset`, `origin: 'side'`, `parentSession` | Make live (`setup` cancels inherited `inbox` and resets `todo` / `plan` on demand), attach to workspace, record on source, open in right Sidebar | Records the side conversation id when live or resolved |

### Order and failures

`ReadonlySessionData.fork` never mutates the source. Any mutation or handoff on the source runs after the child is stored (and, for live features, after `agents.createFromData` succeeds).

- If validation or `SessionPersistence.create` fails before the child is stored, nothing is created and no write handle leaks.
- If `agents.createFromData` fails after `ReadonlySessionData.fork` resolves, the child remains a complete stored Session on disk, its write handle is closed, and the error can name the child id.
- If a post-publication step fails (such as workspace attachment or source archiving), the child remains live and the error reports the child id (or logs a warning where archiving is best-effort).

### Relation to open work and to other records

- #9063 already landed `SessionData`, `SessionDataService`, `ReadonlySessionData.fork`, `agents.createFromData`, the Session Controller branch migration, and the removal of `SessionStore.fork` (superseding #8534).
- #9142 introduced a stateful `ctx.sessionForks` service with feature `kind` branches and `agent/forked` notifications; under this design `@deepseek-ai/dsh-session-fork` is a pure Session-layer library (`forkSessionData` and `resolveForkBoundary`) with no `Agent`, `preset`, or `Workspace` dependency, `@deepseek-ai/dsh-api-session-controller` (`ctx.sessionController.forkSession`) owns shared Host Agent activation, preset mounting, and Workspace attachment, and Rewind (#9153) owns its post-publication supersede handoffs and archiving in feature code.
- #9475 and #9669 clear inherited queued input, todos, and plan mode for side conversations through durable events during creation/setup, which aligns directly with the durable reset rule above once `client-ui-sidechat` calls `ReadonlySessionData.fork` and `agents.createFromData`.
- #9535–#9543 add `SessionCatalog` and optional `forkSource` header metadata (#9536). Because `ReadonlySessionData.fork` forwards header metadata and `ctx.sessionQuery.observeSession` already serves cold/live reads, the data-fork refactors below do not block on `SessionCatalog`.
- The [Session capability protocols](2026-09-10-session-capability-protocols.md) proposal placed `fork` on a live-session service; this Note places data fork on `ReadonlySessionData` and keeps live Agent lifecycle separate.

### Pull request sequence

| Step | Change | Kind | Requires |
|---|---|---|---|
| 1 | Replace `parentSource.events` with `parentSource.continuation` in `SessionPersistence` (both backends drain active parent writers and read/link the first `endSeq` stored events; `inheritedEventCount` derives from `endSeq`) and reject unpersisted read-time repair cuts in `ReadonlySessionData.fork` | Interface | Nothing (#9063 is merged) |
| 2 | Migrate `client-ui-sidechat` and remaining `agents.create` fork callers to `ReadonlySessionData.fork` and `agents.createFromData`; remove `parentSource` from `CreateAgentOptions` | Refactor | Step 1 |
| 3 | Extract pure Session-layer `@deepseek-ai/dsh-session-fork` (`forkSessionData` and `resolveForkBoundary` with declarative `SessionForkCut` — `exact`, `latest-completed-turn`, `latest-started`, and `message-before` — and cut-level `session/fork-unavailable` rejection), expose Host activation and Workspace attachment on `ctx.sessionController.forkSession` (supporting `activate: false` cold forks and `clearInheritedInbox`), and route Session Controller, side conversation, and rewind through it | Behavior | Step 2 |
| 4 | Rewind and Edit with source-preserving headers, supersede runtime handoffs, and source archiving | Feature | Step 3 |

## Alternatives considered

**Persistence finishes the unfinished turn, or offers a turn-end operation.** Rejected. The events that finish a turn, and their wording for the model, are rules of the session package. Every backend would have to implement them and inspect event payloads.

**Persistence forks at a cut with no continuation, and a higher layer appends the finishing events afterwards.** Rejected. Between the two writes a reader can open a child that ends inside an unfinished turn, and a later write open would misclassify the open turn as a crash and store `interrupted`.

**Centralize every feature's business rules and runtime handoffs in a stateful `SessionCatalog.fork` or `ctx.sessionForks` service.** Rejected. Each feature has its own source `origin` eligibility, `setup` resets, and post-creation runtime handoffs. Keeping `@deepseek-ai/dsh-session-fork` as a pure Session-layer library that resolves `SessionForkCut` values (`exact`, `latest-completed-turn`, `latest-started`, `message-before`) and forks `SessionData` — while `ctx.sessionController.forkSession` handles Host Agent activation and each feature's `plan(source)` supplies its own eligibility and `setup` callbacks — avoids passing feature names down into shared layers without leaking raw `events` or `persistedEventCount` up into feature code.

**Introduce a separate `agent-fork` package or start Agents inside `dsh-session-fork`.** Rejected. Making a forked `SessionData` live is ordinary Agent activation (`agents.createFromData`), not an Agent-level fork primitive. `@deepseek-ai/dsh-api-session-controller` (`ApiSessionAgentController`) already owns `composeAgent` (`installModelSelection` and `agentPresets`) and `agentDefaultModel` for Host Sessions and is already a dependency of `client-ui-sidechat` and `client-ui-rewind`; putting Agent activation inside `dsh-session-fork` would couple `packages/session/` upward to `Agent`, `preset`, and `Workspace` packages, while a separate `agent-fork` package would duplicate `ApiSessionAgentController.composeAgent`.

**Discard the entire enclosing Turn when `message-before` targets a mid-turn steering message.** Rejected. A steering `user/message` that opens step `k > 1` runs after steps `1 .. k - 1` and their tool calls have already completed in the log. Cutting at step `k - 1`'s `step/end` (or right before a second input `user/message` in the same step), closing the open turn with `forked`, and canceling inherited `inbox` entries in `setup` retracts only the targeted message and subsequent steps without throwing away completed steps of that turn.

**Skip inherited `inbox` events inside the `inbox` fold by reading `header.origin` instead of recording durable `canceled` events.** Rejected. Skipping `< inheritedEventCount` insertions breaks replay of existing side-conversation logs that later recorded `removedCount` splices, resurrects discarded queued input when an ordinary main-Session branch is forked from a side conversation, strips historical steering markers from Client views that read `agent/inbox/spliced`, and prevents parent-child Segment checkpoint sharing. Recording explicit `canceled` splices in the child's own log avoids all four defects.

**Use `'latest'` as the source's unflushed disk event count on a live Session.** Rejected. Because live persistence writers buffer accepted events asynchronously, cutting a live Session at its last flushed offset can slice into a turn that has already emitted `turn/end` in memory and synthesize erroneous `forked` tool errors for a completed turn. Cutting at the live in-memory tail while Layer 1 drains the active writer preserves the completed turn.

**Announce every fork with a generic `agent/forked` event for durable state inheritance.** Rejected for durable state. Transient events reach only listeners running at fork time, causing stored or restarted children to diverge from live children. Runtime events (`session/superseded`) are reserved strictly for transferring non-log live resources when Rewind or Edit replaces a source Session.

**Rewind by removing events from the source.** Rejected. Logs are append-only, and other children may share the source's segments.

## Acceptance criteria

- `SessionPersistence.create` with `parentSource` receives only `{ sessionId, endSeq, continuation }` (no inherited events from the caller), drains an active writer of the source first, and produces identical child logs across SQLite and JSONL.
- `ReadonlySessionData.fork` rejects cuts at or beyond `persistedEventCount` (in-memory read-repair events), so `inheritedEventCount` always equals `parentSource.endSeq`.
- A reader opening a fork child at any time sees either no Session or a complete balanced log; opening a new fork child never appends `interrupted` finishing events.
- No production caller constructs a fork `seed` outside `SessionData`: `client-ui-sidechat`, `client-ui-rewind`, and Session Controller all fork through `ReadonlySessionData.fork`, and `CreateAgentOptions.parentSource` does not exist.
- `@deepseek-ai/dsh-session-fork` depends on no `Agent`, `agentPresets`, `agentDefaultModel`, or `Workspace` package; semantic cuts (`latest-completed-turn`, `latest-started`, `message-before`) without an eligible stored cut reject with `session/fork-unavailable` inside `@deepseek-ai/dsh-session-fork`, explicit `exact` cuts validate only the stored index range `0 .. persistedLength - 1`, and `client-ui-sidechat` and `client-ui-rewind` delegate Host fork activation to `ctx.sessionController.forkSession`.
- Rewind/Edit (`message-before`) and side conversation children record durable cancellation/reset events so their pending input queues are empty (and secondary branches forked from them stay empty), while Branch children preserve the source's queue at the cut; retracting a mid-turn steering message preserves earlier completed steps of that turn and closes the turn with `forked`.
- Rewinding or editing a side conversation preserves `origin: 'side'` and `parentSession`; rewinding or editing a live Session transfers non-log runtime resources through supersede handoffs before stopping and archiving the source.

## Risks

- A crashed source whose final turn ended only via in-memory `interrupted` closers can no longer be forked *at* those synthetic closer events: completed-turn cuts select the previous completed turn, and `'latest'` cuts at `persistedEventCount - 1` so the child stores `forked` closers instead of inheriting synthetic `interrupted` ones.
- JSONL fork creation now reads the parent's first `endSeq` stored events from the parent handle/file after draining any active parent writer, adding one local sequential read on the JSONL backend in exchange for removing full-prefix memory passing on SQLite and enforcing identical parent validation on both backends.
- A cold child that is stored and never made live remains in persistence until Session deletion exists in persistence and the catalog.
- Steps 1 and 2 touch the same surfaces as open pull requests #9142, #9153, #9475, and #9669; landing Steps 1 and 2 first gives those features one shared data-fork base without `seed` or `parentSource` plumbing.
