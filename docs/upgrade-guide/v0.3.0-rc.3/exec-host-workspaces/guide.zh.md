---
kind: upgrade-guide
description: "执行主机 bundle 用主机上文件夹对应的工作区取代选择主机的新会话选项，其插件行需要 `workspaces` 设置。"
---

# 执行主机 bundle 把主机上的文件夹添加为工作区

[English](guide.md) | 中文

## 变更

此前，[执行主机 bundle](../../../../packages/experimental/client-ui-exec-host/README.zh.md) 在新 Session 的输入框上方添加一个选项，为该 Session 选择执行主机和目录。

该选项已移除。执行主机上的文件夹作为工作区添加，该工作区的每个新 Session 都在该主机的这个文件夹中运行工具调用，Session 的工作区控件会标出这台主机。本机上的工作区不能再让它的某个 Session 在主机上运行，也不能在第一条消息之前选择或清除 Session 的主机。

对集成方：

- `client-ui-exec-host` 插件需要 `workspaces` 设置，即为每个这样的工作区存放一个空本地文件夹的目录。bundle 的 `cordis.patch.yml` 会设置它。
- Remote `execHostOption` 移除了 `state`、`setSelection`、`clearSelection`、错误码 `execHostOption/refused`，以及类型 `ExecHostOptionState`、`ExecHostOptionSelection` 和 `ExecHostOptionRefusedReason`，新增了 `watchHosts`、`connect` 和 `createWorkspace`。
- `conversation.hero.options` 中的条目 `remote-exec-host` 已移除。

受影响的是在该选项中选择过主机的人、不通过 bundle 的 patch 挂载该插件的 profile，以及调用已移除方法的 Client 插件。

## 迁移

1. 要在主机上的文件夹中工作，在侧边栏**工作区**分区的头部选择**添加其他机器上的文件夹**，即**添加工作区**之后的那个按钮，再选择主机（注册了多台时）和文件夹。然后在出现的工作区中启动 Session。
2. 在不通过 bundle 的 patch 挂载 `@deepseek-ai/dsh-client-ui-exec-host` 的 profile 中，为它的行添加该设置：

   ```yaml
   - id: client-ui-exec-host
     name: '@deepseek-ai/dsh-client-ui-exec-host'
     config:
       workspaces: !!js dshPath('data', 'client-ui-exec-host', 'workspaces')
   ```

3. 在 Client 插件中，把 `setSelection(session, handle, cwd)` 替换为 `createWorkspace(handle, cwd)`，并在它返回的 `path` 中启动 Session。`clearSelection` 没有替代。把 `state(session)` 替换为 `watchHosts()` 的流给出的列表和 Session 的 `workingDirectoryHost` 投影，该投影在 `id` 中指明主机。
4. 确认这种工作区中新 Session 的工作区控件标出了主机，并且在第一条消息之后会话面板给出主机和文件夹。
