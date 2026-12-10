---
kind: upgrade-guide
description: "Message feedback operations now need a live Session; cold feedback writes, cold reads, the feedback/committed event, and cold telemetry uploads are removed."
---

# List, rate, and retract message feedback through live Sessions

English | [中文](guide.zh.md)

## Change

`messageFeedback/put` and `messageFeedback/delete` used to write directly to a Session's stored log while no Agent was running. Each material cold write emitted `feedback/committed`, and the OTel backend uploaded it as a committed snapshot. `messageFeedback/list` answered from stored data without activating anything.

All three now resolve their request's `sessionId` to a live Session before touching the log. The Host performs that resolution itself rather than through the Typert `session` lookup, because that lookup is Agent-bound and refuses a subagent child by design: an attached Session answers directly, which makes a running or parked continuable subagent child readable and ratable, and any other id is resumed by the Session controller. The wire requests still carry `sessionId`, so caller signatures are unchanged. `list` reads only the resolved live Session's projection state, so listing feedback for a stored Session resumes that Session, which stays resident until the Host exits. `feedback/committed` is gone, cold feedback writes and cold reads are gone, and only a live canonical `feedback/message-put` or `feedback/message-delete` append authorizes OpenTelemetry capture; stored feedback is never uploaded by itself. The projection cache is no longer a message-feedback dependency.

This affects code that emits or observes `feedback/committed`, Host profiles that mount `dsh-message-feedback` without `sessionProjections` or without a Session controller, and telemetry receivers that relied on cold feedback uploads.

## Migration

1. Keep `sessionId` in the request: `remote.messageFeedback.put({ sessionId, messageId, rating, ifVersion })`, `delete({ sessionId, messageId, ifVersion })`, and `list({ sessionId })` keep the signatures of the previous release, and direct Host callers keep passing the request object. `list` gains no business failure; a Session id it cannot resolve rejects the call.
2. Mount `@deepseek-ai/dsh-api-session-controller` and its persistence stack wherever Remote feedback operations must reach stored Sessions. Without that controller only Sessions already attached to the running Host are addressable, and a subagent child is addressable only while its Agent is live.
3. Stop emitting or observing `feedback/committed`, and remove any direct writes of `feedback/message-put` or `feedback/message-delete` to storage. Use `messageFeedback/put`, `delete`, and `list`; they resolve the Session first. Mount `sessionProjections` for the feedback projection; this service no longer requires the projection cache.
4. Treat resolution failures as a rejected call for all three operations, not a business result: handle `session/not-found`, `session/agent-busy` for a subagent child whose Agent has stopped, `session/writer-held`, and `gateway/internal` for a failed resume. `target-not-found`, `version-conflict`, `note-blank`, and `note-too-large` remain put/delete business failures. A resumed Session stays resident until the Host exits.
5. Confirm by opening feedback for a finalized assistant message in a stored Session: `messageFeedback/list` resumes it and returns items folded from the canonical log. Rating or retracting succeeds through the live Session, and a later Host restart lists the same items after another resume. Telemetry collectors receive records only from live feedback appends.
