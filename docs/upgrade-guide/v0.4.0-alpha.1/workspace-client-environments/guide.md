---
kind: upgrade-guide
description: "`workspace/follow`, `IWorkspaces`, and the Workspace UI's injected faces carry each Workspace's environment: stream consumers handle new baseline and increment parts, directory-picker providers fill a fourth hole, and the rename dialog members give way to the Edit workspace dialog."
---

# The Workspace follow stream and UI faces carry environments

English | [中文](guide.zh.md)

## Change

`workspace/follow` now delivers the environment of each Workspace. `WorkspaceView` has a required `defaultEnvironmentId`, and `WorkspaceBaseline` has a required `environments` array with one `EnvironmentView` (`environmentId`, `resources`, `createdAt`, `updatedAt`) per Workspace in `items`. The stream sends two more increments, `environment` and `environmentRemoved`. The new Remote method `workspace/updateEnvironment` replaces an environment's resources; a resource is `{ kind: 'dir', path }`. The new Remote method `workspace/checkResources` reports which resources of a list are unavailable on the Host. In `@deepseek-ai/dsh-api-workspace-controller/client`, `IWorkspaces` gains `environments`, `updateEnvironment`, `unavailableDirectories`, and `checkResources`, and `WorkspaceFollowSink` gains `upsertEnvironment` and `removeEnvironment`.

`@deepseek-ai/dsh-client-ui-workspace` replaces its rename dialog with an Edit workspace dialog for a Workspace's name and folders:

- The dialog declares a fourth directory-flow hole, `workspace.dialogs.directoryFlow`, which its **Add folder** opens.
- `WorkspaceBrowserInjected.renameWorkspace` is removed, and `UiWorkspace` gains `editProject(workspaceId)`.
- The `workspace` context-menu registration `workspace.rename` is now `workspace.edit`, and its item id is `edit`. The `contextMenu.icon` key `workspace.rename` keeps its name.

`@deepseek-ai/dsh-client-ui-session-panel` registers a row with the id `environment` into `conversation.session.panel.environment.row`; the row names the Workspace and opens the Edit workspace dialog.

People who use the Web application need no action. Plugin authors are affected when they provide a directory picker, consume `workspace/follow`, implement `IWorkspaces` or `UiWorkspace`, register their own Workspace browser entry, or register a row under that id.

## Migration

1. Directory-picker provider: register your occupant into `workspace.dialogs.directoryFlow` with the same `ctx.slots.inject(hole, () => ctx.slots.register({ name: hole }, Occupant))` call that fills the other three holes. While the hole is empty, the Edit workspace dialog shows no **Add folder**.
2. `workspace/follow` consumer: read `environments` from every baseline and every `replace` value, and add the `environment` and `environmentRemoved` cases to each `switch` over `WorkspaceFollowIncrement`. Find a Workspace's environment by its `defaultEnvironmentId`. A caller receives only the environments of the Workspaces delivered to it.
3. `IWorkspaces` implementation, test doubles included: add `environments` and `unavailableDirectories`, observables with `getSnapshot()` and `subscribe()` that are not part of `WorkspaceSnapshot`, `updateEnvironment(environmentId, resources)`, and `checkResources(resources)`. Fixtures that build a `WorkspaceView` or a `WorkspaceBaseline` add `defaultEnvironmentId` and `environments`.
4. Replace a `renameWorkspace` call with `ctx.workspaces.rename(workspaceId, title)`. To open the dialog from another plugin, call `ctx.uiWorkspace.editProject(workspaceId)`.
5. Rename each `workspace.rename` action id that your code registers over, removes, or asserts to `workspace.edit`. Give another id to a row that you registered into `conversation.session.panel.environment.row` under the id `environment`.
6. Confirm with `pnpm run typecheck`. Then start the Web application, choose **Edit workspace…** in a Workspace's sidebar menu, and check that **Add folder** opens your picker.
