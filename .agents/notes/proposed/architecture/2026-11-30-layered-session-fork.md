# Agent Note: Layered Session fork for conversation branch and side conversation

Status: proposed

English | [中文](2026-11-30-layered-session-fork.zh.md)

## Problem

A fork creates a new Session, the child, whose event log starts with a stored prefix of another Session, the source. Two conversation features fork a Session by `SessionId`: branching a conversation (`session.fork` in [`packages/api/session-controller`](../../../../packages/api/session-controller/src/commands.ts)) and opening a side conversation (`sidechat.fork` in [`packages/experimental/client-ui-sidechat`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts)).

A read of a crashed Session can add `interrupted` turn closers in memory. If a child inherited them, its inherited event count would exceed the stored prefix it shares with the source. Both features must inherit only stored events and publish the child once. A side conversation must also clear inherited input, the todo list, plan mode, and the goal.

## Proposal

Both features use `SessionCommandController.forkSession`. The controller resolves the cut over stored events and lets each feature specify its setup. [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts) checks the cut and builds the child log. The storage backend takes the prefix from the source and receives only the child's own events from the provider.

### Terms

- **Source and child:** the Session whose stored prefix the fork inherits, and the new Session.
- **Cut (`at`):** the inclusive `SessionSeq` of the last stored source event the child inherits. A cut of `9` means the child inherits events `0 .. 9`, and `endSeq` and `inheritedEventCount` are both `10`.
- **Continuation:** the child's own first events, starting at `endSeq`: `session/end-seed { inherited: true }`, then `forked` closers (`tool/result`, `step/end`, `turn/end { reason: { kind: 'forked' } }`) when the cut lies inside an open turn.

### Steps of a Host fork

1. `SessionCommandController.forkSession` observes the source through `ctx.sessionQuery.observeSession`. A cold source is opened for reading and no `Agent` is started for it. A missing source is reported as `RemoteError('session/not-found')`.
2. The caller's `plan(source)` checks `source.header` and returns a cut, child header fields, and optional setup hooks. Setup is the work `agents.createFromData` runs after the `Session` enters `ctx.sessions` and before the `Agent` is published.
3. `forkSession` resolves the cut to a `SessionSeq` over the stored events, finds the source's Workspace, and composes the child's Agent preset before writing any child data.
4. `forkSession` awaits `source.data.fork(childId, { at, meta, signal })`. The provider validates the log and stores the child in one commit.
5. `forkSession` passes the writable child data to `ctx.agents.createFromData(child, { agentOptions, setup })`. The factory publishes the child.
6. If the source belongs to a Workspace, `forkSession` attaches the child to it.

Example of step 5 when the source has an open turn at events `6 .. 9` and the cut is `9`:

```text
source                              child
0-5  completed turns                0-5  inherited
6    turn/start                     6    inherited
7    step/start                     7    inherited
8    assistant/message              8    inherited
9    tool/call  (no result yet)     9    inherited
10   ... source continues           10   session/end-seed { inherited: true }
                                    11   tool/result (error: outcome not in the inherited prefix)
                                    12   step/end
                                    13   turn/end { turn, reason: { kind: 'forked' } }
```

Events `10 .. 13` are the continuation.

### Responsibilities

| Layer | Package | Fork operation | Responsibility | Does not know |
|---|---|---|---|---|
| `SessionPersistence` | `packages/session/session-persistence*` | `create` with `parentSource.continuation` | Store the child as the source's first `endSeq` events followed by the continuation, in one commit, so a reader sees no child or the complete child | Turns, cut selection, features, Agents |
| `SessionData` | `packages/core/session-data` | `ReadonlySessionData.fork(childId, { at, meta?, signal? })` | Reject a cut that is not stored, build the child header and the continuation, validate the complete child log | Which cut a feature wants, `RemoteError`, Agents |
| `Session` and `Agent` | `packages/core/session-store`, `packages/core/agent` | None; `agents.createFromData` and `agents.resume` | Make writable `SessionData` live | That the data came from a fork |
| Session Controller | `packages/api/session-controller` | `forkSession(sessionId, plan)` | Observe the source, resolve the cut, compose the Agent preset, publish the child, attach the Workspace, map failures to `RemoteError` | Feature names, feature state |
| Feature callers | `session.fork`, `sidechat.fork` | `plan(source)` | Source eligibility, cut choice, child header fields, durable resets | The source's event array, `persistedEventCount`, storage |

[`dsh-subagent`](../../../../packages/subagent/subagent/src/manager.ts) passes the result of `parent.session.readonlyView().fork` to `agents.createFromData`. The caller bounds the cut. The manager locates the last completed turn with `readEvents`. The shared `buildForkCreation` helper then reads the full parent log synchronously with `snapshotEvents()` to build the child history. This path is independent of the Session Controller.

