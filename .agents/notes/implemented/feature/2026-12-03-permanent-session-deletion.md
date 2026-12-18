# Agent Note: Permanent Session deletion

Status: implemented

English | [中文](2026-12-03-permanent-session-deletion.zh.md)

## Problem

Users can archive a Session and remove a Workspace registration, but nothing removes a Session's stored history. Archiving keeps every log on disk, and the [Workspace registration deletion decision](../../archived/feature/2026-07-27-workspace-registration-deletion.md) deliberately never touches Sessions. A user who wants a conversation gone has no supported way to delete it.

Deleting a Session is harder than deleting a file. A Session can have a live Agent with a running turn, resident subagents, background jobs, and scheduled reminders; another process can have it open; schedules, projection caches, Git worktrees, LiveShare records, and IM bindings hold its id; and subagent and side-conversation children exist only as parts of it. A deletion must not remove a log that another process is writing, must not leave the sidebar showing a half-deleted Session, and must leave a consistent registry after a crash.

## Decision

The GUI offers a Delete item in the Session menu. Deletion is permanent and covers the Session, its subagents, and its side conversations; ordinary forks keep their copied history. Only the GUI exposes it: there is no model tool and no CLI, ACP, or SDK entry.

**Orchestration.** `WorkspaceRegistry.deleteSession` owns the flow because the registry already owns the archive set, the pin set, Workspace accounts, and the Host events that owners listen to. Deletions run one at a time on their own chain, so the durable marker holds one deletion; only the marker write and the finalization enter the registry write queue, and other archive and pin calls never wait for a release.

**Steps.** The registry checks the root and the backend, computes the deletion set, and blocks admission of every member in memory. Then:

**Steps.** The registry checks the root and the backend, computes the deletion set, and blocks admission of every member in memory. Then:

1. `workspace/session-release` asks the holders of live Agents to drain their subagents and dispose them, with a `deleteReleaseTimeoutMs` limit (default 3 seconds).
2. The registry takes a persistence deletion reservation (the cross-process write lock) for every member; a release timeout or a member another process still owns throws `SessionAlreadyOwnedError` and the deletion fails without writing registry state.
3. A durable `pendingDeletion` marker names the deletion set and unpins every member; the archive set is untouched. Admission gates ask `isSessionBlocked`, which unions the archive set, the in-memory deletion gate, and this marker, so new model steps, scheduled deliveries, and Session reuse stop from the start of the deletion, and archive-filtered views never list a member.
4. `workspace/session-deleting` lets owners remove their data while the logs are still readable.
5. The reservations remove the stored history; the JSONL backend renames the Session directory before removing it.
6. Finalization runs after success, failure, or a crash: deleted members leave the registry and any archive or pin entry they held; surviving members keep their prior state. `workspace/session-deleted` announces the members that finalization found gone, which is a subset when some member survives.
4. `workspace/session-deleting` lets owners remove their data while the logs are still readable.
5. The reservations remove the stored history; the JSONL backend renames the Session directory before removing it.
6. Finalization runs after success, failure, or a crash: deleted members leave the registry and any archive or pin entry they held; surviving members keep their prior state. `workspace/session-deleted` announces the members that finalization found gone, which is a subset when some member survives.

**Persistence seam.** `SessionPersistence` provides `capabilities()` and `reserveDeletion(id)`. The JSONL backend implements deletion; the SQLite backend reports `delete: false` and refuses reservations.

**Owners.** The API Session Controller keeps the handles of the Agents it creates or resumes, so it can release them; IM releases its Agent on release and resets its binding when deletion is confirmed. On `workspace/session-deleting`, the projection cache, Git worktrees, and LiveShare remove their records. On `workspace/session-deleted`, schedules delete the tasks that target a member without notifying any Session, and the Session Controller emits `api-session/deleted` for every deleted member so clients drop Sessions that were never live. The Workspace feed publishes the `pendingDeletion` members as a full `deleting` frame, which is the only signal that hides them because deletion never changes the archive set; the baseline carries the same set and a `sessionDelete` capability that gates the menu item.

**Admission block.** `isSessionBlocked(sessionId)` reports a Session archived or in a deletion in progress; registry admission gates use it instead of reading the archive set directly, so no new model step, schedule delivery, or message starts while a deletion holds the gate.

**Left in place.** Content copied elsewhere stays: forks, quoted snapshots, spilled outputs until their retention ends, attachments, telemetry, and search index entries. Browser storage keyed by the Session id stays because nothing reads it again.

## Alternatives considered

**Replay the deletion at the next start after a failure.** A failure after the marker usually comes from the state at that moment, such as work that did not stop or another process that just opened the Session, so the next start is not more likely to succeed. Replay would also require several unfinished deletions to coexist, which a single marker cannot record. Finalizing every failure and letting the user retry is simpler.

**Stop work through the archive stop event.** `workspace/session-stop` makes the Schedule plugin hard-delete active tasks and notify the other Sessions involved. Deletion must notify no Session, and a failed deletion must not lose reminders. Disposing the Agent already stops the turn, subagents, and owned jobs, and the archive gates block scheduled deliveries, so deletion needs no stop step and the archive path stays unchanged.

**Write the marker before stopping work.** A durable marker first archives and hides the members before anything stops, but a refused deletion, such as a release timeout or a member another process owns, would then have to restore the archive set and pins, and clients would see the Session disappear and come back. Releasing and taking the locks first lets the deletion refuse without touching registry state; an in-memory gate blocks admission during that window.

**Probe the write lock before releasing.** A read-only probe cannot tell this process's own Agent from another process. Releasing the local holders first and then taking the real reservation tests ownership in one step.

**Wait for the release without a limit.** Disposal waits for background work to settle, which can take arbitrarily long, and users often delete several Sessions in a row. A failed deletion that frees the chain is preferable to a stuck one.

**Refuse while the Session is active.** Archive admission refuses active Sessions. For deletion the user's choice to delete already implies stopping the work, so a refusal would only add a step.

**Allow deleting a subagent whose creator still exists.** A subagent's log is part of the parent's tool history; deleting it alone would leave the parent pointing at a missing child. A subagent whose creator no longer exists can be deleted alone, because no parent can refer to it.

**Delete ordinary forks with the source.** A fork carries its own copy of the inherited history and is an independent conversation.

## Consequences

Users can remove a conversation and everything that exists only as part of it, including from another window, and a deletion never leaves a half-deleted Session in the registry or the sidebar. The cost is that a failed deletion does not undo its effects:

- Stopped turns and cancelled jobs stay stopped, IM bindings stay reset, owner clean-up already performed stays, and pins are not restored.
- After a release timeout the disposal continues in the background; until it ends the Session reappears but cannot be opened, and a reminder that falls due is delivered to the disposing Agent and lost.
- A Session released before a later failure leaves the client list until the page reloads, because the protocol does not resend a released Session's list item.
- Owner clean-up failures are logged only and can leave orphaned records, including scheduled tasks that later recreate a Session with the deleted id.
- The deletion set is computed once; a subagent created by a running turn after that stays on disk until its creator is gone and it is deleted separately.
- Copies of the content outside the Session, listed above, remain, and the GUI does not say so.

## Testing

Unit tests cover the persistence seam and the JSONL removal, the registry steps, refusals, failures, and crash finalization, each owner listener, the Workspace feed and Remote error mapping, and the client menu, confirmation, toasts, and navigation. `apps/web/tests/session-delete.e2e.ts` deletes an open Session with a side conversation and a fork and a never-opened Session through the Web UI and checks that main clears, each row disappears without a reload, the rows stay gone after a reload, and the fork survives.
