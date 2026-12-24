# Agent Note: Compaction trigger without the output reservation

Status: implemented

English | [中文](2026-12-14-compaction-trigger-without-output-reservation.zh.md)

## Problem

The [routed compaction policy](../../archived/architecture/2026-07-20-routed-model-context-and-compaction-policy.md) set the proactive trigger of `dsh-compaction-basic` to `floor(min(W × thresholdRatio, W − O − headroomTokens))` with a 0.8 ratio and 65,536 tokens of headroom, where `W` is the routed context window and `O` the request's output cap. Deducting `O` kept room for a reply of full length on every request. Replies seldom reach the cap, so that room stayed unused while condensation started early: the default DeepSeek route, a 1,048,576-token window with a 256,000-token cap, condensed at 727,040 tokens, 69% of its window, and a 200,000-token window with a 64,000-token cap at 70,464 tokens, 35%. A window no larger than `O` plus the headroom had no trigger and reported a configuration error.

Every condensation replaces history with a summary and invalidates the provider's prefix cache from the replaced position, so an early trigger costs detail and cache reuse in each long session. The deduction is also unnecessary for fitting a request: a conversation request's output cap is lowered to the room its input leaves, and a reply that stops at a lowered cap is condensed and requested again ([README](../../../../packages/compaction/compaction-basic/README.md#use-this-package)).

## Decision

### The trigger keeps part of the window free and ignores the output cap

The trigger is `floor(min(W × thresholdRatio, W − headroomTokens))`. `thresholdRatio` defaults to 0.9 and `headroomTokens` to 32,768, so condensation starts when the free part of the window falls to a tenth of it or to 32,768 tokens, whichever is larger. `O` is not part of the trigger. The default DeepSeek route condenses at 943,718 tokens and the 200,000-token window at 167,232.

The two settings keep their names and types: a window fraction and a count of free tokens. A configuration that sets them stays valid and compacts later by `O`.

Between the input size at which a request's fitted cap falls below `O` and the trigger, a lowered output cap is the ordinary case: on the default route from 759,808 tokens of input, down to about 78,643 output tokens at the trigger.

### The summary cap has its own default

`maxTokens`, the summary output cap, follows a configured `headroomTokens` and otherwise defaults to 65,536, the value it had under the previous default headroom. A deployment that sets a small headroom for a small window still gets a matching summary cap from that one setting.

### The trigger must leave a summary its minimum output

A summary request carries the history up to the trigger, so the room above the trigger bounds its output. Unless a summarization model is configured, `resolveCompactSpec` computes `fittedOutputCap(maxTokens, W, trigger)` and reports a target-specific configuration error when the result is below `minSummaryTokens`. Without the check, every condensation on such a route would build a summary request that is not sent, then cut tool results and leave out the oldest messages. The check ignores the summary instruction and the growth of the step that crossed the trigger; a configured summarization model is exempt because its window is not `W`.

### A tail retention ratio still scales the window less the output cap

Under `retainTail: true`, `retainRatio` scales `W − O`, and a window no larger than `O` is a configuration error for that ratio only. An absolute `retainTokens` and the quote form do not read `O`.

## Testing

`compaction-basic.spec.ts` covers the trigger for six window and output-cap pairs, the headroom bound, the summary-minimum check with its boundary values and exemption, and the tail ratio error. The keyless `compaction-output-reserve` scenario records a step that continues uncompacted with history above `W − O − headroomTokens` and a condensation after the next tool result crosses `W − headroomTokens`.

## Alternatives considered

- **Keep deducting the output reservation** — rejected because the trigger then moves with a cap that replies seldom reach, and a route whose cap is a large part of its window condenses far below that window.
- **Add new settings for the new formula** — rejected because `thresholdRatio` and `headroomTokens` already name a window fraction and a count of free tokens; a second pair would need precedence rules against the first.
- **Document the summary-room requirement without checking it** — rejected because the misconfigured route would shorten every summary request without any report; the configuration error names the route and the settings to change when the model is first used.
- **Let the summary cap follow the resolved headroom** — rejected because the new default headroom would halve the default summary cap as a side effect of a trigger change.

## Deferred

The pre-step check measures the session before the step's claimed input joins it. Input larger than the free room takes the first request above the trigger, where the lowered output cap and overflow recovery apply. Counting that input in the check is deferred.

## Consequences

- Sessions keep more history before each condensation and condense less often: the default DeepSeek route reaches 90% of its window, up from 69%.
- A route's output cap does not move its trigger, and a window no larger than the output cap plus headroom has a trigger.
- Requests close to the trigger are routinely sent with a lowered output cap; a reply cut at that cap costs the cut attempt, a summary request, and a new reply.
- Less of the window is free at the trigger, so an input estimate that is too low or one large step reaches the provider's limit sooner; overflow recovery handles those requests.
- A configuration whose small `headroomTokens` decides the trigger fails at first use until its `maxTokens` or `minSummaryTokens` fits the room; the [upgrade guide](../../../../docs/upgrade-guide/v0.4.0-alpha.1/compaction-pressure-trigger/guide.md) gives the conversion.

This note supersedes the trigger formula, its defaults, and the output-reservation consequence of the archived [routed model context and compaction policy Agent Note](../../archived/architecture/2026-07-20-routed-model-context-and-compaction-policy.md). That note records the decisions on routed capacity, target policy resolution, quote and retention budgets, and pressure failure handling as made at the time; the [package README](../../../../packages/compaction/compaction-basic/README.md) describes their current form.