#### SessionPersistence

`create` receives the child header and a `parentSource` carrying the source id, the inherited event count, and the continuation.

```ts ignore-check
interface SessionPersistenceCreateOptions {
  readonly signal?: AbortSignal
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    /** Number of leading stored source events that the child inherits. */
    readonly endSeq: SessionLogOffset
    /** The child's own first events; the first one has seq `endSeq`. */
    readonly continuation: readonly SessionEvent[]
  }
}
```

- With `parentSource`, `endSeq` is the inherited prefix length. `inheritedEventCount`, when also passed, must equal it.
- A backend that shares the source's stored prefix waits for an open writer of the source to store its accepted events, rejects a missing source and a source with fewer than `endSeq` stored events, and links the prefix. SQLite does this today.
- A backend that copies applies the same wait and the same two rejections, then reads the source's first `endSeq` stored events as a read open does and writes them before the continuation.
- Stored formats do not change.

[JSONL fork tests](../../../../packages/session/session-persistence-jsonl/tests/segment-fork-source.spec.ts) cover how the backend waits for the parent writer and leaves no child if the parent fails to store the prefix.

#### SessionData

`ReadonlySessionData.fork(childId, options)` takes the cut, optional child header fields, and an optional `signal` in `SessionForkOptions`. The provider forwards the signal to storage when it creates the child.

1. It rejects `at < 0` or `at >= (persistedEventCount ?? seq)` with `SessionForkError` (`INVALID_BOUNDARY`); `persistedEventCount` bounds a read-only open and `seq` bounds live or writable data, whose open writer the backend drains before reading or sharing the prefix. The in-memory `interrupted` closers of a read open are therefore never inherited, and `inheritedEventCount` always equals `parentSource.endSeq`. A fork that cuts inside the crashed turn still succeeds, and the child closes that turn as `forked`.
2. The `sessionData` provider validates the complete child log in memory and passes only the events starting at `endSeq` to `SessionPersistence.create`.

#### Session Controller

`forkSession(sessionId, plan)` is an in-process method of the `SessionController` service (`ctx.sessionController`), implemented in `SessionCommandController`.

```ts ignore-check
type ForkCut =
  | { readonly kind: 'exact', readonly seq: SessionSeq }
  | { readonly kind: 'latest-completed-turn' }
  | { readonly kind: 'latest-started' }
  | { readonly kind: 'message-before', readonly messageId: MessageId }

interface ForkPlan {
  readonly cut: ForkCut
  readonly meta?: Pick<SessionForkMeta, 'origin' | 'parentSession'>
  /** Runs first in setup, before the Agent preset mounts. */
  readonly beforePresetMount?: AgentSetup
  /** Runs last in setup, after the Agent preset mounts. */
  readonly afterPresetMount?: AgentSetup
}
```

A pure function in the Session Controller resolves `ForkCut` over the source's stored events, that is, the observed events below `source.persistedEventCount ?? (source.cursor + 1)`:

| Cut | Resolved `at` | Rejects when |
|---|---|---|
| `exact` | `seq` | `seq` is not a stored event |
| `latest-completed-turn` | The last `turn/end`, extended over the following events up to the next `turn/start`, appended `user/message`, or `agent/inbox/spliced` | No `turn/end` is stored |
| `latest-started` | The last stored event | No `turn/start` is stored |

[`resolveForkBoundary`](../../../../packages/api/session-controller/src/fork-cut.ts) handles all four cuts, including `message-before` described below. The controller reports a rejected cut as `RemoteError('session/fork-unavailable')`.

`forkSession` propagates errors from `plan(source)` and `agent-preset/*` refusals from preset composition. It reports its own failures as `session/not-found`, `session/fork-unavailable`, `session/workspace-attach-failed` with the child id, or `gateway/internal`. `session.fork` rejects an invalid `atSeq` with `gateway/bad-request` before calling `forkSession`. The controller's Agent options read the provider, model, and reasoning effort from `agentDefaultModel` on each access.

#### Feature callers

- **`session.fork`:** an omitted `atSeq` selects `latest-completed-turn` and a numeric `atSeq` selects `exact`. Its `allowMigration` check stays before the call. The request no longer accepts `origin`; the field is removed from `SessionForkRequest` and from the Client `sessions.fork` options.
- **`sidechat.fork`:** `plan(source)` refuses `side` and `subagent` sources and returns `latest-started`, `{ origin: 'side', parentSession }`, a `beforePresetMount` that cancels inherited input and records the initial title, and an `afterPresetMount` that clears the inherited todo list, plan mode, and goal. Both hooks read inherited state from the child `Agent` they receive, whose log holds the inherited prefix, not from the source's events. Title numbering and the record on the source stay in `client-ui-sidechat`.

