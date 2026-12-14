---
kind: upgrade-guide
description: "Chat removes ChatSnapshot.legacy and hides activity figures when sessionStats is unavailable."
---
# Chat plugins use keyed nodes and Session statistics

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-client-ui-chat/client` removes `ChatSnapshot.legacy` and the exported `LegacyConversationSlice` type. Chat also removes `timing` from `AssistantChatData.finalNode` and `FinalAssistantChatData.finalNode`. The shared `AssistantMessageNode` type still supports timing for Trajectory.

The composer stops estimating activity from loaded messages. Both modes wait for the first closed step. Shipped Web provides `sessionStats`. Custom builds without it still show available token usage. Existing Sessions and checkpoints need no conversion.

## Migration

1. Remove `LegacyConversationSlice` imports. For visible rows, follow `snapshot.order` and read `snapshot.nodes.get(key)`. Use `snapshot.nodes.source(key)` for per-key updates. Read streaming replies from `assistant-step` data with `status === 'running'`. For a `tool-call` row, `!('kind' in data.root)` identifies a call that is preparing or waiting for a result. This check needs no runtime import from Chat.
2. Replace `turnTimings` and `turnEnds` with `snapshot.timeline.turns.get(turn)`. Read `start?.time`, `end?.time` and `end?.seq` when available. For hidden replies, read `step.data.get('assistant-step')` on the matching entry in `turn.steps`.
3. Replace `finalNode.timing.completedTime` with `finalNode.time`. The loaded step provides `start?.time`. If you need a per-step first-token time, use the matching assistant in `useTrajectory(snapshot => snapshot.eventNodes)` when Trajectory is mounted. Its `timing?.firstTokenTime` can be absent or null.
4. For whole-Session activity, mount [Session Stats](../../../../packages/session/session-stats/README.md#use-this-package) and read `useProjection('sessionStats')`. Hide activity when the value is absent or `steps` is zero. Keep using `useProjection('tokenUsage')` for usage.
5. Typecheck the plugin and open a long Session. Load earlier messages and check that counts and speed stay fixed while the Session is idle.
