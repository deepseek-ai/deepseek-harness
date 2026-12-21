# Agent Note: Read Chat activity from whole-Session statistics

Status: implemented

English | [中文](2026-12-14-chat-session-stats.zh.md)

## Problem

Chat can show the last page of a Session with hundreds of steps. A count based on that page grows when the reader loads earlier history. It also misses steps that close without an assistant message. Even with whole-Session totals available, maintaining a second set of message, partial reply, tool and turn indexes adds work to every [Chat snapshot](../../../../packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts).

## Decision

The [Web bundle](../../../../packages/bundle/web-app/cordis.patch.yml) mounts [Session Stats](../../../../packages/session/session-stats/README.md). The [composer](../../../../packages/client/ui-chat/src/client/chat/StatsPills.tsx) reads counts, speed and timing only from `sessionStats`. A message can supply a speed before the first step closes. Both display modes wait for the first `step/end` so that opening the detailed view always gives a count for the activity. The usage control reads `tokenUsage` independently.

Chat keeps keyed nodes, visible order, locations, navigation and a timeline for the loaded history. It uses the first visible chunk to position a running reply and the message time for a settled reply. Trajectory owns its per-step timing. Chat has no need to track the first token of each stream.

## Alternatives considered

**Compute page totals on demand.** This saves work when the projection is available. Two readers of the same Session can still see different totals when it is absent.

**Require Session Stats to open Chat.** A custom composition that omits statistics would lose access to an otherwise usable transcript.

## Consequences

Without the projection, Chat hides activity and keeps the transcript and available token usage. Plugins that read `ChatSnapshot.legacy` or `finalNode.timing` need the [migration steps](../../../../docs/upgrade-guide/v0.3.0-rc.2/chat-session-stats/guide.md). A page-specific count would need a separate label and an explicit scope. Session records, the version 1 statistics checkpoint and the Host calculation stay unchanged.

## Verification

The [paging test](../../../../apps/web/tests/stats-paged-history.e2e.ts) keeps the only timed reply outside the initial page. Opening that page leaves the counts, speed, timing and token usage unchanged. A [recorded replay](../../../../apps/web/tests/turn-tail-actions.e2e.ts) disables Session Stats and checks usage after a tool call and a reply.

The builder measurement uses 4,000 visible Session-level `assistant-step` nodes with distinct keys, one settled text block per reply and an empty timeline. Each run starts with a new builder, calls `replace` once and then calls `apply` 500 times with new text for the last key. Each call ends with `publish`.

On macOS arm64 with Node 24.22.3 and `--expose-gc --import tsx/esm`, the median of five runs after one warm-up fell from 4.00 to 3.01 ms for replacement and from 58.05 to 1.17 ms for the update loop. Peak heap sampled after each publication fell from 29.17 to 18.98 MiB. Heap after forced collection with the builder still reachable fell from 12.22 to 11.53 MiB. Each run starts after forced collection. These measurements cover repeated edits to settled replies and exclude rendering, network traffic and Host work.
