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

该服务的 `hosts()`、`selectionOf(session)` 和 `set(session, selection)` 已移除，类型 `ToolExecHost` 和 `ToolExecHostSelection` 也一并移除；`AllowedHost` 描述一台机器。`setAllowedHosts(session, hosts)` 和 `allowedHosts(session)` 记录和读取 Session 可以使用的机器；`currentHost(session)` 和 `setCurrentHost(agent, host)` 读取和选择其工具调用所在的机器。这些操作都不联系任何主机。`setCurrentHost` 返回 promise；其余三个是同步的。`@deepseek-ai/dsh-exec-host` 和 `ctx.execHosts` 保持原名。

相关变更：

- `@deepseek-ai/dsh-subagent`：`appendDelegatedPolicyOverrides` 以子级的上下文作为第一个参数，`DelegatedPolicyOverrides` 要求提供 `execHosts`。本地子级启动时沿用父级的主机。这些主机中包含执行主机而子级的上下文缺少该服务时，启动以 `EXEC_HOSTS_UNAVAILABLE` 失败；子级在父级的执行主机上启动而它的 `cwd` 指向另一个目录时，启动以 `EXEC_HOST_CWD_UNSUPPORTED` 失败。
- 此前记录的 Session 没有列表，因此 `allowedHosts` 读出的只有本机。显示过 `tool-exec-host:current` 的 Session 会以新名称再收到一次运行时上下文。
- `WorktreeSessionError`（`HOST_SWITCH_AFTER_WORKTREE`）已移除：Session 的目录位于 worktree 中期间，由 worktree 插件以 `WorktreeError`（`WORKTREE_HOST_UNSUPPORTED`）拒绝。

受影响的是引用该包或该插件 id 的 profile 和 patch，以及导入该包、读取该服务或启动子 Agent 的插件。[执行主机 bundle](../../../../packages/experimental/client-ui-exec-host/README.zh.md) 会更新自己的行。

## 迁移

1. 在 `cordis.yml`、`cordis.patch.yml` 和 overlay 中，把 `@deepseek-ai/dsh-tool-exec-host` 替换为 `@deepseek-ai/dsh-exec-host-policy`，把插件 id `tool-exec-host` 替换为 `exec-host-policy`。在依赖该包的 profile `package.json` 中，重命名该依赖。
2. 在插件中，更新 import，把 `ctx.toolExecHosts` 替换为 `ctx.execHostPolicy`，重命名错误类和错误码，把对 `HOST_SWITCH_AFTER_WORKTREE` 的处理改为处理 `WORKTREE_HOST_UNSUPPORTED`，并把子级的上下文作为第一个参数传给 `appendDelegatedPolicyOverrides`。
3. 把 `hosts()` 替换为 `ctx.execHosts.list()`，它不含本机；把 `selectionOf(session)` 替换为 `currentHost(session)`，它返回 `{ kind: 'local' }` 而不是 `undefined`，并且用 `id` 而不是 `host` 指明执行主机。把 `set(session, selection)` 替换为先调用 `setAllowedHosts(session, hosts)`、再用该 Session 的 Agent 执行 `await setCurrentHost(agent, host)`，其中 `host` 是 `{ kind: 'local' }` 或 `{ kind: 'exec-host', id, cwd }`，`hosts` 是该 Session 可以使用的机器的完整列表，`host` 在其中。`set()` 过去会拒绝相对目录、未注册的主机和本地主机别名，并记录主机报告的规范目录。新操作按原样记录这两个值，因此要先检查它们；来自进程外部的目录要在该主机上检查。
4. 启动 `dsh`，确认它没有报告缺失的插件，并且工具调用在已配置的主机上运行。
