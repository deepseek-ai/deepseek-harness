# Agent Note: One loop event for every finished model-request attempt

Status: implemented

English | [中文](2026-12-19-agent-request-finish-event.zh.md)

## Problem

The agent loop offered a finished model-request attempt to plugins only when it failed: `agent/request-error` ran for the `error` and `aborted` finish reasons. An attempt with any other finish reason was appended as `assistant/message` before a plugin could act, and an appended message cannot be taken back from the surface.

A plugin that must discard such an attempt had no loop event for it. Context compaction needs one: a reply cut at the output cap (`max-tokens`) is worth discarding when a smaller context lets the model finish. Its only route was to wrap the `llm/stream` waterfall and replace the finish chunk with a failure. That puts every stream chunk through the plugin and logs a failure that the provider did not report.

## Decision

The loop dispatches one waterfall, `agent/request-finish`, once per finished attempt, with the attempt's `reason: FinishReason` in the payload. `agent/request-error` and `RequestErrorAction` no longer exist; the action type is `RequestFinishAction = { kind: 'retry' } | undefined`. The [core subsystem page](../../../../docs/subsystems/core.md#interception-decisions) states the contract.

- **A failed attempt is logged before the dispatch**, as `assistant/attempt`. The default action ends the step with the failure.
- **Any other attempt is logged after the dispatch**: as `assistant/message` by default, or as `assistant/attempt` when a listener returns `{ kind: 'retry' }`, after which the loop sends the step's request again.
- **A listener can log the attempt before it returns.** `discardAttempt()` in the payload logs the attempt as `assistant/attempt` at once, so that Session changes the listener then makes for the resend, such as a compaction, follow it in the log. The loop sends the request again whatever the listeners return, because a logged attempt cannot become the step's assistant message. The call does nothing for an attempt that is already logged and throws once the turn is cancelled.
- **A listener delegates what it does not handle.** `dsh-llm-retry`, `dsh-compaction-basic`, and `dsh-compaction-image-offload` handle failures only and call `next()` for every other finish reason.
- **An attempt that is not yet logged is still settled.** When the turn is cancelled while listeners run, the loop keeps the attempt's text and reasoning as an interrupted `assistant/message`, as it does for a cancellation during streaming. When a listener throws, the loop logs the attempt as `assistant/attempt` and the turn fails with that error.
- **The payload describes the attempt.** It carries the request's call config (`config`), its id in `agent/assistant-stream` frames (`attemptId`), the usage the adapter reported (`usage`), and when the loop sent the request and finished reading its stream (`startTime`, `endTime`). The Session log does not record the send time, and it records the usage of a discarded attempt only inside that attempt's stream.

## Alternatives considered

**Keep `agent/request-error` and add a second event for the other finish reasons.** The two events would share the action type and every payload field except one. A failure is a finish reason, and `reason.kind` already distinguishes it, so a second event name repeats that distinction, and a plugin that treats a cut reply and a context overflow alike would register twice.

**Wrap `llm/stream` and replace the finish chunk with a failure.** The plugin then sees every chunk of every request, the Session log records a failure that the provider did not report, and `LlmFailure` needs a field that marks the replaced finish.

**Act in `agent/turn-stopping`.** That event runs after the reply is appended as `assistant/message`. A listener can only steer another message into the turn: the cut reply stays in the context and the turn still ends with the reason `max-tokens`.

**Change the Session inside the listener before returning `retry`.** For an attempt that did not fail, the listener runs before the attempt is logged, so a compaction done there precedes the attempt in the log although the attempt's request was built before the compaction. The replay script derived from the log, the rebuild of each request from the events before its settlement, and the context-pressure samples read the log in order and would treat the attempt as a request made after the compaction.

**Log every attempt before the dispatch.** The loop would have to choose between `assistant/message` and `assistant/attempt` before the listeners decide, and an appended message cannot be withdrawn.

## Consequences

- Every listener checks `reason.kind` before it acts. A listener that returns `{ kind: 'retry' }` unconditionally resends successful requests without end; the [upgrade guide](../../../../docs/upgrade-guide/v0.3.0-rc.4/agent-request-finish-event/guide.md) gives the migration.
- A listener's work for an attempt that did not fail runs before that attempt is logged, while clients still show its live stream. A retry ends the stream with an `assistant/attempt` settlement, on which clients drop the attempt's live rows.
- Every model request passes one more waterfall dispatch.
- A plugin can discard and resend any finished attempt without wrapping `llm/stream`.