### A cut before a named message

`{ kind: 'message-before', messageId }` cuts immediately before one `user/message` inside a turn. Neither `session.fork` nor `sidechat.fork` selects it; it is available to in-process callers of `forkSession`. It resolves by the position of `messageId` in the stored events:

| Position of `messageId` in the stored events | Resolved `at` | Result |
|---|---|---|
| Absent, outside every turn (such as a compaction replacement after `turn/end`), or still queued in `agent/inbox/spliced` | Rejected | The target is not a `user/message` admitted into a turn |
| First input message of turn `T`, step `1` | The completed prefix before turn `T`'s `turn/start`; rejected when no `turn/end` precedes it | Turn `T`'s `turn/start` and `step/start` are not inherited |
| First input message of step `k > 1` in turn `T`, a steering message admitted after step `k - 1` ended | Step `k - 1`'s `step/end`, extended over the following events up to step `k`'s `step/start` or an `agent/inbox/spliced` | Steps `1 .. k - 1` and their tool results are inherited; `SessionData` closes turn `T` as `forked` |
| Second or later input message of the same step `k` | The last event before `messageId` in step `k` that is not a `runtime-context` message | The earlier messages of step `k` are inherited; `SessionData` closes step `k` and turn `T` as `forked` |

### Inherited state

Every projection folds inherited events with the same transition rules for every `header.origin`; the `inbox` projection does not skip inherited `agent/inbox/spliced` events.

A feature that discards inherited state appends events in setup. `SessionPersistence` and `SessionData.fork` append none.

| State | Branch | Side conversation |
|---|---|---|
| Messages, compaction summaries, request header, tool history | Inherited | Inherited |
| Model selection, Agent preset, permission preset, sandbox mode, approval policy, working directory | Inherited | Inherited |
| Title | Inherited; the Client may rename the branch | Replaced in setup by a numbered side title |
| Queued input (`inbox`) | Inherited as of the cut. `latest-completed-turn` stops before input queued after the last turn | Canceled in setup by `agent.inbox.clear()`, which records `agent/inbox/spliced` with `outcome: 'canceled'` |
| Todo list, plan mode, goal | Inherited; goal continuation starts disarmed, as for every newly created `Agent` | Cleared in setup by `todo/write`, `plan/mode`, and `goal/change` events when the inherited prefix left one in effect |
| Input claimed by a step that had not started | Not inherited; `session/end-seed` clears the claim | Same |
| Worktree records, open user questions, action cards, Team mode | Scoped by `inheritedEventCount` in the owning projection | Same |

Neither feature moves a terminal, schedule, or other process-local resource to the child. A branch appends nothing to the source; `sidechat` appends the child's id to the source after the child's first use.

### Order and failures

- A failure in `plan(source)`, Workspace lookup, preset composition, or cut resolution stores nothing.
- If `SessionPersistence.create` fails before its commit, no child is stored. Every failed create releases the child's write handle.
- If `agents.createFromData` fails after the child is stored, it closes the child's write handle. The child remains a complete stored Session and the error is `gateway/internal`.
- If Workspace attachment fails, the child is live and the error is `session/workspace-attach-failed` with the child id. The side conversation Client opens that child.

### Relation to other records

- [Session construction consumes Session data](../../archived/architecture/2026-12-04-session-construction-over-data.md) places fork on `ReadonlySessionData`. This Note keeps that and narrows which cuts it accepts.
- [A side conversation records its source as `parentSession`](../../archived/architecture/2026-11-26-side-conversation-source.md) defines `origin: 'side'` and `parentSession`. This Note leaves the header fields unchanged and makes `sidechat.fork` their only writer.
- [Session data service](../../implemented/architecture/2026-12-01-session-data-service.md) defines `SessionDataService` and how the provider validates the child log before passing `parentSource.continuation` to `SessionPersistence.create`.

### Pull request sequence

| Step | Change | Kind | Requires |
|---|---|---|---|
| 1 | `ReadonlySessionData.fork` rejects `at >= (persistedEventCount ?? seq)`; `SessionCommandController.fork` selects its cut over stored events | Behavior | Nothing |
| 2 | Add `SessionCommandController.forkSession` with the four cut kinds; `session.fork` and `sidechat.fork` call it; remove `origin` from `SessionForkRequest` and from the Client `sessions.fork` options | Refactor and wire change | Step 1 |
| 3 | `SessionPersistence.create` takes `parentSource.continuation`; JSONL reads the source prefix | Interface | Step 1 |

Steps 2 and 3 are independent of each other.

## Alternatives considered

