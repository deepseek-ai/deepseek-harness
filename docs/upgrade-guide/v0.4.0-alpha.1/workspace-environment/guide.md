---
kind: upgrade-guide
description: "The `workspace` storage domain moves to version 3: a workspace owns an environment that lists its directories instead of naming one directory, so `Workspace.path` and `Workspace.status()` are gone, membership no longer depends on a Session's directory, and an earlier release refuses the rewritten file."
---

# A workspace owns an environment instead of a directory

English | [中文](guide.zh.md)

## Change

The `workspace` storage domain (`<DSH_HOME>/storages/workspace.json` by default) is now version 3. A workspace record holds `title`, `defaultEnvironmentId`, and `sessionIds`; its former `path` moves into a new `environments` table, where the record that `defaultEnvironmentId` names is the workspace's environment: an ordered list of `{ kind: 'dir', path }` resources, directories on this machine, the first being the main directory. At its first start the registry gives every version 2 record a new environment with one resource, keeps id, title, Sessions, and order, and stamps the file as version 3. An earlier release refuses that file with `version-mismatch`, so its Web application does not start the workspace registry. It also refuses a Session log that holds the new `environment/change` event, written at a workspace Session's first turn ([type acknowledgement](../../../persistence-changes/2026-12-10-environment-change-event.md)).

In `@deepseek-ai/dsh-workspace`, `Workspace.path` and `Workspace.status()` no longer exist. `Workspace.defaultEnvironmentId` names the environment the workspace owns, where its new Sessions start. On `ctx.workspaceRegistry.environments`, `mainDirectory(id)` reads its main directory and `setResources(id, resources)` replaces its resources. `registry.create(path)` and `registry.resolveByPath(path)` return the first workspace in registry order whose main directory it is; several workspaces may share one. `attachSession` no longer compares the Session header `cwd` with a directory: it accepts any existing Session and rejects one that another workspace accounts with `WorkspaceSessionOwnedError`.

The wire value `WorkspaceView.path` and the `path` of the `list_workspace` tool keep their name and now carry the main directory of the workspace's default environment. Web application users need no action. Plugins and scripts that read a `Workspace`, and anyone who returns to an earlier release, are affected.

## Migration

1. If you may return to an earlier release, copy `<DSH_HOME>/storages/workspace.json` and `schedule.json` ([identity guide](../workspace-identity-by-id/guide.md)), or the storage database when domains are routed to SQLite, before the first start of the new release. To return, stop the application and restore both. Workspaces created afterwards are lost, and the earlier release cannot open a workspace Session that ran a turn in the new one.
2. Replace each read of `workspace.path` with the main directory of its default environment:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Workspace } from '@deepseek-ai/dsh-workspace'

   declare const ctx: Context
   declare const workspace: Workspace

   const directory = ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
   ```

3. Replace `workspace.status()` with a check of that directory through the filesystem service your plugin already uses.
4. Where code attached a Session to learn whether it belongs to a directory, compare the directories yourself; where it relied on one workspace per directory, read `registry.resolveByPath(path)`.
5. Run `pnpm run typecheck`, then start the application once: the sidebar lists the same workspaces and Sessions, and `workspace.json` holds `"version": 3` with one `environments` record per workspace.
