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

The service's operations change too. `hosts()`, `selectionOf(session)`, and `set(session, selection)` are removed, with the types `ToolExecHost` and `ToolExecHostSelection`; `AllowedHost` describes a machine. `setAllowedHosts(session, hosts)` and `allowedHosts(session)` record and read the machines a Session may use; `currentHost(session)` and `setCurrentHost(session, host)` read and select the machine its tool calls run on. All four are synchronous and contact no host. `@deepseek-ai/dsh-exec-host` and `ctx.execHosts` keep their names.

Affected: profiles and patches that name the package or the plugin id, and plugins that import the package or read the service. The [Execution Host bundle](../../../../packages/experimental/client-ui-exec-host/README.md) updates its own rows.

## Migration

1. In `cordis.yml`, `cordis.patch.yml`, and overlays, replace `@deepseek-ai/dsh-tool-exec-host` with `@deepseek-ai/dsh-exec-host-policy` and the plugin id `tool-exec-host` with `exec-host-policy`. In a profile `package.json` that depends on the package, rename the dependency.
2. In plugins, update the import, replace `ctx.toolExecHosts` with `ctx.execHostPolicy`, and rename the error class and code.
3. Replace `hosts()` with `ctx.execHosts.list()`, which lists the registered hosts without the local machine, and `selectionOf(session)` with `currentHost(session)`, which returns `{ kind: 'local' }` where the old method returned `undefined` and names an execution host by `id` where the old one used `host`. Replace `set(session, selection)` with `setAllowedHosts(session, hosts)` followed by `setCurrentHost(session, host)`, where `host` is `{ kind: 'local' }` or `{ kind: 'exec-host', id, cwd }` and `hosts` is the complete list of machines the Session may use, `host` among them. The service checks no directory: check a directory that comes from outside the process on the host first.
4. Start `dsh` and confirm that it reports no missing plugin and that a tool call runs on a configured host.
