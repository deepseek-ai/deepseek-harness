---
kind: upgrade-guide
description: "A scheduled task and a webhook Session request name their workspace by `workspaceId`: the `schedule` storage domain moves to version 3, a directory no longer places a created Session in a workspace, and `workspace.rename` accepts a title that another workspace holds."
---

# Schedules and webhook rules name a workspace by id

English | [中文](guide.zh.md)

## Change

Several workspaces may start in one directory and may hold one title, so only `workspaceId` identifies a workspace.

**Scheduled tasks.** The `schedule` storage domain (`<DSH_HOME>/storages/schedule.json` with the default JSON backend) is now version 3. The `create` values of a `new_once` or `new` target accept `workspaceId`: the created Session starts in the main directory of that workspace's environment and belongs to the workspace. `create.cwd` no longer places a Session in the workspace registered at that directory; it names the directory of a Session that belongs to no workspace, and a target holds at most one of the two. At each start the Host gives each target that an earlier release stored that workspace's id when exactly one workspace starts in its directory, and writes nothing otherwise. A directory that the new release stores is never looked up. An earlier release refuses the rewritten store with `version-mismatch`.

Creating or editing a task with a `workspaceId` that no workspace has fails with `invalid_rule`. After a workspace is deleted, each delivery of a task that names it fails with `workspace/not-found`, creates no Session, and leaves the task active and due. The `schedule_create` and `schedule_edit` tools report `target.create.workspaceId` for a caller that belongs to a workspace.

**Webhook rules.** `WebhookSessionRequest.workspacePath` is optional, and a request holds exactly one of `workspaceId` and `workspacePath`. A path whose directory several workspaces start in fails instead of choosing the first.

**Workspace titles.** `workspace.rename` accepts a title that another workspace holds, and the Remote error `workspace/name-conflict` no longer exists.

In the Web application each task shows its workspace's name, or Deleted workspace. Plugins and scripts that create scheduled tasks, return webhook Session requests, or handle the rename error are affected.

## Migration

1. If you may return to an earlier release, copy `<DSH_HOME>/storages/schedule.json` and `workspace.json` ([environment guide](../workspace-environment/guide.md)), or the storage database when domains are routed to SQLite, before the first start of the new release. To return, stop the application and restore both.
2. Where code passes `create.cwd` so that created Sessions appear in a workspace, pass the workspace's id:

   ```ts
   import type { ScheduleTargetRequest } from '@deepseek-ai/dsh-schedule'
   import type { Workspace } from '@deepseek-ai/dsh-workspace'

   declare const workspace: Workspace

   const target: ScheduleTargetRequest = { kind: 'new', create: { workspaceId: workspace.id } }
   ```

3. In a webhook rule whose directory several workspaces start in, return `workspaceId` instead of `workspacePath`.
4. Remove handling of `workspace/name-conflict`, and stop looking a workspace up by its title.
5. Start the application and open the scheduled tasks: each task shows its workspace's name. For a task that shows Deleted workspace, or Ungrouped where a workspace was expected, choose a workspace and save.
