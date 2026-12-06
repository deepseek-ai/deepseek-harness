---
description: "Canonical Session-log ratings, categories, and notes for finalized assistant messages."
kind: "package-reference"
---

# @deepseek-ai/dsh-message-feedback

English | [中文](README.zh.md)

## Summary

This service records positive or negative ratings, an optional category from the fixed feedback taxonomy, and optional verbatim notes for finalized assistant messages. The canonical Session log owns every creation, edit, and deletion. All three operations resolve the wire `sessionId` to a live Session first: an attached Session answers directly, so a running subagent child is ratable, and an ordinary stored Session is resumed. Feedback is log-only and does not enter model history.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount `dsh-message-feedback` alongside `sessions` and `sessionProjections`. A composition serving Remote calls also needs the Session controller and its persistence stack for the configured `session` lookup. The Web bundle supplies the browser consumer and a note limit of 8192 bytes.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxNoteBytes` | required | Positive safe integer specifying the maximum UTF-8 byte length of one optional note. |

A supplied note must contain a non-whitespace character and fit the configured byte limit. Blank notes return `note-blank`; oversized notes return `note-too-large`. Accepted text is preserved exactly, including surrounding whitespace. Omitting a note clears it. Note validation precedes Session resolution, so an invalid note never loads one. A supplied category must be one of the [fixed feedback categories](../command-feedback/README.md#the-web-feedback-dialog); the Remote schema rejects any other value, and omitting the category clears it.

### Reading and changing feedback

| Operation | Request | Success | Business failures |
|---|---|---|---|
| `list` | Session id | Current items in creation order | None |
| `put` | Session id, message, rating, optional note, optional category, expected version | Current item | Target not found, version conflict, invalid note |
| `delete` | Session id, message, expected version | Item absent | Version conflict |

Create with `ifVersion: null`; edit or delete with the returned version. Stale mutations return `version-conflict` and the current item. Each material put mints a fresh token and preserves the original creation time. A put that repeats the stored rating, note, and category is a no-op: it returns the same item without appending an event. Deleting an absent item succeeds regardless of the supplied version, without appending an event. Recreating a deleted item starts a new creation time and ordering position.

`put`, `delete`, and `list` carry the Session id in the request and resolve it themselves rather than through Typert's `session` lookup, which is Agent-bound and refuses a subagent child by design. An attached Session answers directly — a running or parked continuable subagent child included — and any other id goes to the [Session controller](../../api/session-controller/README.md), which resumes an ordinary stored Session. A child whose Agent has stopped stays unresolvable and rejects with that controller's `session/agent-busy`; the other codes are `session/not-found` for an unknown id, `session/writer-held` when another owner writes the Session, and `gateway/internal` when resuming fails. Resolution failures reject the call instead of returning a feedback business failure. An activated Session stays resident until the Host exits. `list` reads the resolved live Session's projection state and has no cold-storage path.

Targets must be non-empty assistant messages produced by append-origin events. User messages, empty assistant placeholders, and replacement-origin messages return `target-not-found`. Feedback survives restart; a fork starts without owned feedback even when its inherited prefix contains parent feedback.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Canonical log and durability

`feedback/message-put` stores the owning Session id and complete item, including its version and timestamps. `feedback/message-delete` stores the owner and message id. Current state is derived from these events, ignoring other Session owners. Durable payloads are validated before use. No second feedback store exists.

`put`, `delete`, and `list` run against a live Session resolved for that call. `put` and `delete` append through `Session.append` and await `sessions.flush`; a flush without a participating listener fails the call and listener failures propagate. Durability is the registered `session/flush` listeners' contract: the service neither opens a persistence handle nor reads back stored events to verify their result. An ordinary stored Session is resumed by the Session controller during that resolution; the service never reads or writes a cold Session's storage directly and never folds events itself. `list` returns the final projection state of the resolved live Session. Every accepted change is an ordinary `session/event` on the live Session.

A per-Session queue serializes operations within one service instance. Disposal stops admission and drains admitted operations before releasing the service. Persistence failures reject instead of becoming business failures. A failed flush does not roll back an accepted event; callers can list and retry with its version. Successful no-op mutations also flush the current prefix.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Remote service, payload validation, and live Session durability checks |
| [`src/message-feedback-projection.ts`](src/message-feedback-projection.ts) | Package-internal `messageFeedback` Session projection: the pure `init`/`apply` fold of effective items and ratable assistant-message ids |
| [`src/types.ts`](src/types.ts) | Requests, results, and Session event declarations; types only |

See the [feedback subsystem](../../../docs/subsystems/feedback.md), [Session persistence](../../../docs/subsystems/persistence.md), and [browser consumer](../../client/ui-message-feedback/README.md) for their respective APIs.

<a id="model-experience"></a>
## Model Experience

### Message feedback

#### What the model sees

Nothing. `feedback/message-put` and `feedback/message-delete` carry no surface placement, tool, prompt section, or model-facing context. Log export and delivery policies belong to their consumers.

#### Token effect

Zero. Ratings, notes, and service results do not enter model requests.

#### KV Cache effect

Independent. Feedback does not change the model request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Log-only authority:** existing `message_feedback` sidecar data is neither read nor migrated. Those files remain untouched, but their feedback is unavailable through this service.
- **Deletion retains history:** delete removes current feedback, not earlier ratings or notes from the append-only log; it is not a privacy-erasure operation.
- **Live Session resolution:** `put`, `delete`, and `list` resolve the wire id themselves: an attached Session answers directly, and any other id goes through `ctx.sessionController`, whose optional service a composition may omit, leaving only attached Sessions addressable. A subagent child whose Agent has stopped cannot be resolved and stays unratable. A resumed Session stays resident until the Host exits. A `session/flush` listener that resolves without persisting its Session is accepted without detection.
- **Trusted callers:** requests contain no authenticated actor or audit identity. Deployments must protect the Host gateway.
- **Telemetry export:** for all users and providers, including `deepseek-official`, the shipped OTel backend in `FEEDBACK_ONLY` releases the complete canonical prefix only after new own explicit text feedback, rating, note, or category edits, or withdrawal appended to a live Session. The prefix includes context and verbatim notes; later records wait for the next feedback, feedback already in storage never authorizes capture, and `DISABLED` prevents capture. Deployments own redaction; see the [OTel export policy](../../session/session-telemetry-otel/README.md).
- **Projection cost:** effective items and ratable assistant-message ids are host-only state of the `messageFeedback` Session projection the service registers at startup. The registry folds each committed event once; `put` checks its target against that state, and `put`, `delete`, and `list` read the existing items from it without scanning the log in the service. Nothing from this projection is added to client snapshots or Session summaries, and there is no cache or cold-read path.
- **Retention:** `maxNoteBytes` limits one note, not aggregate log size or mutation count.

<a id="dev-note"></a>
### Dev Note

The [package tests](tests/message-feedback.spec.ts) cover current-state and durable-history semantics; the [Loader composition](tests/loader-composition.spec.ts) verifies JSONL durability across a restart.
