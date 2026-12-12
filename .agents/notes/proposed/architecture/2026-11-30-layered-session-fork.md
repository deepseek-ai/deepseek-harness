# Agent Note: Layered Session fork for conversation branch and side conversation

Status: proposed

English | [中文](2026-11-30-layered-session-fork.zh.md)

## Problem

A fork creates a new Session, the child, whose event log starts with a stored prefix of another Session, the source. Two conversation features fork a Session by `SessionId`: branching a conversation (`session.fork` in [`packages/api/session-controller`](../../../../packages/api/session-controller/src/commands.ts)) and opening a side conversation (`sidechat.fork` in [`packages/experimental/client-ui-sidechat`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts)).

`session.fork` calls [`ReadonlySessionData.fork`](../../../../packages/core/session-data/src/data.ts) and `agents.createFromData`. Three defects remain:

1. **A child can inherit events its source never stored.** Opening a crashed Session for reading appends `interrupted` turn closers in memory after `persistedEventCount`. `SessionCommandController.fork` selects the cut over `source.events`, which includes those closers, and `ReadonlySessionData.fork` accepts the cut and lowers only `parentSource.endSeq` with `Math.min`. The child's `inheritedEventCount` then exceeds the prefix it shares with the source, and the difference is closers that exist only in the child. [A test](../../../../packages/api/session-controller/tests/fork-source.host.spec.ts) records this as intended. Its cost is that `inheritedEventCount` and `parentSource.endSeq` are two values every backend and every `inheritedEventCount` reader must keep apart, and that the child reports a crash for a turn its source may later complete.
2. **`sidechat.fork` reimplements the Host fork.** [`forkSideConversation`](../../../../packages/experimental/client-ui-sidechat/src/fork.ts) calls `buildForkSeed` and `ctx.agents.create({ seed, parentSource, inheritedEventCount })` and repeats source observation, Workspace lookup through `parentSession` lineage, `agentPresets` composition, default model options, and Workspace attachment from `SessionCommandController.fork`.
3. **Two Host paths create side conversations with different state.** `session.fork` accepts `origin: 'side'` and records the source, but it clears no inherited input, todo list, plan mode, or goal. `sidechat.fork` clears all four. No caller in this repository passes `origin` to `session.fork`.

## Proposal

Fix the stored-cut rule in `SessionData`, replace the full child log in `SessionPersistence.create` with the child's own events, and give `session.fork` and `sidechat.fork` one Host implementation in the Session Controller. The plan adds no package and no wire field, and removes one request field.

### Terms

- **Source and child:** the Session whose stored prefix the fork inherits, and the new Session.
- **Cut (`at`):** the inclusive `SessionSeq` of the last stored source event the child inherits. A cut of `9` means the child inherits events `0 .. 9`, and `endSeq` and `inheritedEventCount` are both `10`.
- **Continuation:** the child's own first events, starting at `endSeq`: `session/end-seed { inherited: true }`, then `forked` closers (`tool/result`, `step/end`, `turn/end { reason: { kind: 'forked' } }`) when the cut lies inside an open turn.
- **Stored, loaded, live:** a stored Session exists only in persistence. A loaded Session has its header and events in memory as `ReadonlySessionData` or `SessionData`. A live Session is entered in `ctx.sessions` and has a published `Agent`.
- **Setup:** the work `agents.createFromData` runs after the `Session` enters `ctx.sessions` and before the `Agent` is published.

### Steps of a Host fork

