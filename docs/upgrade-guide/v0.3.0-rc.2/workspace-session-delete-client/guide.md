---
kind: upgrade-guide
description: "The Workspace Client service gains deleteSession, and Workspace snapshots and baselines gain deletingSessionIds and capabilities, so third-party implementations and fixtures no longer compile until they add them."
---

# Workspace Client implementations add Session deletion

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-api-workspace-controller` adds permanent Session deletion to its Client face and its Workspace state:

- `IWorkspaces` declares `deleteSession(sessionId)`, which resolves every Session the deletion removed and rejects with `WorkspaceSessionDeleteError` when the Host refuses or the deletion fails.
- `WorkspaceSnapshot` and `WorkspaceBaseline` declare two required fields: `deletingSessionIds`, the members of the deletion in progress, and `capabilities`, a `WorkspaceCapabilities` object whose `sessionDelete` says whether the Host can delete Sessions.
- The feed adds a `deleting` increment that carries the complete `deletingSessionIds` set.

Affected are third-party packages that implement `IWorkspaces`, construct `WorkspaceSnapshot` or `WorkspaceBaseline` values, including test doubles and fixtures, or switch exhaustively over Workspace feed increments: TypeScript rejects them until they add the members. Clients that only read `list` and call the existing operations are unaffected.

## Migration

1. In each class or object that implements `IWorkspaces`, add `deleteSession(sessionId)`. A double that does not exercise deletion can resolve `[sessionId]` or reject.
2. In each `WorkspaceSnapshot` or `WorkspaceBaseline` value, add `deletingSessionIds: []` and `capabilities: { sessionDelete: false }`, or `true` where the fixture represents a Host that deletes Sessions.
3. In an exhaustive switch over Workspace increments, handle `case 'deleting'` by replacing the stored deletion set with `frame.deletingSessionIds`, and hide those Sessions wherever archived Sessions are hidden.
4. Run your TypeScript build. It compiles once every implementation and value declares the new members.
