---
kind: upgrade-guide
description: "SessionSnapshot replaces pendingSubmissions with reconciled inbox (InboxDisplay), PendingSubmissionPlacement removes 'transcript', ChatFlowOwnerProps adds required admittingInputs, and SessionProjectionMap adds admitting alongside inbox."
---

# Split step admission from inbox queue and unify client SessionSnapshot.inbox

English | [中文](guide.zh.md)

## Change

Step admission is now separated from the pending queue projection and reconciled into one client `SessionSnapshot.inbox` display state:

- `@deepseek-ai/dsh-agent/types`: adds `AdmittingState`, `AdmittingWireState`, `InboxSettlement`, and the `admitting` entry on `SessionProjectionMap`. `InboxState` and `InboxWireState` remain pure `{ 'next-turn', 'next-step' }` queues.
- `@deepseek-ai/dsh-api-session-controller/client`: `PendingSubmissionPlacement` changes from `'transcript' | 'queued' | 'steering'` to `'queued' | 'steering'`, and `SessionSnapshot` replaces `pendingSubmissions` with `readonly inbox: InboxDisplay` (`queue`, `admitting`, `steering`, `latestLocalChat`, `steeringId`, `hasUnsettled`, with empty constant `EMPTY_INBOX_DISPLAY`), reconciled by `Session` from local submissions, Host `inbox` and `admitting` projections, and durable `user/message` history.
- `@deepseek-ai/dsh-client-ui-chat/client`: `ChatFlowOwnerProps` adds a required `readonly admittingInputs` array rendered before `RunningStatus` and empty opening Turn controls.

Affected: consumers constructing `SessionSnapshot` fixtures, reading `SessionSnapshot.pendingSubmissions`, branching on `PendingSubmission.placement === 'transcript'`, or implementing custom `conversation.chat.flow` slot renderers.

## Migration

1. Replace `SessionSnapshot.pendingSubmissions` with `inbox: EMPTY_INBOX_DISPLAY` in snapshot fixtures, remove branches checking `submission.placement === 'transcript'`, and read `session.inbox` (`queue`, `admitting`, `steering`, `hasUnsettled`) directly instead of hand-reconciling `pendingSubmissions` with `useProjection('inbox')`.
2. Update custom `conversation.chat.flow` slot renderers to render `props.admittingInputs` before the running status and empty opening Turn control, keeping `props.pendingInputs` after the running status (omitting `props.admittingInputs` still passes `pnpm run typecheck`, so verify it manually in step 3).
3. Run `pnpm run typecheck`. Send a `queue` prompt while idle with an empty queue and verify that one Chat bubble remains through admission and the durable `user/message` handoff without flashing QueueDock. Repeat with a preserved queue after Stop: the new prompt stays editable in QueueDock while the earlier prompt runs.
