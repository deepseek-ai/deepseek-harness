---
kind: upgrade-guide
description: Desktop file actions move to the desktopFiles Remote namespace and the nativeOpen option moves to workspace-files.
---

# Migrate native desktop file actions

English | [中文](guide.zh.md)

## Change

Clients and access rules now address native file operations through `desktopFiles`. The `workspace-files` plugin owns desktop availability configuration.

## Migration

1. Replace the `session/` prefix with `desktopFiles/` for `canOpenWorkspacePath`, `openWorkspacePath`, and `workspacePathApplications` in clients and action grants. Keep each grant on its existing role and resource.
2. Move `config.nativeOpen` from the `session-controller` row to the `workspace-files` row in profiles and overlays. Preserve the other config fields on both rows.
3. In TypeScript, import `OpenWorkspacePathRequest`, `OpenWorkspacePathValue`, and `NativeFileApplication` from `@deepseek-ai/dsh-api-workspace-files/types` in place of `SessionOpenWorkspacePathRequest`, `SessionOpenWorkspacePathValue`, and `SessionWorkspacePathApplication`. Host plugins call `ctx.desktopFiles.workspaceDesktop()` for desktop metadata.
4. Verify desktop availability with `desktopFiles/canOpenWorkspacePath` and use an authorized desktop client to reveal a known file.
