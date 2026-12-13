---
kind: upgrade-guide
description: "新会话的工作树选项、它的 `forgePanel` Remote 方法以及 forge 面板的 `worktreePrefix` 设置移到 worktree 服务和新的 `@deepseek-ai/dsh-client-ui-worktree` 包。"
---

# 工作树选项移出 forge 面板

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-client-ui-forge` 不再负责新 Session 起始的工作树。[`@deepseek-ai/dsh-experimental-worktree`](../../../../packages/experimental/worktree/README.zh.md) 负责请求、创建与恢复，新的 [`@deepseek-ai/dsh-client-ui-worktree`](../../../../packages/experimental/client-ui-worktree/README.zh.md) 提供新会话选项、创建卡片与工作树设置。[forge 套件](../../../../packages/experimental/forge-bundle/README.zh.md)把新包挂载为 `worktree-ui` 行，因此启用该套件的 profile 无需改动。

- **Remote 方法：** `forgePanel.worktreeCleanup`、`worktreeBases`、`cancelWorktree`、`stopCreation`、`retryWorktree` 与 `continueInProject` 改为 `worktreeUi` 的同名方法，三个参数的 `forgePanel.requestWorktree(session, from, name)` 改为 `worktreeUi.requestWorktree`。`forgePanel.requestWorktree(session)` 与 `forgePanel.restoreWorktree(session)` 保留。错误码 `forgePanel/invalid-branch`、`forgePanel/invalid-name`、`forgePanel/branch-exists` 与 `forgePanel/not-waiting` 改为 `worktreeUi/*`。
- **面板状态：** `ForgePanelState.worktree` 保留 `created`、`missing` 与 `restoration`。请求、创建、失败、等待、限制原因与名称前缀位于 `worktreeUi.follow` 推送的 `WorktreeUiState.worktree` 中。
- **配置：** `forge-panel` 行的 `worktreePrefix` 键已移除，带有该键时面板拒绝加载。自动生成的分支名由 `worktree` 行的 `namePrefix` 决定。选项的 Git 查询改用 `worktree` 行的 `queryTimeoutMs`、`maxOutputBytes`、`maxBaseListBytes` 与 `maxBaseBranches`，不再使用 `forge-panel` 行的 `gitTimeoutMs`、`maxOutputBytes`、`maxDiffBytes` 与 `maxBranches`。
- **Session 日志：** 新请求是一条 `plugin:worktree/request` 记录。以 `plugin:client-ui-forge/worktree` 写入的记录仍会读取，已有 Session 保留其工作树；此前的版本不读取新记录。
- **Slot 条目：** id 为 `forge-panel.worktree` 的两个条目改为 `worktree-ui.option` 与 `worktree-ui.progress`。会话行不再显示工作树图标；悬浮卡片中的工作树信息改为 `worktree-ui.row` 条目，`forge-panel.row` 只保留变更请求。
- **LiveShare：** 逐个选择插件方法的分享仍保存 `forgePanel/*` 名称，因此移动后的方法对观看者保持关闭，直到所有者重新选择。

受影响的范围：不通过套件而自行挂载 forge 面板的组合、设置了 `worktreePrefix` 的 profile patch，以及调用上述 Remote 方法或读取请求记录的插件。

## 迁移

1. 在自行列出 forge 各行的组合中，在 worktree 服务旁加入工作树界面。不加入时，forge 面板仍显示检出并可恢复已删除的工作树，但不提供工作树选项。

   ```yaml
   - name: '@deepseek-ai/dsh-experimental-worktree'
   - name: '@deepseek-ai/dsh-client-ui-worktree'
   ```

2. 在 `cordis.patch.yml` 中，把 `forge-panel` 行的 `worktreePrefix` 改为 `worktree` 行的 `namePrefix`。

   ```yaml
   - id: worktree
     config:
       namePrefix: team-
   ```

3. 在插件代码中，改为调用 `ctx.worktreeUi` 上的这些方法；在宿主端也可直接调用 `ctx.worktrees`：`request`、`cancel`、`stopCreation`、`retry`、`restoreMissing`、`continueInProject` 与 `baseBranches`。读取请求记录时，同时读取 `plugin:worktree/request` 与此前的记录名。
4. 对使用自定义方法选择的每个 LiveShare 分享，在分享面板的“工作树选项”一行重新选择工作树方法。
5. 确认迁移结果：启用“变更请求与工作树”，在 Git 检出中为新会话勾选“新建工作树”，发送一条消息，确认 Session 在 `.agents/worktrees/<branch>` 中继续。
