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
3. `sessionFileAddress` and `fileAddressFor` accept an optional `hostId` encoded as `?host=<hostId>` on `dsh-resource://file/session/<sessionId>/<path>`. `fileMediaUrl` accepts optional `{ sessionId, hostId }` for remote `GET /api/file` reads.
4. `officeKit.render` now takes `location: WorkspaceLocation` instead of `path: string` for both Host and Client callers, and both `officeKit.render` and `officePreview.open` require absolute paths (rejecting relative paths with `gateway/bad-request`).

## Migration

1. Update every `workspaceFiles.read`, `readBytes`, `stat`, `changes`, `list`, and `search` caller to pass `(sessionId, { path, hostId? }, ...)` with an absolute path (or absolute `options.baseFile` for relative `readBytes`).
2. Update Host consumers of `WorkspaceFileScope` to inspect `scope.roots` instead of `scope.workspaceRoot`, and pass `{ path, hostId? }` when calling `ctx.workspaceFiles` methods directly.
3. For remote execution hosts, pass `hostId` when creating `FileAddress` values and `ContextMenuTargetMap['file' | 'directory' | 'image']` targets. Build media links with `fileMediaUrl(base, path, { sessionId, hostId })`. Verify that remote file previews hide local-open actions and load images from the target host.
4. Read `workingDirectoryHost` from an open Session binding. List rows omit it.
5. On the Host, call `officeKit.render(workspaceFileScope, { path, hostId? }, priority, signal)`. On the Client, call `officeKit.render(sessionId, { path, hostId? }, priority, signal)`. Pass an absolute path to both `officeKit.render` and `officePreview.open`, and include `hostId` for files on a remote execution host.
