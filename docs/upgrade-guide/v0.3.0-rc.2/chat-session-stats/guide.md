---
kind: upgrade-guide
description: "Chat removes ChatSnapshot.legacy and hides activity figures when sessionStats is unavailable."
---
# Chat plugins use keyed nodes and Session statistics

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-client-ui-chat/client` removes `ChatSnapshot.legacy` and the exported `LegacyConversationSlice` type. The composer no longer estimates activity from loaded messages. Shipped Web already provides `sessionStats`. Custom builds without it lose the activity reading. Token usage remains independent.

## Migration

1. Remove `LegacyConversationSlice` imports. For visible rows, follow `snapshot.order` and read `snapshot.nodes.get(key)`. Subscribe to `snapshot.nodes.source(key)` for changes. Read streaming replies from `assistant-step` data and running calls from `tool-call` data under `root`.
2. Replace `turnTimings` and `turnEnds` reads with `snapshot.timeline.turns.get(turn)`. Use `start?.time`, `end?.time` and `end?.seq` when those events are loaded.
3. For whole-Session activity, mount [Session Stats](../../../../packages/session/session-stats/README.md#use-this-package) and read `useProjection('sessionStats')`. Omit unavailable readings. Keep using `useProjection('tokenUsage')` for usage.
4. Typecheck the plugin and open a long Session. Load earlier messages and check that counts and speed stay fixed while the agent is idle.
