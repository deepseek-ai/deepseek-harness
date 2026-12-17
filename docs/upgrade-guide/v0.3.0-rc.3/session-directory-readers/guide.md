---
kind: upgrade-guide
description: "The Session Controller package removes the `/client/directories` entry point for Client plugins."
---

# Read working directories from a Session

English | [中文](guide.zh.md)

## Change

Client plugins that import `@deepseek-ai/dsh-api-session-controller/client/directories` can no longer resolve that module. Directory reads now belong to `ISession`.

## Migration

1. Remove the old import. Use `ctx.sessions.binding(sessionId)?.session` to borrow a retained Session. For a list row without a binding, use step 3 without opening a Session.
2. Replace `sessionDirectory(sessions, sessionId)`, `effectiveSessionDirectory(sessions, sessionId)` and `sessionWorkingDirectoryHost(sessions, sessionId)` with `session.workingDirectory()`, `session.executionWorkingDirectory()` and `session.workingDirectoryHost()`, respectively. The last method returns the remote host’s `{ id, cwd }` or `null`. Import the `WorkingDirectoryHost` type from `@deepseek-ai/dsh-api-session-controller/client`. Update `ISession` test doubles accordingly.
3. Import the path helpers from `@deepseek-ai/dsh-util-workspace-path`. Replace `selectSessionDirectory(state, sessionId)` with `listedWorkingDirectory(state, sessionId)`. In Session components, subscribe with `resolveWorkingDirectory(useProjection('workingDirectory'), useSession(s => s.cwd))`.
4. Build the plugin and check file previews after changing the working directory. With a remote execution host selected, check that `@` picks resolve to absolute paths on that host.
