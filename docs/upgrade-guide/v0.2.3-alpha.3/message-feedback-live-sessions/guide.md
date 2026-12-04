---
kind: upgrade-guide
description: "Message feedback operations now require a live Session; cold feedback writes, cold reads, the feedback/committed event, and cold telemetry uploads are removed."
---

# List, rate, and retract message feedback through live Sessions

English | [中文](guide.zh.md)

## Change

`messageFeedback/put` and `messageFeedback/delete` used to accept one request carrying `sessionId` and write directly to that Session's stored log while no Agent was running. Each material cold write emitted `feedback/committed`, and the OTel backend uploaded it as a committed snapshot. `messageFeedback/list` took only a raw `sessionId` and answered from stored data without activating anything.

All three now take the Session as a separate first argument. The Host resolves the wire `sessionId` through the configured `session` lookup and resumes a stored Session before the call runs; the requests no longer carry `sessionId`, and `MessageFeedbackListRequest` is gone (`list(sessionId)` on the generated client). `list` reads only the resolved live Session's projection state, so listing feedback for a stored Session now resumes that Session, which stays resident until the Host exits. `feedback/committed` is gone, cold feedback writes and cold reads are gone, and only a live canonical `feedback/message-put` or `feedback/message-delete` append authorizes OpenTelemetry capture; stored feedback is never uploaded by itself. The projection cache is no longer a message-feedback dependency.

This affects custom Remote clients that call these operations, code that emits or observes `feedback/committed`, Host profiles that mount `dsh-message-feedback` without a `session` lookup resolver or `sessionProjections`, and telemetry receivers that relied on cold feedback uploads.

## Migration

1. Update Remote callers to pass the Session id separately: `remote.messageFeedback.put({ sessionId, messageId, rating, ifVersion })` becomes `remote.messageFeedback.put(sessionId, { messageId, rating, ifVersion })`, `delete({ sessionId, messageId, ifVersion })` becomes `delete(sessionId, { messageId, ifVersion })`, and `list({ sessionId })` becomes `list(sessionId)`. `MessageFeedbackListRequest` is removed and the put/delete requests no longer declare `sessionId`; the generated client from `@deepseek-ai/dsh-message-feedback/remote` exposes the new signatures.
2. Mount `@deepseek-ai/dsh-api-session-controller` and its persistence stack wherever Remote feedback operations reach stored Sessions; without that resolver only Sessions already attached to the running Host are addressable. Direct Host callers pass the resolved live `Session` to `put`, `delete`, and `list`.
3. Stop emitting or observing `feedback/committed` and remove any direct writes of `feedback/message-put` or `feedback/message-delete` to storage. Use `messageFeedback/put`, `delete`, and `list`; they resolve or resume the Session first. Mount `sessionProjections` for the feedback projection; this service no longer requires the projection cache.
4. Treat Session resolution failures as a rejected call for all three operations, not a business result: handle `session/not-found`, `session/agent-busy` for subagent-owned Sessions, `session/writer-held`, and `gateway/internal` for a failed resume. `target-not-found`, `version-conflict`, `note-blank`, and `note-too-large` remain put/delete business failures; `list` has no business failure besides the transport carrier. A resumed Session stays resident until the Host exits.
5. Confirm by opening feedback for a finalized assistant message in a stored Session: `messageFeedback/list` resumes it and returns items folded from the canonical log. Rating or retracting succeeds through the live Session, and a later Host restart lists the same items after another resume. Telemetry collectors receive records only from live feedback appends.
