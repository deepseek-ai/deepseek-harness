---
kind: upgrade-guide
description: "`workspace` 存储域升到版本 3：工作区不再记一个目录，改为拥有一个列出其目录的环境，因此 `Workspace.path` 和 `Workspace.status()` 被移除，成员归属不再取决于会话的目录，更早的版本会拒绝改写后的文件。"
---

# 工作区拥有一个环境，不再记目录

[English](guide.md) | 中文

## 变更

`workspace` 存储域（默认 JSON 后端下是 `<DSH_HOME>/storages/workspace.json`）现在是版本 3。工作区记录包含 `title`、`defaultEnvironmentId` 和 `sessionIds`；原来的 `path` 移进新增的 `environments` 表，`defaultEnvironmentId` 指向的那条记录就是该工作区的环境：一组有序的 `{ kind: 'dir', path }` 资源，每个资源是本机上的一个目录，第一个是主目录。注册表第一次启动时，为每条版本 2 记录生成一个只含一个资源的新环境，工作区的 id、标题、会话和顺序都不变，并把文件标记为版本 3。更早的版本读到这个文件会以 `version-mismatch` 拒绝，其 Web 应用因此无法启动工作区注册表。它也会拒绝含有新事件 `environment/change` 的会话日志，属于某个工作区的会话在第一轮开始时写入这个事件（[类型确认记录](../../../persistence-changes/2026-12-10-environment-change-event.zh.md)）。

在 `@deepseek-ai/dsh-workspace` 中，`Workspace.path` 和 `Workspace.status()` 不再存在。`Workspace.defaultEnvironmentId` 指向工作区拥有的环境，它的新会话从这里起始。在 `ctx.workspaceRegistry.environments` 上，`mainDirectory(id)` 读取它的主目录，`setResources(id, resources)` 替换它的资源。`registry.create(path)` 和 `registry.resolveByPath(path)` 返回注册表顺序中第一个「默认环境的主目录是该目录」的工作区；多个工作区的主目录可以相同。`attachSession` 不再把会话头的 `cwd` 与目录比对：任何已存在的会话都可以加入，已被另一个工作区记账的会话会以 `WorkspaceSessionOwnedError` 被拒绝。

线上值 `WorkspaceView.path` 和 `list_workspace` 工具的 `path` 名字不变，现在表示工作区默认环境的主目录。只使用 Web 应用的人不需要做任何操作。读取 `Workspace` 的插件和脚本，以及需要退回更早版本的人会受影响。

## 迁移

1. 如果之后可能退回更早的版本，在第一次启动新版本之前复制 `<DSH_HOME>/storages/workspace.json` 和 `schedule.json`（见[按 id 标识工作区的指南](../workspace-identity-by-id/guide.zh.md)）；部署把存储域路由到 SQLite 时复制存储数据库。退回时先停止应用，再恢复这两份副本。之后新建的工作区会丢失；属于工作区的会话只要在新版本里跑过一轮，更早的版本就打不开它。
2. 把每一处读取 `workspace.path` 的地方改为读取它的默认环境的主目录：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Workspace } from '@deepseek-ai/dsh-workspace'

   declare const ctx: Context
   declare const workspace: Workspace

   const directory = ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
   ```

3. 把 `workspace.status()` 改为用插件已有的文件系统服务检查这个目录。
4. 原来靠加入会话来判断「会话是否属于某个目录」的代码，改为自己比较目录；原来依赖「一个目录只有一个工作区」的代码，改读 `registry.resolveByPath(path)`。
5. 用 `pnpm run typecheck` 确认，然后启动一次应用：侧边栏列出的工作区和会话与之前相同，`workspace.json` 里是 `"version": 3`，并且每个工作区的 `defaultEnvironmentId` 指向一条 `environments` 记录。