1. `SessionCommandController.forkSession` observes the source through `ctx.sessionQuery.observeSession`. A cold source is opened for reading and no `Agent` is started for it. A missing source is reported as `RemoteError('session/not-found')`.
2. The caller's `plan(source)` checks `source.header` and returns a cut, child header fields, and optional setup hooks.
3. `forkSession` finds the Workspace that owns the source and composes the child's Agent preset, before any child data is written.
4. `forkSession` resolves the cut to a `SessionSeq` over the stored events and calls `source.data.fork(childId, { at, meta })`.
5. `ReadonlySessionData.fork` validates the child log and stores the child in one commit.
6. `forkSession` publishes the child through `ctx.agents.createFromData` and attaches it to the Workspace.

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
| `SessionPersistence` | `packages/session/session-persistence*` | `create` with `parentSource.continuation` | Store the child as the source's first `endSeq` events followed by the continuation, in one commit | Turns, cut selection, features, Agents |
| `SessionData` | `packages/core/session-data` | `ReadonlySessionData.fork(childId, { at, meta })` | Reject a cut that is not stored, build the child header and the continuation, validate the complete child log | Which cut a feature wants, `RemoteError`, Agents |
| `Session` and `Agent` | `packages/core/session-store`, `packages/core/agent` | None; `agents.createFromData` and `agents.resume` | Make writable `SessionData` live | That the data came from a fork |
| Session Controller | `packages/api/session-controller` | `forkSession(sessionId, plan)` | Observe the source, resolve the cut, compose the Agent preset, publish the child, attach the Workspace, map failures to `RemoteError` | Feature names, feature state |
| Feature callers | `session.fork`, `sidechat.fork` | `plan(source)` | Source eligibility, cut choice, child header fields, durable resets | The source's event array, `persistedEventCount`, storage |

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
- The prefix and the continuation are stored in one commit: a reader sees no child or the complete child.
- Stored formats do not change.

The JSONL backend writes the caller's events and does not read the source; [its test](../../../../packages/session/session-persistence-jsonl/tests/segment-fork-source.spec.ts) records that as intended. Under that rule the two backends accept different requests: SQLite rejects a missing source and a prefix longer than the stored one, and JSONL stores both. No caller in this repository sends either request once `ReadonlySessionData.fork` rejects unstored cuts, so this change corrects no known stored log. It makes both backends accept the same requests and leaves a caller no way to state a prefix that differs from the stored one.

#### SessionData

`ReadonlySessionData.fork` keeps its signature. It changes in two places:

1. It rejects `at >= persistedEventCount` with `SessionForkError` (`INVALID_BOUNDARY`). The in-memory `interrupted` closers of a read open are therefore never inherited, and `inheritedEventCount` always equals `parentSource.endSeq`. A fork that cuts inside the crashed turn still succeeds, and the child closes that turn as `forked`.
2. The `sessionData` provider validates the complete child log in memory, as it does today, and passes only the events from `endSeq` to `SessionPersistence.create`.

`SessionData` writes the events that make the cut log valid, `session/end-seed` and the `forked` closers, because [the session package](../../../../packages/core/session/src/repair.ts) owns those rules. It writes no feature state.

#### Session and Agent

`packages/core/session-store` and `packages/core/agent` have no fork operation. `CreateAgentOptions.parentSource` stays: the fork subagent in [`dsh-subagent`](../../../../packages/subagent/subagent/src/manager.ts) passes `seed` and `parentSource` to `agents.create`, selects its cut as the last `turn/end` before a caller-supplied bound, and creates an unseeded child when the source has no completed turn. That caller is outside this Note.

#### Session Controller

`forkSession(sessionId, plan)` is an in-process method of the `SessionController` service (`ctx.sessionController`), implemented in `SessionCommandController`. It contains the code `SessionCommandController.fork` and `forkSideConversation` share today and no branch on a feature.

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

A pure function in the Session Controller resolves `ForkCut` over the source's stored events, that is, the observed events below `persistedEventCount`:

| Cut | Resolved `at` | Rejects when |
|---|---|---|
| `exact` | `seq` | `seq` is not a stored event |
| `latest-completed-turn` | The last `turn/end`, extended over the following events up to the next `turn/start`, appended `user/message`, or `agent/inbox/spliced` | No `turn/end` is stored |
| `latest-started` | The last stored event | No `turn/start` is stored |

A rejected cut is reported as `RemoteError('session/fork-unavailable')`. The first two rules are `latestCompletedPrefixBoundary` and the `atSeq` check in `SessionCommandController.fork`; the third is `latestStartedBoundary` in `client-ui-sidechat`. The section "A cut before a named message" gives the rules of `message-before`.

