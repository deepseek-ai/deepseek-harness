# Agent Note: Message feedback is recorded and read only through live Sessions

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-03-message-feedback-live-sessions.zh.md)

## Problem

The [canonical feedback log decision](2026-09-05-canonical-feedback-log.md) made the Session log the sole authority for message feedback. Its original write path also let the feedback service mutate a stored Session directly: a cold write held a persistence handle, assigned sequence numbers and timestamps, appended, flushed, and broadcast `feedback/committed` so the [OTel decision](2026-09-05-nonofficial-feedback-otel.md) could rebuild a detached Session from the borrowed log prefix. Cold `list` opened the log and folded it again with a private scan.

That design let feedback be recorded without waking an Agent, and let `list` answer without activating a Session. It also created a second mutation lifecycle beside `Session.append` and `sessions.flush`, a second fold rule beside Session projections, and repeated full-log scans on live mutations. A projection-cache read replaced the cold scan late in review, but Sessions stored before this projection existed have no cache row for it, so their existing ratings would stay invisible on a cold `list` until some later checkpoint wrote that key. Re-reading an unseen item with `ifVersion: null` then failed with `version-conflict` even though the projection held the authoritative item.

## Decision

- **One host-only projection owns the derived state.** The package-internal `messageFeedback` Session projection (`stateVersion: 1`) keeps `{ owner, items, targets }`. `apply` records an accepted non-empty append-origin `assistant/message` as a ratable target, replaces or appends `feedback/message-put` items owned by its Session, and removes `feedback/message-delete` items. Unrelated events and other owners keep the same state reference. The registry folds each committed event once. Neither items nor targets enter client projection snapshots or Session summaries.
- **All three operations resolve their own live Session.** `messageFeedback/put`, `delete`, and `list` carry the wire `sessionId` and resolve it inside the service: an attached Session answers directly, and any other id goes through the optional Session controller, which resumes an ordinary stored Session. Resolution bypasses Typert's `session` lookup deliberately, because that lookup is Agent-bound and refuses a subagent child; an attached child's log is therefore readable and ratable while its Agent lives. Opening feedback for a stored Session resumes it, and it stays resident until the Host exits. A Session that cannot be resolved rejects with the Session controller's error code, not a feedback business failure.
- **`list` returns computed projection state only.** It reads `stateOf(session).items`. The service never reads cached rows, header metadata, or stored events, and never folds events itself. Existing ratings are not migrated or rewritten: when the resumed Session's projection folds the canonical log, `list` returns them immediately. The wire result stays success-only: a Session the service cannot resolve rejects the call, so there is no `MessageFeedbackSessionNotFound` business result.
- **Writes use the live durability path.** `put` and `delete` append through `Session.append` and await `sessions.flush`. A flush with no participating listener fails the call; listener errors propagate. The service does not reopen storage to verify the write, because that read cannot make a non-persisting listener durable and would require business code to read stored internals. Durability is the listener contract. A failed flush can leave the in-memory item observable for a retry.
- **Version and target rules are unchanged.** `ifVersion: null` requires that the item be absent; a non-null version must match the current item; stale tokens conflict even when the requested value equals the current value. A matching no-op appends no event but still awaits persistence. Targets are the accepted append-origin assistant messages recorded by the projection.
- **`feedback/committed` is removed.** Only a new own canonical feedback event appended to a live Session authorizes OTel capture through `session/event`. Loading `list` or restoring a Session uploads nothing.

The [canonical-log decision](2026-09-05-canonical-feedback-log.md) still owns log authority, event identity, fork isolation, delivery, and command confirmation. The [OTel decision](2026-09-05-nonofficial-feedback-otel.md) still owns explicit-feedback-only capture; its cold-snapshot branch is superseded here.

## Alternatives considered

**Keep cold writes beside live writes.** This preserves offline recording, but keeps two owners for event ordering and durability. Keeping `feedback/committed` for live writes would require fabricating a second `SessionInspection` snapshot of an already-live log.

**Keep a cold `list` over the projection cache or a log read.** A cache-only cold read serves rows written by this projection, so pre-upgrade Sessions miss until a later checkpoint, and it silently trails the durable log. Opening the log reintroduces a second fold and a second visibility rule. Requiring a resolved live Session gives one answer computed from the canonical log; the accepted cost is activation.

**Overwrite on `ifVersion: null` or make identical values idempotent across stale versions.** Once `list` returns the current item and version, the hidden-item premise for relaxing the version check disappears. Overwriting would make create a blind replace and weaken ABA protection; strict versions remain.

**Keep a post-append storage readback.** Reading the last event proves only what storage already contains at that instant. It cannot detect a listener that later fails to persist, and it couples the service to persistence handles. The flush listener contract is the explicit durability boundary instead.

## Consequences

- Stored feedback remains in the canonical log and becomes visible through `list` as soon as the Session is live; the first list or rating of a stored Session performs that resume. Feedback can still be viewed and recorded offline only where a composition can resume the Session, and each resumed Session consumes Host resources until exit.
- Persistence honesty moves to `session/flush` listeners: a listener that resolves without actually persisting is accepted without detection. Failures are reported, including a missing participant.
- Telemetry loses cold upload of feedback that was never appended live. Historical feedback is not backfilled by `list` or restore; only new explicit feedback authorizes a prefix, which can still contain earlier canonical context. Deployments needing historical telemetry must export it separately.
- The [message-feedback tests](../../../../packages/feedback/message-feedback/tests/message-feedback.spec.ts) cover live and resolved-Session reads, missing lookups, strict versions, fork isolation, and flush failures; [projection tests](../../../../packages/feedback/message-feedback/tests/projection.spec.ts) cover the fold; [OTel tests](../../../../packages/session/session-telemetry-otel/tests/otel.spec.ts) cover live-only capture. The [upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.3/message-feedback-live-sessions/guide.md) records the caller-visible migration.
