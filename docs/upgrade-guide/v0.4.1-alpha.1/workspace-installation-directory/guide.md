---
kind: upgrade-guide
description: "`IWorkspaces` gains `insideInstallationDirectory`, and `workspace/create` and `workspace/updateEnvironment` refuse a folder inside a configured installation directory until the request accepts it."
---

# `IWorkspaces` answers whether a folder is inside the installation directory

English | [中文](guide.zh.md)

## Change

The Workspace controller takes an optional `installationDirectory`: the directory that an application update replaces as a whole. Only the `desktop` profile of the installed Windows application sets it. With it set, `workspace/create` refuses a folder in that directory or below it that is not yet a Workspace, and `workspace/updateEnvironment` refuses a list that adds such a folder. Both fail with the new code `workspace/installation-directory`, whose details name the `path`, and both succeed when the request sets `acceptInstallationDirectory: true`. `workspace/checkResources` returns an optional `insideInstallationDirectory` list beside `unavailable`.

In `@deepseek-ai/dsh-api-workspace-controller/client`, `IWorkspaces` gains the required method `insideInstallationDirectory(path)`, `IWorkspaces.create` takes a `WorkspaceCreateRequest`, and `IWorkspaces.updateEnvironment` takes an optional third argument `{ acceptInstallationDirectory }`. In `@deepseek-ai/dsh-client-ui-workspace`, `EditProjectDialogInjected` gains the required `insideInstallationDirectory`.

People who use the applications need no action. Plugin authors are affected when they implement `IWorkspaces`, including test doubles, when they register their own Edit workspace dialog entry, or when their code creates Workspaces or writes environment resources on a Host that sets `installationDirectory`.

## Migration

1. `IWorkspaces` implementation: add `insideInstallationDirectory(path: string): Promise<boolean>`. A test double returns `false`.
2. Own Edit workspace dialog entry: add `insideInstallationDirectory` to the injected share, for example `path => ctx.workspaces.insideInstallationDirectory(path)`.
3. Code that calls `ctx.workspaces.create` or `ctx.workspaces.updateEnvironment` for a folder a person picked: when the call rejects with `rpcError.code === 'workspace/installation-directory'`, ask the person, then repeat the call with `acceptInstallationDirectory: true`.
4. Confirm with `pnpm run typecheck`.
