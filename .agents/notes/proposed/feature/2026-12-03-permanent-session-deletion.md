# Agent Note: Permanent Session deletion

Status: proposed

English | [中文](2026-12-03-permanent-session-deletion.zh.md)

## Problem

Users can archive a Session and remove a Workspace registration, but nothing removes a Session's stored history. Archiving keeps every log on disk, and the [Workspace registration deletion decision](../../archived/feature/2026-07-27-workspace-registration-deletion.md) deliberately never touches Sessions. A user who wants a conversation gone has no supported way to delete it.

Deleting a Session is harder than deleting a file. A Session can have a live Agent with a running turn, resident subagents, background jobs, and scheduled reminders; another process can have it open; schedules, projection caches, Git worktrees, and IM bindings hold its id; and subagent and side-conversation children exist only as parts of it. A deletion must not remove a log that another process is writing and must not leave the sidebar showing a half-deleted Session.

## Proposal

The GUI offers a Delete item in the Session menu. Deletion is permanent and covers the Session, its subagents, and its side conversations; ordinary forks keep their copied history. Only the GUI exposes it: there is no model tool and no CLI, ACP, or SDK entry.

**Orchestration.** `WorkspaceRegistry.deleteSession` owns the flow because the registry already owns the archive set, the pin set, Workspace accounts, and the Host events that owners listen to. Deletions run one at a time on their own chain; only the final registry update enters the registry write queue, and other archive and pin calls never wait for a release.

**Steps.** The registry checks the root and the backend and computes the deletion set. Then:

1. `workspace/session-stop`, the archive stop event, is dispatched once with every member: providers stop the members' work, holders of live Agents dispose them, and owners record what their clean-up needs, with a `deleteReleaseTimeoutMs` limit (default 3 seconds); a timeout throws `WorkspaceSessionReleaseTimeoutError`.
2. The registry takes a persistence deletion reservation (the cross-process write lock) for every member; a member another process still owns throws `SessionAlreadyOwnedError`. Either refusal ends the deletion without writing registry state.
3. The reservations remove the stored history, descendants first; the JSONL backend renames the Session directory before removing it.
4. After success or a removal failure, deleted members leave the header index, their Workspace accounts, and the archive and pin sets, and surviving members keep their registry state.
5. `workspace/session-deleted`, the only deletion-specific event, announces the members that are gone, once and without being awaited; a deletion that removes no member announces nothing.

**Persistence seam.** `SessionPersistence` gains `capabilities()` and `reserveDeletion(id)`. The JSONL backend implements deletion; the SQLite backend reports `delete: false` and refuses reservations until it implements deletion.

**Owners.** The API Session Controller keeps the handles of the Agents it creates or resumes, so it can release them; IM disposes its Agent too. The stop already deleted the active tasks that target a member, without notifying any Session. Owners do their clean-up on `workspace/session-deleted`, for the gone members only: Schedule forgets their remaining task rows; the projection cache removes their records; Git worktrees schedule the archive cleanup for the checkouts the listener read in step 1, so a deleted Session reclaims its checkout under the archive rules and reports the same `worktree/cleanup` events; IM resets its binding; and the Session Controller emits `api-session/removed` for every deleted member, so clients drop Sessions that were never live. That event now means that a Session is gone for clients: a Session leaving the Host registry is re-listed with `api-session/added` while storage holds it, and announced with `api-session/removed` otherwise. LiveShare does not take part: a share of a deleted Session stays in its owner's share list until the owner stops it. The client hides the members locally from the confirmation until the deletion settles and shows them again when it fails.

**No admission block.** The registry writes no state while a deletion runs, and admission gates keep reading the archive set only. A deletion takes a few seconds at most, so a fork, resume, or message that starts for a member in that window is treated as unexpected: it can make the deletion fail, and a side conversation forked from a member keeps the source's history.

**Left in place.** Content copied elsewhere stays: forks, quoted snapshots, spilled outputs until their retention ends, attachments, telemetry, and search index entries. Browser storage keyed by the Session id stays because nothing reads it again.

## Alternatives considered

**Deletion-specific release and outcome events.** A separate release event before the write locks, or one event whose payload settles with the outcome, would keep archive and deletion apart, but every owner would have to learn a deletion concept that differs from archive only in its timeout. Reusing the stop event leaves owners two concepts: stop, shared by archive and deletion, and deleted, for deletion only. The cost is that owner clean-up is not awaited and runs after the stored history is gone, so an owner that needs a log records what it needs on stop.

**Record the deletion in a durable marker.** A marker written at the start could block admission for the whole deletion, let the Host tell clients which Sessions to hide, and let the next start finish a deletion that a crash interrupted. Once every write lock is held, removal rarely fails, while the marker needs a storage version change, a finalization path at start, and a wire frame. A failure usually comes from the state at that moment, so letting the user retry is simpler; a backend with transactional removal can make removal atomic instead.

**Block admission in memory.** A member set held in memory during the deletion would refuse forks and resumes in the release window, but it covers this process only and adds a second admission source next to the archive set. The window lasts a few seconds, so it is not worth the extra state.

**Keep deletion off the archive stop event.** Deletion could dispose Agents without dispatching `workspace/session-stop`, so that a failed deletion keeps its reminders. A stop that also releases its holders is harmless for archive, since owners resume Agents on demand, and the Schedule stop sends no change notice, so a deleted Session notifies no other Session. A failed deletion loses its reminders, which the user chose to delete anyway.

**Probe the write lock before releasing.** A read-only probe cannot tell this process's own Agent from another process. Releasing the local holders first and then taking the real reservation tests ownership in one step.

**Wait for the release without a limit.** Disposal waits for background work to settle, which can take arbitrarily long, and users often delete several Sessions in a row. A failed deletion that frees the chain is preferable to a stuck one.

**Refuse while the Session is active.** Archive admission refuses active Sessions. For deletion the user's choice to delete already implies stopping the work, so a refusal would only add a step.

**Allow deleting a subagent alone.** A subagent's log is part of the parent's tool history; deleting it alone would leave the parent pointing at a missing child. Subagents are deleted with their creator only.

**Delete ordinary forks with the source.** A fork carries its own copy of the inherited history and is an independent conversation.

## Acceptance criteria

- Deleting a Session removes the Session, its subagents, and its side conversations from persistence, the registry, and the client list; a fork of it stays intact.
- Another process holding a member refuses the deletion before anything changes.
- A deletion of a Session with a running turn, resident subagents, and background jobs stops them and completes; no other Session's log gains a message.
- A release timeout or a write lock that cannot be taken refuses the deletion without changing registry state; after a removal failure, surviving Sessions keep their archive state and pins. In both cases the client shows the surviving Sessions again and reports a failure.
- Unit tests cover the persistence seam, the registry steps and failures, and each owner listener; a Web end-to-end test covers the menu item, the confirmation, the result toast, and navigation away from a deleted open Session.

## Risks

- A failed deletion does not undo its effects: stopped turns and cancelled jobs stay stopped.
- After a release timeout the disposal continues in the background; until it ends the Session reappears but cannot be opened, and its stopped reminders are gone.
- A Session released before a later failure leaves the client list until the page reloads, because the protocol does not resend a released Session's list item.
- Owner clean-up runs after the history removal and is not awaited; the registry only logs its failures, which can leave orphaned records.
- The deletion set is computed once; a subagent created by a running turn after that stays on disk.
- A crash during a deletion is not recovered: removed members keep their archive and pin entries, and no deletion is announced, so owners do not clean up for them and rely on their own checks.
- Copies of the content outside the Session, listed above, remain, and the GUI does not say so.
