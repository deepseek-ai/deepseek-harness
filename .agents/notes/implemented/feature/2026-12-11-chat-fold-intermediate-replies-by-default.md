# Agent Note: Fold Intermediate Replies by Default

Status: implemented

English | [中文](2026-12-11-chat-fold-intermediate-replies-by-default.zh.md)

## Problem

[Keep every Assistant reply](../../archived/feature/2026-10-15-chat-keep-assistant-replies.md) added Settings → General → Replies After Collapse with All replies as its default: a folded Turn hid its process and showed every Assistant reply.

Models that announce each action before a tool call write one short reply per Step. A long Turn then folded into a run of "next I will…" lines above the answer. The process that separated them was hidden, so the lines and the answer read as one passage and the reader had to find where the answer started. That note estimated that more than half of the intermediate replies are one- or two-line action previews.

A reader reported this presentation and asked for the intermediate replies to fold with the rest of the process.

## Decision

`DEFAULT_FOLDED_REPLIES` in [chat-settings.ts](../../../../packages/client/ui-chat/src/chat-settings.ts) is `final`. Without a saved `ui-chat.foldedReplies`, a folded Turn hides its intermediate replies with the process and shows only the final answer.

| Aspect | Detail |
|---|---|
| Without a saved value | `final` on Desktop and Web; the default is not written to the profile |
| Saved `all` or `final` | Used as saved |
| Source of the default | `DEFAULT_FOLDED_REPLIES`, read by the Host schema and by the client before Host settings arrive |
| All replies | Rule as [Replies after collapse](../../../../packages/client/ui-chat/src/client/conversation-nodes/README.md#folded-replies) describes |

The final answer is selected by position: the latest Step's settled Assistant reply with visible reply content and no tool-call block (`latestAnswer` in [turn-process.ts](../../../../packages/client/ui-chat/src/client/conversation-nodes/turn-process.ts)). The default therefore folds an answer that later Steps of the same Turn follow:

- a notice wakes another Step after the answer, and only the reply to the notice stays visible (#5429);
- the Assistant calls a tool after answering and ends without text, and the Turn shows no reply (#6132).

A reader opens the whole-Turn control to see the folded replies, or chooses All replies to keep them visible in every Turn.

## Alternatives considered

**Keep All replies as the default.** No Turn loses its answer, but every Turn written by a model that announces its actions shows those lines in its collapsed view. By the earlier note's estimate, action previews outnumber the intermediate replies that carry a conclusion, and the setting still serves the Turns that would lose an answer.

**Remove the setting and always fold intermediate replies.** A Turn that continues after answering could then show its earlier answer only while the whole Turn is open. The setting stays while the final answer is selected by position.

**Select the answer by message structure, such as keeping every reply without a tool call.** It keeps the answer of a Turn that a notice continued, but not an answer written in the same message as a tool call. The earlier note rejected rules of this kind because they need a maintained list of tool-name exceptions.

**Fold by a phase that the model assigns to each message.** Session logs record no phase for Assistant messages.

## Consequences

- A folded Turn shows its final answer directly below the whole-Turn control; action previews do not precede it.
- By default, a Turn that continues after answering hides the earlier answer, as #5429 and #6132 describe. All replies keeps it visible.
- A subagent task that ends with a structured-result tool call and no text-only reply shows no text when folded by default.
- A profile without a saved value changes presentation on upgrade. The [upgrade guide](../../../../docs/upgrade-guide/v0.3.0-rc.4/folded-replies-default-final/guide.md) names the setting that keeps every reply visible.

## Testing

- `packages/client/ui-chat/tests/chat-view.client.spec.tsx`: the harness reads `DEFAULT_FOLDED_REPLIES`, so the case "folds intermediate replies by default and switches to keeping every reply without remounting rows" fails when the default changes; it covers an intermediate reply, a reply before a notice reply, and a Turn without a final answer. The cases that describe All replies select it explicitly.
- `packages/client/ui-chat/tests/config.host.spec.ts`, `transcript-view-policy.client.spec.ts`, `presentation-policy.client.spec.tsx`, and `apply-inject.client.spec.tsx`: the Host schema default, the client's value before and after Host settings arrive, the policy for an omitted choice, and saving `all`.
- Web e2e: `turn-tail-actions.e2e.ts` and `chat-flow-layout.e2e.ts` assert that an answer separated from the folded control by hidden process rows keeps the 12px reply gap; the folded-Turn aria goldens of `turn-tail-actions`, `plan-review`, and `goal-multi-turn-actions` hold no intermediate replies.
