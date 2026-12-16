---
kind: upgrade-guide
description: "The `tool-exec-host` package and plugin id are renamed to `exec-host-policy`, its Cordis service and projection are renamed with them, and the service's operations change."
---

# `tool-exec-host` is renamed to `exec-host-policy`

English | [中文](guide.zh.md)

## Change

The experimental package that decides which machines a Session's tool calls use is renamed:

- package `@deepseek-ai/dsh-tool-exec-host` → `@deepseek-ai/dsh-exec-host-policy`
- plugin id `tool-exec-host` → `exec-host-policy`
- Cordis service `ctx.toolExecHosts` (`ToolExecHostService`) → `ctx.execHostPolicy` (`ExecHostPolicyService`)
- Session projection `toolExecHost` → `execHostPolicy`
- runtime-context entry `tool-exec-host:current` → `exec-host-policy:current`
- `ToolExecHostSelectionError` (`TOOL_EXEC_HOST_SELECTION_INVALID`) → `ExecHostSelectionError` (`EXEC_HOST_SELECTION_INVALID`)

The service's `hosts()`, `selectionOf(session)`, and `set(session, selection)` are removed, with the types `ToolExecHost` and `ToolExecHostSelection`; `AllowedHost` describes a machine. `setAllowedHosts(session, hosts)` and `allowedHosts(session)` record and read the machines a Session may use; `currentHost(session)` and `setCurrentHost(agent, host)` read and select the machine its tool calls run on. None contacts a host. `setCurrentHost` returns a promise; the other three are synchronous. `@deepseek-ai/dsh-exec-host` and `ctx.execHosts` keep their names.

Related changes:

- `@deepseek-ai/dsh-subagent`: `appendDelegatedPolicyOverrides` takes the child's context as its first argument, and `DelegatedPolicyOverrides` requires `execHosts`. A local child starts on its parent's hosts. Its start fails with `EXEC_HOSTS_UNAVAILABLE` when those hosts name an execution host and its context lacks the service, and with `EXEC_HOST_CWD_UNSUPPORTED` when it starts on its parent's execution host and its `cwd` names another directory.
- A Session recorded earlier holds no list, so `allowedHosts` reads the local machine alone. One that showed `tool-exec-host:current` receives its runtime context once more, under the new name.
- `WorktreeSessionError` (`HOST_SWITCH_AFTER_WORKTREE`) is removed: the worktree plugin refuses with `WorktreeError` (`WORKTREE_HOST_UNSUPPORTED`) while the Session's directory is in a worktree.

Affected: profiles and patches that name the package or the plugin id, and plugins that import the package, read the service, or start child Agents. The [Execution Host bundle](../../../../packages/experimental/client-ui-exec-host/README.md) updates its own rows.

## Migration

1. In `cordis.yml`, `cordis.patch.yml`, and overlays, replace `@deepseek-ai/dsh-tool-exec-host` with `@deepseek-ai/dsh-exec-host-policy` and the plugin id `tool-exec-host` with `exec-host-policy`. In a profile `package.json` that depends on the package, rename the dependency.
2. In plugins, update the import, replace `ctx.toolExecHosts` with `ctx.execHostPolicy`, rename the error class and code, handle `WORKTREE_HOST_UNSUPPORTED` instead of `HOST_SWITCH_AFTER_WORKTREE`, and pass the child's context first to `appendDelegatedPolicyOverrides`.
3. Replace `hosts()` with `ctx.execHosts.list()`, which omits the local machine, and `selectionOf(session)` with `currentHost(session)`, which returns `{ kind: 'local' }` instead of `undefined` and names an execution host by `id` instead of `host`. Replace `set(session, selection)` with `setAllowedHosts(session, hosts)` followed by `await setCurrentHost(agent, host)` with the Session's Agent, where `host` is `{ kind: 'local' }` or `{ kind: 'exec-host', id, cwd }` and `hosts` is the complete list of machines the Session may use, `host` among them. `set()` refused a relative directory, an unregistered host, and the local alias, and recorded the canonical directory the host reported. The new operations record both values as given, so check them first; check a directory that comes from outside the process on the host.
4. Start `dsh` and confirm that it reports no missing plugin and that a tool call runs on a configured host.
