---
kind: upgrade-guide
description: "Chat removes ChatSnapshot.legacy and hides activity figures when sessionStats is unavailable."
---
# Chat plugins use keyed nodes and Session statistics

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-client-ui-chat/client` removes `ChatSnapshot.legacy` and the exported `LegacyConversationSlice` type. Chat also omits `assistant-step` data’s optional `finalNode.timing` record. The composer no longer estimates activity from loaded messages. Shipped Web already provides `sessionStats`. Custom builds without it lose the activity reading. Token usage remains independent.

## Migration

1. Remove `LegacyConversationSlice` imports. For visible rows, follow `snapshot.order` and read `snapshot.nodes.get(key)`. Subscribe to `snapshot.nodes.source(key)` for changes. Read streaming replies from `assistant-step` data and running calls from `tool-call` data under `root`.
2. Replace `turnTimings` and `turnEnds` reads with `snapshot.timeline.turns.get(turn)`. Use `start?.time`, `end?.time` and `end?.seq` when those events are loaded.
3. For a settled reply, replace `finalNode.timing.completedTime` with `finalNode.time`. The loaded Step provides `start?.time`. Trajectory still supplies per-step first-token timing.
4. For whole-Session activity, mount [Session Stats](../../../../packages/session/session-stats/README.md#use-this-package) and read `useProjection('sessionStats')`. Omit unavailable readings. Keep using `useProjection('tokenUsage')` for usage.
5. Typecheck the plugin and open a long Session. Load earlier messages and check that counts and speed stay fixed while the agent is idle.
