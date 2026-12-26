---
kind: upgrade-guide
description: "Workspace Files takes a WorkspaceLocation ({ path, hostId? }) across all six RPCs, replaces WorkspaceFileScope.workspaceRoot with roots bindings, and requires absolute paths."
---

# Pass explicit WorkspaceLocation coordinates to Workspace Files

English | [中文](guide.zh.md)

## Change

The `workspaceFiles` Remote namespace, `WorkspaceFileScope`, and `FileAddress` change their wire and host signatures to make execution-host selection explicit.

1. All six `workspaceFiles` RPCs (`read`, `readBytes`, `stat`, `changes`, `list`, `search`) now accept `(sessionId, location: WorkspaceLocation, ...)` where `location` is `{ path, hostId? }`, and require an absolute `location.path` (except `readBytes` with an absolute `options.baseFile`).
2. `WorkspaceFileScope` drops `workspaceRoot` and exposes `roots`, a list of `{ host, rootDir }` bindings, authorizing both host selection and directory confinement through the single `workspaceFileScope` lookup.
3. `sessionFileAddress` and `fileAddressFor` accept an optional `hostId` encoded as `?host=<hostId>` on `dsh-resource://file/session/<sessionId>/<path>`.
4. `officeKit.render` and `officePreview.open` now require absolute paths (rejecting relative paths with `gateway/bad-request`) and a `WorkspaceFileScope` containing a local root (rejecting remote-only Sessions with `document-render/failed` (`reason: 'unavailable'`) or `workspace-file/host-not-authorized`).

## Migration

1. Update every `workspaceFiles.read`, `readBytes`, `stat`, `changes`, `list`, and `search` caller to pass `(sessionId, { path, hostId? }, ...)` with an absolute path (or absolute `options.baseFile` for relative `readBytes`).
2. Update Host consumers of `WorkspaceFileScope` to inspect `scope.roots` instead of `scope.workspaceRoot`, and pass `{ path, hostId? }` when calling `ctx.workspaceFiles` methods directly.
3. Pass `hostId` when creating `FileAddress` values and `ContextMenuTargetMap['file' | 'directory' | 'image']` targets for remote execution hosts, and verify that remote file previews hide local-open actions while reading from the targeted host.
4. Read `workingDirectoryHost` from an open Session binding. List rows omit it.
5. Update `officeKit.render` and `officePreview.open` callers to pass absolute paths and handle local-root rejections (`document-render/failed` with `reason: 'unavailable'` from `officeKit.render`; `workspace-file/host-not-authorized` from `officePreview.open`) on remote-only Sessions.
