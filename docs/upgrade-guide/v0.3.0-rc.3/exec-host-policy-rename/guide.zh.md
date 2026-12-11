---
kind: upgrade-guide
description: "`tool-exec-host` 包和插件 id 改名为 `exec-host-policy`，它的 Cordis 服务和投影随之改名，该服务的操作也有变化。"
---

# `tool-exec-host` 改名为 `exec-host-policy`

[English](guide.md) | 中文

## 变更

决定 Session 的工具调用使用哪些机器的实验包已改名：

- 包 `@deepseek-ai/dsh-tool-exec-host` → `@deepseek-ai/dsh-exec-host-policy`
- 插件 id `tool-exec-host` → `exec-host-policy`
- Cordis 服务 `ctx.toolExecHosts`（`ToolExecHostService`）→ `ctx.execHostPolicy`（`ExecHostPolicyService`）
- Session 投影 `toolExecHost` → `execHostPolicy`
- 运行时上下文条目 `tool-exec-host:current` → `exec-host-policy:current`
- `ToolExecHostSelectionError`（`TOOL_EXEC_HOST_SELECTION_INVALID`）→ `ExecHostSelectionError`（`EXEC_HOST_SELECTION_INVALID`）

该服务的操作也有变化。`hosts()`、`selectionOf(session)` 和 `set(session, selection)` 已移除，类型 `ToolExecHost` 和 `ToolExecHostSelection` 也一并移除；`AllowedHost` 描述一台机器。`setAllowedHosts(session, hosts)` 和 `allowedHosts(session)` 记录和读取 Session 可以使用的机器；`currentHost(session)` 和 `setCurrentHost(session, host)` 读取和选择其工具调用所在的机器。这四个操作都是同步的，不联系任何主机。`@deepseek-ai/dsh-exec-host` 和 `ctx.execHosts` 保持原名。

受影响的是引用该包或该插件 id 的 profile 和 patch，以及导入该包或读取该服务的插件。[执行主机 bundle](../../../../packages/experimental/client-ui-exec-host/README.zh.md) 会更新自己的行。

## 迁移

1. 在 `cordis.yml`、`cordis.patch.yml` 和 overlay 中，把 `@deepseek-ai/dsh-tool-exec-host` 替换为 `@deepseek-ai/dsh-exec-host-policy`，把插件 id `tool-exec-host` 替换为 `exec-host-policy`。在依赖该包的 profile `package.json` 中，重命名该依赖。
2. 在插件中，更新 import，把 `ctx.toolExecHosts` 替换为 `ctx.execHostPolicy`，并重命名错误类和错误码。
3. 把 `hosts()` 替换为 `ctx.execHosts.list()`，它列出已注册的主机，不含本机；把 `selectionOf(session)` 替换为 `currentHost(session)`，在旧方法返回 `undefined` 的情况下，它返回 `{ kind: 'local' }`，并且用 `id` 指明执行主机，而旧方法用的是 `host`。把 `set(session, selection)` 替换为先调用 `setAllowedHosts(session, hosts)`、再调用 `setCurrentHost(session, host)`，其中 `host` 是 `{ kind: 'local' }` 或 `{ kind: 'exec-host', id, cwd }`，`hosts` 是该 Session 可以使用的机器的完整列表，`host` 在其中。该服务不检查任何目录：来自进程外部的目录要先在该主机上检查。
4. 启动 `dsh`，确认它没有报告缺失的插件，并且工具调用在已配置的主机上运行。
