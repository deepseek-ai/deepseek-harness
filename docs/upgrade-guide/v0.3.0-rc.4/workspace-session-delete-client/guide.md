---
kind: upgrade-guide
description: "The Workspace Client service gains deleteSession, Workspace snapshots gain deletingSessionIds and capabilities, and Workspace baselines gain capabilities, so third-party implementations and fixtures no longer compile until they add them."
---

# Workspace Client implementations add Session deletion

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-api-workspace-controller` adds permanent Session deletion to its Client face and its Workspace state:

- `IWorkspaces` declares `deleteSession(sessionId)`, which resolves every Session the deletion removed and rejects with `WorkspaceSessionDeleteError` when the Host refuses or the deletion fails.
- `WorkspaceSnapshot` and `WorkspaceBaseline` declare the required field `capabilities`, a `WorkspaceCapabilities` object whose `sessionDelete` says whether the Host can delete Sessions.
- `WorkspaceSnapshot` also declares the required field `deletingSessionIds`, the Sessions this Client deleted or is deleting, which grouping surfaces hide.

Affected are third-party packages that implement `IWorkspaces` or construct `WorkspaceSnapshot` or `WorkspaceBaseline` values, including test doubles and fixtures: TypeScript rejects them until they add the members. Clients that only read `list` and call the existing operations are unaffected.

## Migration

1. In each class or object that implements `IWorkspaces`, add `deleteSession(sessionId)`. A double that does not exercise deletion can resolve `[sessionId]` or reject.
2. In each `WorkspaceSnapshot` value, add `deletingSessionIds: []` and `capabilities: { sessionDelete: false }`; in each `WorkspaceBaseline` value, add `capabilities: { sessionDelete: false }`. Use `true` where the fixture represents a Host that deletes Sessions.
3. Run your TypeScript build. It compiles once every implementation and value declares the new members.
