---
kind: upgrade-guide
description: "The tool execution environment packages, Cordis services, persisted `workspace-root/change` field, and default remote SSH daemon path are renamed to execution host (`exec-host`) and `daemon`."
---

# Tool execution environment renamed to execution host

English | [中文](guide.zh.md)

## Change

The tool execution environment packages and configuration rows are renamed to `exec-host`:

- `@deepseek-ai/dsh-environment` → `@deepseek-ai/dsh-exec-host` (`ctx.execHosts`, event `exec-hosts/change`, error codes `EXEC_HOST_*`)
- `@deepseek-ai/dsh-environment-local` → `@deepseek-ai/dsh-exec-host-local` (plugin `exec-host-local`)
- `@deepseek-ai/dsh-environment-ssh` → `@deepseek-ai/dsh-exec-host-ssh` (plugin `exec-host-ssh`, error codes `EXEC_HOST_SSH_*`)
- `@deepseek-ai/dsh-environment-ssh-config` → `@deepseek-ai/dsh-exec-host-ssh-config` (plugin `exec-host-ssh-config`)
- `@deepseek-ai/dsh-tool-environment` → `@deepseek-ai/dsh-tool-exec-host` (plugin `tool-exec-host`, `ctx.toolExecHosts`)
- `@deepseek-ai/dsh-client-ui-environment` → `@deepseek-ai/dsh-client-ui-exec-host` (Remote `ctx.execHostOption`)
- `@deepseek-ai/dsh-fs-env` → `@deepseek-ai/dsh-fs-exec-host` (`ExecHostFiles`)

On `workspace-root/change`, the optional persisted field `data.environment` is renamed to `data.host` ([persistence record](../../../persistence-changes/2026-12-07-workspace-root-change-host.md)); `data.environment` and `ctx.workingDirectory.environment(session)` now name the saved environment a Session follows ([guide](../workspace-root-change-writer/guide.md)), and `ctx.workingDirectory.host(session)` reads the selected host. The `workingDirectoryEnvironment` and `toolEnvironment` projections become `workingDirectoryHost` and `toolExecHost`.

[`@deepseek-ai/dsh-exec-host-ssh`](../../../../packages/experimental/exec-host-ssh/README.md) now installs its default remote daemon at `~/.cache/dsh/daemon/daemon-1.js` instead of `~/.cache/dsh/environment/daemon-1.js`, and uses `$DSH_HOME/state/exec-host-ssh/known_hosts` for newly trusted host keys.

Affected: profiles, patches, plugins, and custom tools that reference the former package names, plugin IDs, Cordis services, or `ToolDefinition.environment` / `exec.environment`.

## Migration

1. In each profile `package.json`, replace `@deepseek-ai/dsh-client-ui-environment` in `dsh.profile.bundles` with `@deepseek-ai/dsh-client-ui-exec-host`.
2. In `cordis.yml` and `cordis.patch.yml`, replace the former package names and plugin IDs (`environment`, `environment-local`, `environment-ssh`, `environment-ssh-config`, `tool-environment`, `client-ui-environment`) with their `exec-host` counterparts.
3. In custom plugins and tools, update imports to `@deepseek-ai/dsh-exec-host*` / `@deepseek-ai/dsh-fs-exec-host`, service lookups to `ctx.execHosts` / `ctx.toolExecHosts` / `ctx.execHostOption`, `ToolDefinition.environment` / `exec.environment` / `ctx.tools.setEnvironments` to `host` / `exec.host` / `ctx.tools.setHosts`, and `ENVIRONMENT_UNSUPPORTED` / `ENVIRONMENT_UNAVAILABLE` (`EnvironmentUnsupportedError` / `EnvironmentUnavailableError`) to `HOST_UNSUPPORTED` / `HOST_UNAVAILABLE` (`HostUnsupportedError` / `HostUnavailableError`).
4. After upgrading, the next SSH run installs `~/.cache/dsh/daemon/daemon-1.js` automatically; inspect and remove the former `~/.cache/dsh/environment/daemon-1.js` on remote machines when no older Harness uses it. For Sessions that previously selected a remote environment, start a new Session or reselect the execution host.
5. Confirm `dsh` starts without missing-plugin errors and a remote tool call succeeds on a configured host.