`forkSession` reports failures with the codes the two callers use today: `session/not-found`, `session/fork-unavailable`, `session/workspace-attach-failed` carrying the child id, and `gateway/internal`. It passes the Agent options every other Session Controller activation uses, which read the provider, model, and reasoning effort from `agentDefaultModel` on each access; `session.fork` copies the provider and model once and omits the reasoning effort today.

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

Every projection folds inherited events with the same transition rules for every `header.origin`. The `inbox` projection does not skip inherited `agent/inbox/spliced` events: a child that later records a splice with `removedCount` would fail replay with `invalid persisted inbox splice`, a branch forked from a side conversation would restore input the side conversation had discarded, and the Client's steering history, which replays the same events, would lose its markers.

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

- [Session construction consumes Session data](../../implemented/architecture/2026-12-04-session-construction-over-data.md) places fork on `ReadonlySessionData`. This Note keeps that and narrows which cuts it accepts.
- [A side conversation records its source as `parentSession`](../../implemented/architecture/2026-11-26-side-conversation-source.md) defines `origin: 'side'` and `parentSession`. This Note leaves the header fields unchanged and makes `sidechat.fork` their only writer.
- The [Session capability protocols](2026-09-10-session-capability-protocols.md) proposal placed `fork` on a live-session service. This Note keeps data fork on `ReadonlySessionData` and Agent activation in the Session Controller.

### Pull request sequence

| Step | Change | Kind | Requires |
|---|---|---|---|
| 1 | `ReadonlySessionData.fork` rejects `at >= persistedEventCount`; `SessionCommandController.fork` selects its cut over stored events | Behavior | Nothing |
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

**Skip inherited `inbox` events in the fold by `header.origin`.** Rejected for the three failures the Inherited state section lists: failed replay of a later `removedCount` splice, discarded input restored in a branch forked from a side conversation, and lost steering markers in the Client.

## Acceptance criteria

- `ReadonlySessionData.fork` rejects `at >= persistedEventCount` with `SessionForkError` (`INVALID_BOUNDARY`), and no fork child has an `inheritedEventCount` different from the prefix it shares with its source.
- A default `session.fork` of a crashed Session that was only opened for reading inherits stored events only: it selects the last stored `turn/end`, and is rejected with `session/fork-unavailable` when none is stored. The test that expects the inherited `interrupted` closer changes with it.
- `client-ui-sidechat` calls neither `buildForkSeed` nor `ctx.agents.create`; `session.fork` and `sidechat.fork` both run `SessionCommandController.forkSession`.
- `SessionForkRequest` has no `origin` field, and no `session.fork` request creates a child with `origin: 'side'`.
- A side conversation child has an empty input queue, no todo list, no active plan mode, and no goal, and keeps its numbered initial title. A branch child keeps the source's queue as of the cut.
- `message-before` resolves every row of its table to the stated cut or rejection; a cut before a steering message keeps the earlier completed steps of its turn and closes the turn as `forked`.
- `SessionPersistence.create` with `parentSource` receives `{ sessionId, endSeq, continuation }`. SQLite and JSONL store identical child logs, and JSONL rejects a missing source and a source with fewer than `endSeq` stored events.
- Opening a new fork child, for reading or writing, appends no `interrupted` closer.

## Risks

- **The default branch of a crashed Session loses its last turn until the Session is reopened.** While the `interrupted` closers exist only in memory, the default `session.fork` inherits up to the previous completed turn and omits the crashed turn; today it includes that turn. When the crashed turn is the only turn, the fork is rejected with `session/fork-unavailable`; today it succeeds. After a write open stores the closers, the same request includes the turn again. `latest-started` always includes the crashed turn and closes it as `forked`.
- **JSONL fork creation reads the source.** Each fork adds one sequential read of the source's prefix, with decompression for a compressed log; a cold source is read once for the observation and once for the create. A live source whose stored log cannot be read fails the fork, where today the fork succeeds from the events in memory.
- **`message-before` has no caller in this plan.** Tests of the cut function are its only coverage until a feature selects it. Its same-step rule leaves the earlier messages of step `k` in a closed turn with no assistant reply until the child runs another turn.
- **Removing `origin` from `session.fork` is a wire change.** External callers that create side conversations through `session.fork` must call `sidechat.fork`, and the change needs an upgrade guide.
