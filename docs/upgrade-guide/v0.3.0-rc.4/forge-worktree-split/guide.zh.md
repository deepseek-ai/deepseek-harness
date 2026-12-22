---
kind: upgrade-guide
description: "新会话的工作树选项、它的 `forgePanel` Remote 方法以及 forge 面板的 `worktreePrefix` 设置移到 worktree 服务和新的 `@deepseek-ai/dsh-client-ui-worktree` 包。"
---

# 工作树选项移出 forge 面板

[English](guide.md) | 中文

## 变更

forge 面板不再负责新 Session 起始的工作树。[`@deepseek-ai/dsh-experimental-worktree`](../../../../packages/experimental/worktree/README.zh.md) 负责请求、创建与恢复，新的 [`@deepseek-ai/dsh-client-ui-worktree`](../../../../packages/experimental/client-ui-worktree/README.zh.md) 提供新会话选项、创建卡片与工作树设置。[forge 套件](../../../../packages/experimental/forge-bundle/README.zh.md)把它挂载为 `worktree-ui` 行，因此启用该套件的 profile 无需改动。

- **Remote 方法：** `forgePanel.worktreeCleanup`、`worktreeBases`、`cancelWorktree`、`stopCreation`、`retryWorktree`、`continueInProject` 以及三个参数的 `requestWorktree(session, from, name)` 改为 `worktreeUi` 的同名方法。`forgePanel.requestWorktree(session)` 与 `forgePanel.restoreWorktree(session)` 保留。移动后的方法以 `worktreeUi/` 为前缀抛出原有错误码：`invalid-branch`、`invalid-name`、`branch-exists`、`not-waiting`、`not-a-checkout`、`session-started`、`session-busy` 与 `no-worktree`。
- **类型：** forge 包的 `Forge*Worktree*`、`ForgeRemote*` 与 `WorktreeRecord` 类型改为 worktree 包的 `SessionWorktree*`、`MissingSessionWorktree`、`WorktreeBases` 与 `WorktreeRemote*`；它的 `/client` 入口的 `WorktreeToggle*` 与 `WorktreeProgress*` 类型改由 `@deepseek-ai/dsh-client-ui-worktree/client` 导出。
- **面板状态：** `ForgePanelState.worktree` 保留 `created`、`missing` 与 `restoration`。请求、创建、失败、等待、限制原因与名称前缀位于 `worktreeUi.follow` 推送的 `WorktreeUiState.worktree` 中。
- **配置：** `forge-panel` 行不再读取 `worktreePrefix`，取值不是 `dsh-` 时在日志中给出警告；自动生成的分支名由 `worktree` 行的 `namePrefix` 决定。选项的 Git 查询改用 `worktree` 行的 `queryTimeoutMs`、`maxOutputBytes`、`maxBaseListBytes` 与 `maxBaseBranches`，不再使用 `forge-panel` 行的各项限制。
- **Session 数据：** 新请求是一条 `plugin:worktree/request` 记录。`plugin:client-ui-forge/worktree` 记录仍会读取；此前的版本不读取新记录。`forgeWorktree` 投影改名为 `sessionWorktree`，因此已有 Session 打开一次之后，会话列表才重新写出它的工作树。
- **包入口：** `@deepseek-ai/dsh-experimental-worktree` 不再导出 `generatedWorktreeName`、`createdWorktreeSchema`、`CREATED_RECORD`、`worktreeProjection` 与 `WorktreeProjectionState`。
- **Slot 条目：** `forge-panel.worktree` 条目改为 `worktree-ui.option` 与 `worktree-ui.progress`。会话行不显示工作树图标；悬浮卡片中的工作树信息是 `worktree-ui.row` 条目。
- **LiveShare：** 逐个选择插件方法的分享仍保存 `forgePanel/*` 名称，因此移动后的方法对观看者保持关闭，直到所有者重新选择。

受影响的范围：不通过套件而自行挂载 forge 面板的组合、设置了 `worktreePrefix` 的 profile patch，以及使用上述已移动内容的插件。

## 迁移

1. 在自行列出 forge 各行的组合中，在 worktree 服务旁加入工作树界面；不加入时不提供工作树选项。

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

3. 在插件代码中，改为调用 `ctx.worktreeUi` 上的这些方法；在宿主端也可直接调用 `ctx.worktrees`：`request`、`cancel`、`stopCreation`、`retry`、`restoreMissing`、`continueInProject` 与 `baseBranches`。读取请求记录时，同时读取 `plugin:worktree/request` 与此前的记录名；读取投影时用 `sessionWorktree` 代替 `forgeWorktree`。已移除的导出改为读取 `ctx.worktrees.sessionState(session)`。
4. 对使用自定义方法选择的每个 LiveShare 分享，在分享面板的“工作树选项”一行重新选择工作树方法。
5. 确认：启用“变更请求与工作树”，在 Git 检出中为新会话勾选“新建工作树”，发送一条消息，确认 Session 位于 `.agents/worktrees/<branch>`。