**Persistence builds the `forked` closers, or stores the cut and lets a higher layer append them.** Rejected. The closers and their model-facing wording belong to `@deepseek-ai/dsh-session`. Appending them in a second write leaves a stored child with an open turn, which a write open would close as `interrupted`.

**A separate `@deepseek-ai/dsh-session-fork` package for cut resolution.** Rejected for now. Its only caller would be `forkSession`. The cut rules read `agent/inbox/spliced`, which `@deepseek-ai/dsh-agent` declares, so the package would depend on the Agent package it was meant to stay independent of. A package becomes worthwhile when a second caller needs the same rules without the Session Controller; the fork subagent is the candidate, and its bounded cut is not one of the four.

**Drop the whole enclosing turn when `message-before` names a steering message.** Rejected. A steering message that starts step `k > 1` is admitted after steps `1 .. k - 1` and their tool results are complete in the log. Cutting at step `k - 1`'s `step/end` keeps that work and closes the turn as `forked`.

**Keep `origin: 'side'` on `session.fork` and make it clear inherited input.** Rejected. It would leave two Host paths that create side conversations, of which only one clears the todo list, plan mode, and goal, and it would place a side-conversation rule in the Session Controller, which [carries generic orchestration only](../../../../docs/defensive-patterns/remote-and-api.md).

**A cold fork that stores the child without starting an `Agent`.** Not included. Neither feature in this Note needs it: both publish the child as a live `Agent`. A stored child that is never opened also stays in persistence, because Session deletion does not exist.

**Keep `parentSource.events` and add the source checks to JSONL.** Rejected. A caller could still pass a prefix that differs from the stored one, and the backend would have to read the source and compare event by event to detect it. Reading the prefix costs the same read and removes the second copy.

**Keep inheriting the read-time `interrupted` closers.** Rejected. It keeps the default fork of a crashed, never-reopened Session working with the crashed turn included, which this plan gives up. In exchange, every `SessionPersistence` backend must store a child whose inherited count exceeds its shared prefix, and every projection that scopes by `inheritedEventCount` treats closers the source never stored as inherited.

**Skip inherited `inbox` events in the fold by `header.origin`.** Rejected. A child that later records a splice with `removedCount` would fail replay with `invalid persisted inbox splice`, a branch forked from a side conversation would restore input the side conversation had discarded, and the Client's steering history, which replays the same events, would lose its markers.

## Acceptance criteria

- `ReadonlySessionData.fork` rejects `at >= (persistedEventCount ?? seq)` with `SessionForkError` (`INVALID_BOUNDARY`), and no fork child has an `inheritedEventCount` different from the prefix it shares with its source.
- [A default `session.fork`](../../../../packages/api/session-controller/tests/fork-source.host.spec.ts) of a crashed Session opened only for reading uses the last stored `turn/end` and rejects with `session/fork-unavailable` when none is stored.
- `client-ui-sidechat` calls neither `buildForkSeed` nor `ctx.agents.create`; `session.fork` and `sidechat.fork` both run `SessionCommandController.forkSession`, and `sidechat.fork` still rejects `side` and `subagent` sources with `gateway/bad-request`.
- `SessionForkRequest` has no `origin` field, and no `session.fork` request creates a child with `origin: 'side'`.
- A side conversation child has an empty input queue, no todo list, no active plan mode, and no goal, and keeps its numbered initial title. A branch child keeps the source's queue as of the cut.
- `message-before` resolves every row of its table to the stated cut or rejection; a cut before a steering message keeps the earlier completed steps of its turn and closes the turn as `forked`.
- `SessionPersistence.create` with `parentSource` receives `{ sessionId, endSeq, continuation }`. SQLite and JSONL store identical child logs, and JSONL rejects a missing source and a source with fewer than `endSeq` stored events.
- Opening a new fork child, for reading or writing, appends no `interrupted` closer.

## Risks

- **The default branch of a crashed Session loses its last turn until the Session is reopened.** While the `interrupted` closers exist only in memory, the default `session.fork` inherits up to the previous completed turn and omits the crashed turn. When the crashed turn is the only turn, the fork is rejected with `session/fork-unavailable`. After a write open stores the closers, the same request includes the turn again. `latest-started` always includes the crashed turn and closes it as `forked`.
- **JSONL fork creation reads the source.** Each fork adds one sequential read of the source's prefix, with decompression for a compressed log. The controller reads a cold source once for observation and storage reads it again for creation. A live source whose stored log cannot be read fails the fork.
- **`message-before` has no caller in this plan.** Tests of the cut function are its only coverage until a feature selects it. Its same-step rule leaves the earlier messages of step `k` in a closed turn with no assistant reply until the child runs another turn.
- **Removing `origin` from `session.fork` is a wire change.** External callers that create side conversations through `session.fork` must call `sidechat.fork`, and the change needs an upgrade guide.
