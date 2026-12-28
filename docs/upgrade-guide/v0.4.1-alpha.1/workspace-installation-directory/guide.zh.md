---
kind: upgrade-guide
description: "`IWorkspaces` 新增 `insideInstallationDirectory`；配置了安装目录后，`workspace/create` 与 `workspace/updateEnvironment` 会拒绝安装目录内的文件夹，直到请求确认接受。"
---

# `IWorkspaces` 回答文件夹是否位于安装目录内

[English](guide.md) | 中文

## 变更

Workspace 控制器新增可选配置 `installationDirectory`：应用更新会整体替换的目录。只有 Windows 安装版的 `desktop` profile 会设置它。设置后，`workspace/create` 拒绝位于该目录或其下、且尚不是 Workspace 的文件夹，`workspace/updateEnvironment` 拒绝新加入这类文件夹的列表。两者都以新错误码 `workspace/installation-directory` 失败，其 details 给出 `path`；请求带上 `acceptInstallationDirectory: true` 后都会成功。`workspace/checkResources` 在 `unavailable` 之外返回可选的 `insideInstallationDirectory` 列表。

在 `@deepseek-ai/dsh-api-workspace-controller/client` 中，`IWorkspaces` 新增必需方法 `insideInstallationDirectory(path)`，`IWorkspaces.create` 的参数改为 `WorkspaceCreateRequest`，`IWorkspaces.updateEnvironment` 新增可选的第三个参数 `{ acceptInstallationDirectory }`。在 `@deepseek-ai/dsh-client-ui-workspace` 中，`EditProjectDialogInjected` 新增必需的 `insideInstallationDirectory`。

使用应用的人无需操作。受影响的是插件作者：实现了 `IWorkspaces`（含测试替身）、注册了自己的编辑工作区对话框条目，或者代码会在设置了 `installationDirectory` 的 Host 上创建 Workspace 或写入环境资源。

## 迁移

1. `IWorkspaces` 实现：添加 `insideInstallationDirectory(path: string): Promise<boolean>`。测试替身返回 `false`。
2. 自己的编辑工作区对话框条目：在注入部分添加 `insideInstallationDirectory`，例如 `path => ctx.workspaces.insideInstallationDirectory(path)`。
3. 为用户所选文件夹调用 `ctx.workspaces.create` 或 `ctx.workspaces.updateEnvironment` 的代码：调用以 `rpcError.code === 'workspace/installation-directory'` 拒绝时，先询问用户，再带上 `acceptInstallationDirectory: true` 重发。
4. 用 `pnpm run typecheck` 确认。
