# Agent Note: Read Chat activity from whole-Session statistics

Status: proposed

English | [中文](2026-12-14-chat-session-stats.zh.md)

## Problem

A Session can have 200 closed steps while Chat has loaded only the last page. Counting assistant messages on that page makes the total grow when the reader loads earlier history, even though the agent did no more work. A cancelled step can also close without producing a message.

The [Web bundle](../../../../packages/bundle/web-app/cordis.patch.yml) already mounts [Session Stats](../../../../packages/session/session-stats/README.md), which counts `step/end` events across the durable log. The composer prefers those totals. Yet every [Chat snapshot](../../../../packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts) also maintains four indexes to supply a fallback, including indexes for partial replies and running tools that the counter never reads.

## Proposal

Let the [activity pill](../../../../packages/client/ui-chat/src/client/chat/StatsPills.tsx) read only `sessionStats`. Wait for the first closed step in both modes. A model can report usage before the step closes, so speed can arrive before the first count. Keep the usage pill independent so a client with only `tokenUsage` can still display billing and cache figures.

Remove `ChatSnapshot.legacy`, `LegacyConversationSlice`, and the duplicate indexes and timing calculation. Stop checking each live chunk for the first token. Keep the first visible chunk as the row anchor and use the message timestamp for the settled reply. Retain the keyed nodes, visible order, timeline, locations and navigation that describe loaded history. This changes the browser API without changing Session records or the Host calculation.

## Alternatives considered

**Compute the fallback on demand.** This would spare clients with the projection some work, but two readers of the same Session could still see different totals after paging.

**Require Session Stats to show Chat.** A missing statistics plugin would then prevent an otherwise usable transcript from opening. Hiding only the unavailable reading keeps those clients useful.

## Acceptance criteria

- With `sessionStats` present, paging, live chunks and clearing the loaded window leave counts, speed and dialog times unchanged until a new projection value arrives.
- Without `sessionStats`, even a loaded reply produces no activity reading. Usage still follows `tokenUsage` in both display modes.
- Live and replayed Chat keep keyed updates, hidden assistant data, tool rows, grouping and Turn navigation.

## Measurement

To isolate index maintenance, run the same [builder](../../../../packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts) workload on both revisions using Node with `--expose-gc --import tsx/esm`. Start each run with a new builder and an empty timeline. Call `replace` with 4,000 visible, Session-scoped `assistant-step` nodes, each with a distinct key and a settled one-block text reply in `data.finalNode`. Then call `apply` 500 times, replacing only the last reply with new text under the same key. Call `publish` after each operation.

Discard one warm-up and compare the medians of five runs. Collect garbage before each run. Time the initial replacement and the update loop separately, sampling `process.memoryUsage().heapUsed` after each publication for the peak. Collect again and sample with the builder still reachable for retained heap. This stresses repeated revisions of settled content. It excludes rendering, network traffic and Host work.

## Risks

Custom builds without the projection lose partial counts and timings. External plugins that read the removed fields need the [migration steps](../../../../docs/upgrade-guide/v0.3.0-rc.2/chat-session-stats/guide.md). A future request for page-specific counts would need a distinct label and a defined scope.
