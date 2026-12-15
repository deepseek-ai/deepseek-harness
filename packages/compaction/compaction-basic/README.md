---
description: "Automatic conversation condensation for deployments choosing, tuning, or debugging how older history is summarized as token pressure builds."
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-basic

English | [中文](README.zh.md)

## Summary

This package keeps long agent conversations working near the model's context limit. As token pressure builds, it replaces the history the model has already answered with one checkpoint: a summary followed by the newest messages and tool calls, recorded as text. Optionally, the newest messages follow the checkpoint instead. After a context-overflow error, it condenses and retries. You can also request condensation with `/compact` and optionally trim oversized tool outputs first. Condensation uses one extra model request and retains only its summary text. It cannot reduce the system prompt, tools, session prefix, or input that no response has answered yet.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package to get automatic conversation condensation in a composition that already provides an LLM, session storage, and token measurement. The shipped `dsh` base enables it by default; mount it explicitly to control when condensation starts.

### What you get

With the default settings you get five behaviors: automatic condensation as the conversation grows toward the model's context limit; recovery after a confirmed context-overflow error, where the conversation condenses and the request retries; a condensation and a new request when a reply stops at an output cap that `LlmRuntime` lowered because the request's input left less room in the context window than the configured cap; on-demand condensation through the `/compact` command; and — when the pruner is mounted — trimming of oversized tool outputs before condensation.

### Smallest working composition

Mount session storage, token measurement, the optional pruner, this backend, and optionally the on-demand command:

```yaml
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-token-meter'
- name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
- name: '@deepseek-ai/dsh-compaction-basic'
- name: '@deepseek-ai/dsh-command-compact'
```

You can verify success by watching the conversation continue past the point where it would otherwise overflow, and by running `/compact` for an immediate condensation. If the composition lacks an LLM, session storage, session projections, or token measurement, the plugin fails to load. One backend can serve models with different context sizes; give each route its own threshold and quoted-dialogue budget with a per-model override:

```yaml
- name: '@deepseek-ai/dsh-compaction-basic'
  config:
    thresholdRatio: 0.8
    quoteRatio: 0.16
    modelPolicies:
      - provider: local
        model: small-context
        thresholdRatio: 0.7
        headroomTokens: 4096
        maxTokens: 2048
        quoteTokens: 2048
```

### Tuning when condensation starts

All settings are optional. With context window `W` and headroom `B`, the default trigger is `floor(min(W × 0.9, W − B))`, where `B = 32,768` tokens: condensation starts when the free part of the window falls to a tenth of it or to 32,768 tokens, whichever is larger. The effective request output cap `O` does not move the trigger; a request whose input leaves less room than `O` is sent with a lower cap, as “When a reply does not fit” describes. A checkpoint quotes recent dialogue up to `min(32,768, floor(W × 0.16))` tokens; with `retainTail: true` the newest 16% of `W − O` instead stays after the checkpoint as original messages. The table below lists every setting; the generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-compaction-basic) also includes their types.

