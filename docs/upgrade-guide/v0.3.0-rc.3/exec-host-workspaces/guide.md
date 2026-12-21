---
kind: upgrade-guide
description: "The Execution Host bundle replaces the New Session option that selected a host with workspaces of folders on hosts, and its plugin row requires the `workspaces` setting."
---

# The Execution Host bundle adds host folders as workspaces

English | [中文](guide.zh.md)

## Change

Before, the [Execution Host bundle](../../../../packages/experimental/client-ui-exec-host/README.md) added an option above the composer of a new Session that selected an execution host and a directory for that Session.

The option is removed. A folder on an execution host is added as a workspace, and every new Session of that workspace runs its tool calls in that folder on that host, which the Session's workspace control names. A workspace on this machine can no longer run one of its Sessions on a host, and a Session's host cannot be chosen or cleared before the first message.

For integrators:

- The `client-ui-exec-host` plugin requires the `workspaces` setting, the directory that holds one empty local folder for each such workspace. The bundle's `cordis.patch.yml` sets it.
- The Remote `execHostOption` loses `state`, `setSelection`, `clearSelection`, the error code `execHostOption/refused`, and the types `ExecHostOptionState`, `ExecHostOptionSelection`, and `ExecHostOptionRefusedReason`. It gains `watchHosts`, `connect`, and `createWorkspace`.
- The `conversation.hero.options` entry `remote-exec-host` is removed.

Affected: people who selected a host in the option, profiles that mount the plugin without the bundle's patch, and Client plugins that call the removed methods.

## Migration

1. To work in a folder on a host, choose **Add a folder on another machine** in the header of the sidebar's **Workspaces** section, the button after **Add workspace**, then the host, when several are registered, and the folder. Start Sessions in the workspace that appears.
2. In a profile that mounts `@deepseek-ai/dsh-client-ui-exec-host` without the bundle's patch, add the setting to its row:

   ```yaml
   - id: client-ui-exec-host
     name: '@deepseek-ai/dsh-client-ui-exec-host'
     config:
       workspaces: !!js dshPath('data', 'client-ui-exec-host', 'workspaces')
   ```

3. In Client plugins, replace `setSelection(session, handle, cwd)` with `createWorkspace(handle, cwd)`, and start a Session in the `path` it returns. Nothing replaces `clearSelection`. Replace `state(session)` with the list `watchHosts()` streams and the Session's `workingDirectoryHost` projection, which names the host in `id`.
4. Confirm that the workspace control of a new Session in such a workspace names the host, and that the Session panel names the host and the folder after the first message.
