---
kind: upgrade-guide
description: "工具执行环境相关的包、Cordis 服务、持久化 `workspace-root/change` 字段及默认远程 SSH 守护进程路径改名为执行主机（`exec-host`）与 `daemon`。"
---

# 工具执行环境改名为执行主机

[English](guide.md) | 中文

## 变更

工具执行环境相关的包与配置行改名为 `exec-host`：

- `@deepseek-ai/dsh-environment` → `@deepseek-ai/dsh-exec-host`（`ctx.execHosts`，事件 `exec-hosts/change`，错误码 `EXEC_HOST_*`）
- `@deepseek-ai/dsh-environment-local` → `@deepseek-ai/dsh-exec-host-local`（插件 `exec-host-local`）
- `@deepseek-ai/dsh-environment-ssh` → `@deepseek-ai/dsh-exec-host-ssh`（插件 `exec-host-ssh`，错误码 `EXEC_HOST_SSH_*`）
- `@deepseek-ai/dsh-environment-ssh-config` → `@deepseek-ai/dsh-exec-host-ssh-config`（插件 `exec-host-ssh-config`）
- `@deepseek-ai/dsh-tool-environment` → `@deepseek-ai/dsh-tool-exec-host`（插件 `tool-exec-host`，`ctx.toolExecHosts`）
- `@deepseek-ai/dsh-client-ui-environment` → `@deepseek-ai/dsh-client-ui-exec-host`（Remote `ctx.execHostOption`）
- `@deepseek-ai/dsh-fs-env` → `@deepseek-ai/dsh-fs-exec-host`（`ExecHostFiles`）

`workspace-root/change` 事件中可选的持久化字段 `data.environment` 改名为 `data.host`（[持久化记录](../../../persistence-changes/2026-12-07-workspace-root-change-host.zh.md)）；`data.environment` 和 `ctx.workingDirectory.environment(session)` 现在表示会话跟随的已保存环境（[指南](../workspace-root-change-writer/guide.zh.md)），选中的主机改用 `ctx.workingDirectory.host(session)` 读取；`workingDirectoryEnvironment` 与 `toolEnvironment` 投影分别改名为 `workingDirectoryHost` 与 `toolExecHost`。

[`@deepseek-ai/dsh-exec-host-ssh`](../../../../packages/experimental/exec-host-ssh/README.zh.md) 现将默认远程守护进程安装到 `~/.cache/dsh/daemon/daemon-1.js`（原为 `~/.cache/dsh/environment/daemon-1.js`），并将新信任的主机密钥写入 `$DSH_HOME/state/exec-host-ssh/known_hosts`。

受影响范围：引用上述旧包名、插件 ID、Cordis 服务或 `ToolDefinition.environment` / `exec.environment` 的 profile、patch、插件和自定义工具。

## 迁移

1. 在每个 profile 的 `package.json` 中，将 `dsh.profile.bundles` 里的 `@deepseek-ai/dsh-client-ui-environment` 替换为 `@deepseek-ai/dsh-client-ui-exec-host`。
2. 在 `cordis.yml` 和 `cordis.patch.yml` 中，将旧包名与插件 ID（`environment`、`environment-local`、`environment-ssh`、`environment-ssh-config`、`tool-environment`、`client-ui-environment`）替换为对应的 `exec-host` 名称。
3. 在自定义插件与工具中，将导入更新为 `@deepseek-ai/dsh-exec-host*` / `@deepseek-ai/dsh-fs-exec-host`，将服务访问更新为 `ctx.execHosts` / `ctx.toolExecHosts` / `ctx.execHostOption`，将 `ToolDefinition.environment` / `exec.environment` / `ctx.tools.setEnvironments` 更新为 `host` / `exec.host` / `ctx.tools.setHosts`，并将 `ENVIRONMENT_UNSUPPORTED` / `ENVIRONMENT_UNAVAILABLE`（`EnvironmentUnsupportedError` / `EnvironmentUnavailableError`）更新为 `HOST_UNSUPPORTED` / `HOST_UNAVAILABLE`（`HostUnsupportedError` / `HostUnavailableError`）。
4. 升级后，下一次 SSH 运行会自动安装 `~/.cache/dsh/daemon/daemon-1.js`；确认没有旧版 Harness 使用后，可在远程主机上检查并删除旧的 `~/.cache/dsh/environment/daemon-1.js`。此前选择过远程环境的会话，请新建会话或重新选择执行主机。
5. 确认 `dsh` 启动无缺失插件报错，且在已配置的主机上远程工具调用成功。
