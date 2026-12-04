---
kind: upgrade-guide
description: Desktop file actions move to the desktopFiles Remote namespace under new method names, and the nativeOpen option moves to workspace-files.
---

# Migrate native desktop file actions

English | [中文](guide.zh.md)

## Change

Native file operations leave the `session` Remote namespace. Clients and access rules now call `desktopFiles/canOpen`, `desktopFiles/open`, and `desktopFiles/applications` in place of `session/canOpenWorkspacePath`, `session/openWorkspacePath`, and `session/workspacePathApplications`; arguments and results are unchanged. The `workspace-files` plugin owns the `nativeOpen` option. A `nativeOpen` value left on the `session-controller` row now fails configuration loading instead of being ignored. Custom clients, access policies, profiles, overlays, and Host plugins that use these surfaces are affected.

## Migration

1. In clients and action grants, replace `session/canOpenWorkspacePath` with `desktopFiles/canOpen`, `session/openWorkspacePath` with `desktopFiles/open`, and `session/workspacePathApplications` with `desktopFiles/applications`. Keep each grant on its existing role and resource.
2. Move `config.nativeOpen` from the `session-controller` row to the `workspace-files` row in profiles and overlays. Preserve the other config fields on both rows.
3. In TypeScript, import `DesktopFileOpenRequest`, `DesktopFileOpenValue`, and `NativeFileApplication` from `@deepseek-ai/dsh-api-workspace-files/types` in place of `SessionOpenWorkspacePathRequest`, `SessionOpenWorkspacePathValue`, and `SessionWorkspacePathApplication`. Host plugins replace `ctx.sessionController.workspaceDesktop()` with `ctx.desktopFiles.hostDesktop()`.
4. Start the profile and confirm it loads without a `session-controller` configuration error. Then check `desktopFiles/canOpen` and use an authorized desktop client to reveal a known file.