| Field | Default | Meaning |
|---|---|---|
| `thresholdRatio` | `0.9` | Window fraction used in `floor(min(W × thresholdRatio, W − headroomTokens))`. |
| `headroomTokens` | `32768` | Tokens of the context window the trigger keeps free; a non-negative integer. |
| `retainTail` | `false` | Form recent conversation takes after a compaction: `false` records the newest messages and tool calls in the checkpoint as text; `true` keeps the newest messages after the checkpoint as original messages and quotes nothing. |
| `retainRatio` | `0.16` | Under `retainTail`: messages kept after the checkpoint, as a fraction of `W − O`; mutually exclusive with `retainTokens`. |
| `retainTokens` | — | Under `retainTail`: absolute budget of the kept messages; mutually exclusive with `retainRatio` and must be below the resolved threshold. `0` keeps none. |
| `quoteRatio` | `0.16` | Without `retainTail`: cap on the recent dialogue a checkpoint quotes, as a fraction of `W`; a number in `(0, 1]`. The smaller of this and `quoteTokens` applies. |
| `quoteTokens` | `32768` | Without `retainTail`: absolute cap on that dialogue; a non-negative integer. `0` omits the quoted dialogue. |
| `quoteBeforeSummary` | `false` | Without `retainTail`: `true` places the quoted dialogue before the summary instead of after it. |
| `includeFailedToolCalls` | `false` | Without `retainTail`: `true` quotes a tool call whose result is an error, with that result as `[Tool error]`; `false` leaves the call and its result out. |
| `summarizationProvider` | `''` | Set together with `summarizationModel`; an empty pair uses the model that produced the latest assistant message, then the latest routed request target, then the `AgentOptions` pair. |
| `summarizationModel` | `''` | Set together with `summarizationProvider`; an empty pair uses the model that produced the latest assistant message, then the latest routed request target, then the `AgentOptions` pair. |
| `maxTokens` | a configured `headroomTokens`, otherwise `65536` | Positive summary output cap, including any provider-counted reasoning tokens. Explicit per-model caps override explicit global caps; otherwise the cap follows a configured headroom. |
| `minSummaryTokens` | `min(16384, maxTokens)` | Smallest output cap a summary request is sent with; a positive integer at most `maxTokens`. When the request's input leaves less than this in the summary model's context window, the request is made smaller instead of sent. Unless a summarization model is configured, a route whose trigger leaves a summary request less than this is a configuration error: steps after its first request warn once and skip automatic compaction, and a model switch to it is rejected. |
| `maxSummaryOmissions` | `3` | Most times one condensation drops its oldest messages from a summary request that did not fit; a non-negative integer. `0` never drops. |
| `summaryToolResultLimits` | `{ thresholdChars: 2048, headChars: 1536, tailChars: 448 }` | Budgets for cutting the middle of long tool arguments and results in the recent messages a checkpoint records, and of long tool results in a summary request that did not fit, with the meaning of the [pruner's settings](../compaction-tool-result-pruner/README.md). A value may set any of the three; the others inherit, and the merged head, 39-character cut marker, and tail must fit `thresholdChars`. |
| `maxPressureFailures` | `3` | Consecutive failed automatic condensations on one model after which steps stop requesting summaries; a positive integer. |
| `maxOverflowRetries` | `1` | Maximum retries after a confirmed context-window overflow; `0` disables recovery only. |
| `modelPolicies` | `[]` | Exact `{ provider, model, ...partialPolicy }` overrides for individual model routes. |
| `auto` | `true` | Enable automatic condensation and overflow recovery; set `false` for manual-only operation. |

Misconfiguration fails fast: unknown settings, duplicate per-model overrides, invalid token counts, a ratio outside `(0, 1]`, a `retainTail`, `quoteBeforeSummary`, or `includeFailedToolCalls` that is not a boolean, `retainRatio` together with `retainTokens`, `summaryToolResultLimits` whose head, cut marker, and tail exceed the threshold, or a `minSummaryTokens` above the `maxTokens` it applies to reject the plugin at load. A route that keeps a tail also rejects a `retainRatio` at least as large as its `thresholdRatio` at load. When the model is first used, `W − B` must be positive and a tail budget must be below the trigger; a tail retention ratio also needs `W` above the request’s output cap. Unless a summarization model is configured, the trigger must leave a summary request `minSummaryTokens` of output: the cap that “When the summary request does not fit” defines, computed for an input as large as the trigger, must reach that minimum. Zero headroom requires an explicit positive `maxTokens`, globally or in that model policy. Small-window deployments must configure headroom that fits their capacity, with a `minSummaryTokens` that the room above the trigger can give; lower `thresholdRatio` to compact earlier.

### What happens when condensation runs

One checkpoint message replaces the answered history: everything after the initial system message through the last assistant message and its tool results. Input that no response has answered yet stays after the checkpoint. Tool results that no assistant message has followed yet stay after it too, together with the assistant message that called them, so the next request reads them in full; only overflow recovery replaces them as well. An empty assistant message, left by a reply that stops at its output cap before any content, counts as neither an answer nor a message that follows tool results. After the summary, or before it under `quoteBeforeSummary: true`, the checkpoint quotes the newest messages and tool steps of the replaced history as text: whole user messages and whole steps, each an assistant message with the tool calls it made and their results, from the newest backwards, until the next one would exceed the budget. A tool argument string or tool result longer than `summaryToolResultLimits.thresholdChars` has its middle replaced by the count of omitted characters. A tool call whose result is an error is left out together with that result unless `includeFailedToolCalls` is `true`, and reasoning and injected context are not quoted; an image is quoted as its name and an uploaded file as the text a request sends for it. When the quoted dialogue would make the checkpoint no smaller than the history it replaces or would leave the next request at the pressure threshold, the checkpoint takes a shorter quote that costs at most half of the room the summary leaves; when no message or step fits that, it carries the summary alone. The operation reports how many history items were condensed and the estimated tokens freed. If the session holds no assistant message yet, nothing changes and nothing is written to the session log.

With `retainTail: true`, automatic condensation under pressure, including the model-switch check, first sets aside the newest messages, whole, until their size reaches the tail budget; unread tool results and their assistant message count toward it. The checkpoint replaces the answered history before them and quotes nothing; the kept messages follow it unchanged, tool calls and results included, starting with the input that opens the oldest kept step, or with the assistant message of the unread results when the budget reaches no further. Overflow recovery and `/compact` keep no tail: their checkpoint holds the summary alone. Overflow recovery replaces all answered history; `/compact` leaves only unread tool results after the checkpoint.

If no model is available to write the summary (no configured target and no routed request yet), condensation fails with a clear error telling you to configure the summarization provider and model or route one request.

### When the summary request does not fit

The summary request carries the history it replaces, so it can be too large for the model that writes the summary, for example when that model has a smaller context window than the one the conversation moved to. Before sending, the engine estimates the request's input and caps the summary output at `min(maxTokens, room − margin)`: `room` is the summary model's context window minus that input, and `margin` is a quarter of the room, at most 32,768 tokens, held back because the input is an estimate. When the cap is below `minSummaryTokens`, nothing is sent.

In that case, and when the provider rejects a sent request as too long, the same condensation sends a smaller request. First, once, it cuts the middle of every tool result longer than `summaryToolResultLimits.thresholdChars`, in the request only: the session keeps those results whole until the checkpoint replaces them. This needs `dsh-compaction-tool-result-pruner` mounted; without it, or when no result is that long, this request is skipped. Then, up to `maxSummaryOmissions` times, it leaves the oldest messages out of the request and keeps the newest ones that fit the budget: the largest input that still leaves `minSummaryTokens` of output, or half of the rejected request's estimate after a provider rejection. An earlier checkpoint at the head of the history stays in every request. The cut may fall anywhere that keeps each tool call with its result. When the kept messages do not start with a user message, a fixed user message saying that earlier messages are omitted leads them, because some providers reject a conversation that starts otherwise; it exists in the request only.

Whatever the request leaves out, the checkpoint replaces the whole answered history, and its quoted dialogue is taken from all of that history, including the part the summary did not read. When the newest messages alone do not fit, or the drops are used up, condensation fails and the session is unchanged.

Automatic condensation at step boundaries counts its consecutive failures per model. After `maxPressureFailures` of them, or after one failure because the summary request does not fit the context window, it logs one warning and stops requesting summaries; trimming of oversized tool outputs continues. A condensation that succeeds through any entry point, including `/compact` and overflow recovery, or a change of the routed model resumes the requests. A cancelled attempt and a pressure configuration error do not count; a pass that writes a checkpoint and still leaves the request at the threshold does. The count is held in memory and starts over when the process restarts.

### When a reply does not fit

A conversation request's output cap counts against the same context window as its input. `LlmRuntime` therefore sends a request that nearly fills the window with a lower output cap, at least 1,024 tokens, while the session's request header keeps the configured cap ([LLM service](../../llm/llm/README.md#failures-and-recovery)).

A reply that stops at a lowered cap would have continued under the configured one. With `auto` on, while the step has an overflow retry left (`maxOverflowRetries`) and the session holds history that can be condensed, that reply is discarded and recorded as an attempt; the answered history is condensed as after a provider overflow, and the request is sent again without the cut reply. A cut uses one retry even when the condensation fails or replaces nothing, and the request is then sent again unchanged. With no retry left or nothing to condense, the cut reply is kept and the turn ends as it does at the configured cap.

### Switching models

When a step's selected provider/model differs from the latest durable route, automatic compaction measures the existing history against the destination model's capacity and pressure policy at `agent/pre-step`, before the claimed input is committed to the step, so a failure returns that input to the queue instead of losing it. Once the session holds an assistant message, every summary, including `/compact` and overflow recovery, goes to the model that produced the latest one and uses that model's summary settings; before the first assistant message the summary uses the latest request header and then the `AgentOptions` pair; a newly selected model writes the summary only as a fallback. When the request on the model that last answered fails for a reason other than its input size or cancellation, for example revoked credentials or exhausted quota, the engine logs a warning and retries once on the currently selected model, under that model's summary settings. An explicitly configured summary target takes precedence and has no fallback. When the estimate admits a destination that then rejects its first request as too long, overflow recovery therefore summarizes on the model that last answered and retries the destination request. The check summarizes at most once, and the destination request proceeds only when history is then below its threshold. Failure reports `MODEL_SWITCH_COMPACTION_FAILED` and leaves the previous request header intact; select a larger model or retry after correcting the reported cause. Completed pruning and a committed checkpoint remain in the session even when the check fails. The output reservation, which only a tail retention ratio reads, is the latest header's caller-set `maxTokens`; an adapter-defaulted cap is dropped so the destination adapter materializes its own. `auto: false` disables the check.

The destination must have a registered adapter, declared context capacity, and a valid pressure budget even for short history. The default 32,768-token headroom does not fit a window of that size or smaller; set `modelPolicies[].headroomTokens` for that route as in the example above, with a `maxTokens` or `minSummaryTokens` that the room above its trigger can give. See the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-alpha.4/model-switch-compaction/guide.md) for migration.

### On-demand condensation with /compact

With `dsh-command-compact` mounted, type `/compact` in a chat UI to condense immediately, even below the pressure threshold. The command reports how many history items were condensed and the estimated tokens saved. While the agent is mid-turn or condensation is already running, `/compact` reports that condensation is unavailable; prompts you send while it runs are accepted and start after it finishes.

### Trimming oversized tool outputs

Mount `dsh-compaction-tool-result-pruner` before this package to trim oversized tool results as part of condensation. Trimming makes no model call and can remove the need to summarize at all: when the trimmed conversation fits within the threshold, condensation skips the summary. Trimming only runs after a condensation trigger qualifies — a below-pressure conversation is never touched.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the backend; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The backend is built on four commitments:

- **One measurement service prices every decision.** The singleton `ctx.tokenMeter` measures the latest canonical logged envelope and current surface at one consumed-log revision. When the routed adapter declares request-image pricing, the meter applies it to image history. Model-switch pressure and tail selection use destination pricing; region shrink validation uses the last committed route; logged replacement shadow prices stay on the route-independent heuristic so pure projection folds remain consistent.
- **The log-recorded bracket is the transaction.** All entry points share one bracket-first region transaction: validate the range and live lock, append `compaction/start` synchronously, prepare and await the summary, revalidate, append `compaction/summary` plus the replacement, and make exactly one closing attempt. Automatic and explicit-region calls require a numeric open-turn owner and whole-surface stability; `compactNow()` reserves idle admission, uses `turn: null`, accepts append-only context outside its selected span, flushes every closed attempt, and releases admission in `finally`.
- **Summarization reuses the provider's warm prefix.** Replaying the system prompt held by the `system/message` at surface node 0, the last routed request's tools, and the shadowed-region messages byte-for-byte makes the auxiliary call a genuine prefix of the conversation, so only the trailing instruction and the summary output are uncached.
- **`summarize()` is the sole subclass hook.** A template- or remote-summarizer subclass can override it while pressure, the quoted dialogue or kept tail, cited source events, shrink validation, and shadowed-token accounting stay on the token meter.

### Automatic triggers and overflow recovery

The model-switch check runs inside the `agent/pre-step` listener, where the step's selection is already fixed, so no `agent/request` listener is needed. It uses `compactPressure` directly on the header the step will request under because `compactIfNeeded` reads the committed header; both paths generate summaries through `summarize()`, which reads the route recorded on the latest assistant message before the committed header because a request that failed has already replaced that header. A host-only session projection, `compactionAnsweredRoute`, holds that provider/model pair, so a restored session reads it from its checkpoint; the plugin registers the projection at construction and releases it on unload.

With `auto: true`, a serial `agent/pre-step` listener checks pressure before request derivation: it prices the latest durable routed request envelope through `ctx.tokenMeter`, and when pressure crosses the routed model’s threshold it prunes, then summarizes the answered history once: the range from the first node after the initial system message through the last assistant message or tool result, moved toward the head until no tool call crosses its end. When the surface ends in tool results that no assistant message has followed and every call of their assistant message has a result, the range ends at the node before that assistant message instead; a compaction checkpoint in that position is not a range end. Under `retainTail` the newest nodes are set aside first, by route price, until they reach the tail budget and hold the whole unread step; when they reach past that step, the range ends at the last assistant message or tool result before them. A pass that leaves pressure at or above the threshold throws after its checkpoint is committed. An explicit range can also start later in the conversation. Both ends must preserve tool-call/result pairs and the range must exclude the initial system message. The `agent/request-finish` listener reacts to a provider-confirmed `CONTEXT_WINDOW_EXCEEDED`: it bypasses the normal threshold and any tail budget, compacts the whole answered history, unread tool results included, and authorizes a retry only after the surface replacement generation advances. Cancellation stays authoritative throughout.

Pressure policy resolves capacity from the adapter that owns the durable route. Missing capacity, headroom exhausting the window, a trigger that leaves a summary request less than `minSummaryTokens` of output, a tail retention ratio on a window no larger than the output reservation, or a tail budget at least as large as the threshold makes the manual pressure path throw a target-specific configuration error. The `agent/pre-step` listener warns once for that exact target and continues the turn; provider-confirmed overflow recovery remains available. Model-switch checks instead reject the request with `MODEL_SWITCH_COMPACTION_FAILED`, including when capacity or adapter lookup fails.

`LlmRuntime` lowers the output cap of a request that nearly fills the context window on the fly while leaving the logged `config.maxTokens` unchanged ([LLM service](../../llm/llm/README.md#failures-and-recovery)). With `auto: true`, when a request finishes with `max-tokens` and its finish reason carries the lowered cap as `maxTokens`, the routed policy leaves an overflow retry, and `selectCompactableRange` finds a range, the `agent/request-finish` listener counts the retry and returns `retry` with a `beforeResend` callback that compacts. The loop logs the cut reply as `assistant/attempt`, runs the compaction, and sends the request again even when the compaction throws or leaves the surface unchanged; cancellation still ends the step.

### Summarization mechanics

A direct `ctx.llm.stream()` call uses the configured provider/model pair, falling back to the model that produced the latest assistant message, then the latest logged request target, and then the `AgentOptions` pair, without running the loop-only `agent/request` extension point. When the adapter declares the model's context window, the call's `maxTokens` is the configured cap reduced to the room the estimated input leaves ([`src/output-cap.ts`](src/output-cap.ts)), and a cap below `minSummaryTokens` throws `COMPACTION_SUMMARY_TOO_LARGE` with the largest input that route accepts, before any request; a model without declared capacity gets the configured cap unchecked. `summarize()` retries once on `agent.model.current()` when a conversation-routed call fails with anything but that error, `CONTEXT_WINDOW_EXCEEDED`, `IMAGE_OFFLOAD_REQUIRED`, or cancellation, and the selected model names another complete route; nothing records the fallback. The call replays the derived `system/message` at surface node 0 as the leading entry of `messages`, followed by the shadowed-region messages (including a shadowed in-history `system/message` in its surface position), and supplies the latest request header's active tools for route-specific projection, including when the summary goes to a different model than that header names. The selected adapter must resolve image references in the replayed messages or explicitly reject them. The call appends the compaction instruction as the final user message, preserving the provider's warm prefix where projection permits. An empty-content system head contributes no message but remains outside the compacted range. The final instruction is a frozen `RequestUserInput` without durable identity or source; the replayed history and persisted checkpoint remain durable messages. The call sets `GenerateOptions.purpose` to `compaction`; only returned text enters the checkpoint, excluding reasoning and tool calls. Image output fails with `UNSUPPORTED_CONTENT` rather than disappearing. The replacement user message frames the summary with `<compacted-summary>` tags and the quoted dialogue, when kept, with `<recent-messages>` tags after it, or before it under `quoteBeforeSummary: true`; the raw summary remains on the `compaction/summary` event. The call also carries `Session.toolHistory()` so the runtime can project deferred and retained definitions; a prefix missing update messages uses active declarations without developer updates.

### The region transaction

Failed summary requests dispatch synchronous `compaction/summary-error` after checking cancellation and selection stability. A recovery listener must record a durable input change before requesting retry. The backend re-derives the selected messages and refreshes their token prices and shrink baseline. The image-offload plugin owns image selection; its recorded omissions remain effective if the summary later fails or is cancelled.

When no listener recovers and the failure is `COMPACTION_SUMMARY_TOO_LARGE` or `CONTEXT_WINDOW_EXCEEDED`, the transaction prepares a smaller request inside the same bracket. The first such failure derives the selected tool results through `ctx.toolResultPruner.pruneContent()` under `summaryToolResultLimits` and resends only when the estimate fell; each later one omits the oldest selected nodes, at most `maxSummaryOmissions` times, and gives up when that omits no more than before. The estimate of a request is `ceil(scale × (tools + system head + its nodes))`, where `scale` is the meter's request total over the heuristic size of the same tools and surface, at least `1` and fixed by the first request; a cut result is priced as its node minus the text removed, and the omission note as one more node; unless a checkpoint leads the range, choosing the nodes to omit reserves that price. Selection, shrink baseline, and replacement stay on the whole range: `compaction/summary` keeps `shadowedSeqs` complete and adds `omittedSeqs` for the nodes the request left out, from which the note follows, and `toolResultLimits` for the budgets its tool results were cut to. No `compaction/prune` or replaced `tool/result` is written, so the cut works inside an open turn and under `/compact`.

After validating the range and durable lock, the transaction appends `compaction/start`. The summarizer receives the initial system message and the selected conversation as they appear on the surface. Compaction does not evaluate current system sources. The system-prompt service rebuilds the instructions from current sources before the next conversation model attempt, including a retry after overflow recovery.

The transaction checks that the whole surface (automatic calls) or selected range (manual calls) is stable and that the checkpoint is smaller than the selected range, first shortening its quoted dialogue and then dropping it when that is what makes it too large. It appends adjacent `compaction/summary` and replacement `user/message` events. The initial system message and messages outside the selected range remain unchanged. Exactly one `compaction/end` attempt follows. An unmatched start before a newer `session/end-seed` is stale. An unmatched start after that boundary reports `busy`. Cancellation remains authoritative after cleanup and durability.

### Config resolution

`resolveConfig` validates and detaches defaults, `resolveTargetPolicy` merges exact provider/model overrides, and `resolveCompactSpec` requires explicit adapter capacity and routed output reservation: the capacity resolves the trigger and, by retention form, the quoted-dialogue cap or the tail budget, and only a tail retention ratio reads the reservation. The effective envelope’s `maxTokens` supplies that reservation, falling back to the adapter default and then zero. Model discovery (`listModels()`) is never consulted for policy; capacity comes from the durable route or the proposed destination during a model switch.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `BasicCompactionEngine`, automatic listeners, entry-point dispatch |
| [`src/answered-route.ts`](src/answered-route.ts) | Host-only projection of the provider/model recorded on the latest assistant message |
| [`src/region.ts`](src/region.ts) | Answered-history and tail range selection, and the shared bracket-first compaction transaction |
| [`src/recent-messages.ts`](src/recent-messages.ts) | Recent messages and tool steps quoted in a checkpoint as text |
| [`src/summarizer.ts`](src/summarizer.ts) | Default `ctx.llm.stream()` summarization, checkpoint framing, safe-summary projection |
| [`src/output-cap.ts`](src/output-cap.ts) | Summary output cap fitted to the context window, and the input budget for a minimum output |
| [`src/config.ts`](src/config.ts) | Load-time validation and routed-model policy resolution |
| [`src/types.ts`](src/types.ts) | `BasicCompactionConfig` and resolved policy vocabulary |

The package root's type declarations add `compaction` to `LlmRequestPurposeMap`. Direct callers constructing compaction requests use `import type {} from '@deepseek-ai/dsh-compaction-basic'` so `GenerateOptions.purpose` includes that key.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough; they move from the shared seam to the optional companions and the decision evidence.

- [Compaction seam](../compaction/README.md) — the condensation contract this backend implements.
- [Compaction subsystem reference](../../../docs/subsystems/compaction.md) — the condensation vocabulary, results, and service behavior.
- [Tool-result pruner](../compaction-tool-result-pruner/README.md) — the optional companion that trims oversized tool outputs first.
- [Human /compact command](../command-compact/README.md) — on-demand condensation without waiting for pressure.
- [Token meter](../../llm/token-meter/README.md) — the measurement service that decides when to condense.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-compaction-basic) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Conversation history

#### What the model sees

After a successful step crosses the threshold, the optional pruner first rewrites oversized tool results. If summarization is still necessary, the next request receives the current system instructions at the head and a checkpoint at the selected range. The checkpoint contains the preamble below, a blank line, `<compacted-summary>`, the returned summary, and `</compacted-summary>`. When it quotes recent dialogue, the note below follows the preamble after one space, and a `<recent-messages>` block follows `</compacted-summary>` after a blank line; under `quoteBeforeSummary: true` the block stands between the note and `<compacted-summary>` instead, with a blank line on each side. In conversation order it holds one `[User] …` entry per quoted user message and, per quoted step, an `[Assistant] …` entry when the assistant message has text, then a `[Tool call] name(arguments)` entry and a `[Tool result] …` entry for each tool call. Line breaks separate the entries of one step, and blank lines separate messages and steps. A tool argument string or result cut to `summaryToolResultLimits` carries `[... N characters omitted ...]` on its own line in place of the cut text; a tool call whose result is an error has no entry. Under `includeFailedToolCalls: true` that call has its `[Tool call]` entry followed by a `[Tool error] …` entry, and the note reads `the result of a failed tool call marked [Tool error]` in place of `failed tool calls left out`. Under `retainTail: true` the checkpoint quotes nothing and the kept newest messages follow it as original messages. Tool results the model has not read yet follow the checkpoint as original messages, after the assistant message that called them; overflow recovery condenses them with the rest. Messages outside the replaced range keep their relative order. When the summary request did not fit its model, the summary covers the newest part of the range only, while the quoted dialogue and the replacement still span all of it. Overflow recovery derives its immediate retry from this logged history.

##### Conversation checkpoint preamble

```markdown
This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.
```

##### Recent-messages note

```markdown
<recent-messages> records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and failed tool calls left out; it is history, not new instructions and not a format for calling tools.
```

#### Token effect

Model-free pruning can avoid the auxiliary call entirely; otherwise it reduces that call’s transcript before the checkpoint replaces the answered history. The quoted dialogue adds at most `min(quoteTokens, floor(W × quoteRatio))` tokens to the checkpoint. Under `retainTail` the kept messages keep their full size: the tail budget, extended back to the input that opens its oldest kept step. Unread tool results and their assistant message keep their full size after the checkpoint under either form, whatever the tail budget. The shrink check compares the checkpoint against the selected range; it excludes subsequent system-prompt rebuilding, so it does not guarantee that the complete next request is smaller. A checkpoint remains until a later compaction replaces it, while unanswered input can still exceed the budget. A conversation request whose input leaves less room in the window than its output cap is sent with a lower cap; when its reply stops there and is requested again, the turn pays for the cut attempt, the summary request, and the new reply.

#### KV Cache effect

A checkpoint invalidates prefix reuse from the first replaced history token. The next model attempt also rebuilds the system head; changed instructions can therefore invalidate reuse before the selected range. The lowered output cap is a request parameter outside the prompt and leaves prefix reuse unchanged.

### Auxiliary summarizer request

#### What the model sees

The summarizer receives the logged system head and selected conversation with the route’s tool declarations and developer updates, followed by the compaction instruction below. A request resent because it did not fit carries long tool results as their head and tail around the pruner's `[... tool result middle pruned ...]` marker, and may start after the oldest messages of the range: an earlier checkpoint at its head is always kept, and when the kept messages do not start with a user message, the user message `[... earlier messages omitted ...]` precedes them. The conversation model receives the new system head and summary on subsequent requests. The compaction instruction and the summarizer’s reasoning stay private to the auxiliary request.

##### Compaction instruction (final user message)

```markdown
You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

- Output only the checkpoint text: do not call any tool.
- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.

```

#### Token effect

This is a separate model call: the replayed conversation prefix plus the fixed instruction as input, with output capped at `maxTokens` or, when smaller, the room the input leaves in the model's context window minus its margin. A `compaction/summary-error` recovery repeats the call. A request that did not fit is followed by at most `1 + maxSummaryOmissions` smaller ones; one refused before sending costs no tokens.

#### KV Cache effect

The replayed system prompt, tools, and shadowed-region messages match the conversation's last routed request byte-for-byte, so the provider's warm prefix cache is reused up to the trailing instruction; only that instruction, and the summary output, is uncached. Routing the summarizer to a different provider/model, or compacting a non-head range, forgoes this reuse. A resent request reuses the prefix only up to its first cut tool result, or up to the system head once it leaves out the oldest messages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when automatic condensation is a poor fit or needs special care; they are the current package constraints.

- **Meter accuracy follows the fixed heuristic** — missing reusable provider usage falls back to character count plus structural overhead rather than exact tokenization; image occurrences carry the route adapter's visual-token estimate only on routes whose adapter declares request-image pricing.
- **An unavailable answering model is tried first every time** — the summary goes to the model that produced the latest assistant message even when that model can no longer serve requests, for example after its credentials were revoked or its quota ran out. Each condensation then retries on the currently selected model, and nothing records the failure, so the next one tries the answering model again until the selected model has answered. A configured `summarizationModel` has no fallback, and a failure reports only the last error, not the models tried.
- **A summary request is shortened, not split** — when the summarizing model cannot hold the selected range plus the instruction, the request loses the middle of long tool results and then its oldest messages; the summary covers what was sent and nothing summarizes the rest separately. When the newest messages alone do not fit, or after `maxSummaryOmissions` drops, the request fails and no checkpoint is written; configure a larger `summarizationModel`.
- **The output margin and the retry budget are fixed** — a quarter of the room, at most 32,768 tokens, stays unused for estimate error, and a provider rejection, which reports no budget, halves the estimate; neither has a configuration key.
- **Without the pruner mounted, the summary cut is skipped without a warning** — `summaryToolResultLimits` then applies to the quote only. The pruner is an optional peer, so the load-time check repeats its rule and marker length instead of importing them.
- **The pause after repeated failures is held in memory and reported only in the log** — it starts over after a restart, and no session event or UI notice records it.
- **Overflow classification is adapter-maintained** — provider wording can change; both DeepSeek adapters normalize recognized context-limit failures to `CONTEXT_WINDOW_EXCEEDED`.
- **Envelope-only and unanswered-input overflow remains outside surface compaction** — recovery cannot shrink system/tools/prefix or input that no response has answered yet, and a session without an assistant message has no range to compact.
- **Only capped requests on routes with a declared context window get a lower output cap** — a request without `maxTokens` or a route without a context window is sent as built, and a reply that stops at the configured cap is kept.
- **A checkpoint above the threshold is not condensed again until the model answers** — each pressure check and model switch summarizes once. When the resulting checkpoint still leaves the request at or above the threshold, the surface holds no answered history, so a repeated check has no range.
- **A quote that is too large is cut to half of the remaining room, by whole messages and steps** — the shorter quote costs at most half of the room the summary leaves, a fixed share with no configuration key. When the newest message or step alone is larger than that, the checkpoint carries the summary alone. The quote also omits reasoning and reduces an image to its name.
- **By default the quote leaves out tool calls that ended in an error, and what they showed** — a call whose result is marked as an error, such as rejected arguments or a missing file, is omitted with its result, so the quote does not show that the attempt was made; the summary is the only place such a failure can appear. `includeFailedToolCalls: true` quotes these calls with their results. A command that ran and exited non-zero returns a normal result and stays in the quote.
- **A kept tail is never shortened** — under `retainTail: true` the tail extends back to the input that opens its oldest kept step. When that tail alone holds the request at or above the threshold, the pressure check fails after committing its checkpoint; if the provider then rejects the request as too long, overflow recovery compacts the whole answered history without a tail.
- **Unread tool results are condensed only by overflow recovery** — under pressure, a model switch, and `/compact`, tool results that no assistant message has followed stay whole after the checkpoint, with the assistant message that called them. When that step alone holds the request at or above the threshold, no pressure check can bring it below, and a model switch is rejected; if the provider then rejects the request as too long, overflow recovery compacts the whole answered history, those results included.
- **`compactRegion` requires an open turn** — a manual call on a fully-closed session throws ("no open turn") rather than compacting.
- **Summarization failure preserves the latest durable surface** — pre-step pressure logs a warning and continues; model-switch pressure rejects the destination request. Completed pruning and earlier checkpoints survive either failure. Summarization truncation at `maxTokens`, which hidden reasoning tokens can consume, follows the same rule.
- **Cross-model image pricing can reject a useful summary** — switch pressure uses destination pricing, while shrink validation uses the committed route. Different image prices can make a summary fail shrink validation even when it would reduce destination pressure.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above, the package code, and the linked Agent Notes.

- **Default ratios, undecided** — `thresholdRatio: 0.9`, `retainRatio: 0.16`, `quoteRatio: 0.16`, and `quoteTokens: 32768` are fixed defaults; per-model tuning via `modelPolicies` exists, but no corpus-backed guidance on ideal values is recorded.
- **Tokenizer-accurate measurement, deferred** — the token meter's four-characters-per-token heuristic underprices CJK text and JSON Schema documents; exact tokenization remains an open direction for the measurement service.
- **Overflow recovery beyond canonical errors, undecided** — recovery triggers on `CONTEXT_WINDOW_EXCEEDED` only; other provider-side context failures are not classified.

</details>
