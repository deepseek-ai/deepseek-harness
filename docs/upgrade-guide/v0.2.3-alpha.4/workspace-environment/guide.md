---
kind: upgrade-guide
description: "The `workspace` storage domain moves to version 3: a workspace owns an environment that lists its directories instead of naming one directory, so `Workspace.path` and `Workspace.status()` are gone, membership no longer depends on a Session's directory, and an earlier release refuses the rewritten file."
---

# A workspace owns an environment instead of a directory

English | [中文](guide.zh.md)

## Change

The `workspace` storage domain (`<DSH_HOME>/storages/workspace.json` with the default JSON backend) is now version 3. A workspace record holds `title`, `defaultEnvId`, and `sessionIds`; its former `path` moves into a new `env_profiles` table, where the record that `defaultEnvId` names is the workspace's environment: an ordered list of resources, each a directory on this machine, whose first entry is the main directory. At its first start the registry gives every version 2 record a new environment with one resource, keeps the workspace id, title, Sessions, and order, and stamps the file as version 3. An earlier release refuses that file with `version-mismatch`, and its Web application does not start the workspace registry.

In `@deepseek-ai/dsh-workspace`, `Workspace.path` and `Workspace.status()` no longer exist. `Workspace.defaultEnvId` names the environment the workspace owns, where its new Sessions start; the registry creates it with the workspace and deletes it with the workspace. On `ctx.workspaceRegistry.envProfiles`, `require(id)` reads it, `mainDirectory(id)` reads its main directory, and `setResources(id, paths)` replaces its resources. `registry.create(path)` and `registry.resolveByPath(path)` return the first workspace in registry order whose default environment has that directory as its main directory; several workspaces may have the same one. `attachSession` no longer compares the Session header `cwd` with a directory: it accepts any existing Session and rejects one that another workspace accounts with `WorkspaceSessionOwnedError`.

The wire value `WorkspaceView.path` and the `path` of the `list_workspace` tool keep their name and now carry the main directory of the workspace's default environment. People who run the Web application see no change. Plugins and scripts that read a `Workspace`, and anyone who returns to an earlier release, are affected.

## Migration

1. Before the first start of the new release, copy `<DSH_HOME>/storages/workspace.json` (or the storage database when the deployment routes domains to SQLite) if you may return to an earlier release. To return, stop the application and restore the copy; workspaces created afterwards are lost with it, their Sessions stay stored.
2. Replace each read of `workspace.path` with the main directory of the workspace's default environment:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Workspace } from '@deepseek-ai/dsh-workspace'

   declare const ctx: Context
   declare const workspace: Workspace

   const directory = ctx.workspaceRegistry.envProfiles.mainDirectory(workspace.defaultEnvId)
   ```

3. Replace `workspace.status()` with a check of that directory through the filesystem service your plugin already uses.
4. Where code attached a Session to learn whether it belongs to a directory, compare the directories yourself; where it relied on one workspace per directory, read `registry.resolveByPath(path)`, which returns the first match.
5. Confirm with `pnpm run typecheck`, then start the application once: the sidebar lists the same workspaces and Sessions, and `workspace.json` holds `"version": 3` with one `env_profiles` record per workspace, named by that workspace's `defaultEnvId`.
