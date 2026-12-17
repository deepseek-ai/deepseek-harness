---
kind: upgrade-guide
description: "The Session Controller package removes the `/client/directories` entry point for Client plugins."
---

# Read working directories through the Sessions service

English | [中文](guide.zh.md)

## Change

Client plugins that import `@deepseek-ai/dsh-api-session-controller/client/directories` can no longer resolve that module. The Sessions service now exposes the current working directory and includes directories in its list snapshots.

## Migration

1. Remove the import and inject `sessions` if the plugin does not already request it.
2. Replace `sessionDirectory(sessions, sessionId)` with `sessions.workingDirectoryOf(sessionId)` in action handlers. For `effectiveSessionDirectory(sessions, sessionId)`, pass `'execution'` as the second argument. For the host ID and directory, read the open Session’s `workingDirectoryHost` projection and import the `WorkingDirectoryHost` type from `@deepseek-ai/dsh-working-directory/types`.
3. Replace `selectSessionDirectory(state, sessionId)` with `state.workingDirectoryBySession[sessionId]` in list readers, including `useSessions` selectors. Update test doubles for `ISessions` and `SessionListState` with the same method and field.
4. Build the plugin and check that relative paths follow a Session when its working directory changes.
