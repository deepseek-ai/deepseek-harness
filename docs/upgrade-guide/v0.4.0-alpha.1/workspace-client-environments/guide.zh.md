---
kind: upgrade-guide
description: "`workspace/follow`、`IWorkspaces` 和 Workspace UI 的注入接口开始携带每个 Workspace 的环境：流的消费方要处理 baseline 和增量中新增的部分，目录选择器的提供方要填充第四个 slot，重命名对话框的成员被编辑工作区对话框取代。"
---

# Workspace follow 流和界面接口携带环境

[English](guide.md) | 中文

## 变更

`workspace/follow` 现在下发每个 Workspace 的环境。`WorkspaceView` 新增必填的 `defaultEnvironmentId`，`WorkspaceBaseline` 新增必填的 `environments` 数组，其中为 `items` 里的每个 Workspace 带一个 `EnvironmentView`（`environmentId`、`resources`、`createdAt`、`updatedAt`）。流多发两种增量：`environment` 和 `environmentRemoved`。新增的 Remote 方法 `workspace/updateEnvironment` 替换某个环境的资源；一项资源是 `{ kind: 'dir', path }`。新增的 Remote 方法 `workspace/checkResources` 报告一份列表里哪些资源在 Host 上不可用。`@deepseek-ai/dsh-api-workspace-controller/client` 中的 `IWorkspaces` 新增 `environments`、`updateEnvironment`、`unavailableDirectories` 和 `checkResources`，`WorkspaceFollowSink` 新增 `upsertEnvironment` 和 `removeEnvironment`。

`@deepseek-ai/dsh-client-ui-workspace` 用编辑工作区对话框取代了重命名对话框，前者可以修改工作区的名称和文件夹：

- 该对话框声明了第四个目录流 slot `workspace.dialogs.directoryFlow`，由它的**添加文件夹**打开。
- `WorkspaceBrowserInjected.renameWorkspace` 被移除，`UiWorkspace` 新增 `editProject(workspaceId)`。
- `workspace` 右键菜单的注册 `workspace.rename` 现在是 `workspace.edit`，它的菜单项 id 是 `edit`。`contextMenu.icon` 的 key `workspace.rename` 名字不变。

`@deepseek-ai/dsh-client-ui-session-panel` 向 `conversation.session.panel.environment.row` 注册了 id 为 `environment` 的行；这一行显示工作区的名称，并打开编辑工作区对话框。

只使用 Web 应用的人不需要做任何事。提供目录选择器、消费 `workspace/follow`、实现 `IWorkspaces` 或 `UiWorkspace`、自己注册 Workspace 浏览器条目，或者用这个 id 注册了行的插件作者会受影响。

## 迁移

1. 目录选择器提供方：用填充另外三个 slot 的同一种调用 `ctx.slots.inject(hole, () => ctx.slots.register({ name: hole }, Occupant))`，把占用组件注册到 `workspace.dialogs.directoryFlow`。这个 slot 为空时，编辑工作区对话框不显示**添加文件夹**。
2. `workspace/follow` 消费方：从每个 baseline 和每个 `replace` 值中读取 `environments`，并在每个针对 `WorkspaceFollowIncrement` 的 `switch` 中加入 `environment` 和 `environmentRemoved` 两个分支。通过 Workspace 的 `defaultEnvironmentId` 找到它的环境。调用方只收到下发给它的那些 Workspace 的环境。
3. `IWorkspaces` 的实现（包括测试替身）：补上 `environments`、`unavailableDirectories`、`updateEnvironment(environmentId, resources)` 和 `checkResources(resources)`；`environments` 和 `unavailableDirectories` 是带 `getSnapshot()` 和 `subscribe()` 的可观察源，不属于 `WorkspaceSnapshot`。构造 `WorkspaceView` 或 `WorkspaceBaseline` 的测试夹具要补上 `defaultEnvironmentId` 和 `environments`。
4. 把对 `renameWorkspace` 的调用改为 `ctx.workspaces.rename(workspaceId, title)`。要从其他插件打开该对话框，调用 `ctx.uiWorkspace.editProject(workspaceId)`。
5. 代码中覆盖注册、移除或断言的每个 action id `workspace.rename`，都改为 `workspace.edit`。原来以 `environment` 这个 id 注册到 `conversation.session.panel.environment.row` 的行，换一个 id。
6. 用 `pnpm run typecheck` 确认。然后启动 Web 应用，在侧边栏某个工作区的菜单中选择**编辑工作区…**，检查**添加文件夹**是否打开你的选择器。
