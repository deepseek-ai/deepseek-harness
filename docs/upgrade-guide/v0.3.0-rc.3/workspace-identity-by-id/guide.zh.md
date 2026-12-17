---
kind: upgrade-guide
description: "定时任务和 webhook 的会话请求改用 `workspaceId` 指定工作区：`schedule` 存储域升到版本 3，目录不再把新建的会话放进某个工作区，`workspace.rename` 接受与其他工作区相同的标题。"
---

# 定时任务和 webhook 规则用 id 指定工作区

[English](guide.md) | 中文

## 变更

多个工作区可以从同一个目录开始，也可以同名，所以只有 `workspaceId` 能确定一个工作区。

**定时任务。** `schedule` 存储域（默认 JSON 后端下是 `<DSH_HOME>/storages/schedule.json`）现在是版本 3。`new_once` 和 `new` 目标的 `create` 值接受 `workspaceId`：创建的会话从该工作区环境的主目录开始，并属于该工作区。`create.cwd` 不再把会话放进在该目录注册的工作区；它表示一个不属于任何工作区的会话的目录，一个目标至多有两者之一。Host 每次启动时，把每个已存目标里恰好是一个工作区起始目录的目录，改写成该工作区的 id，除此之外不写入。新版本第一次存入带 `create.cwd` 的目标之后，不再这样做。更早的版本会以 `version-mismatch` 拒绝改写后的存储。

用一个没有工作区使用的 `workspaceId` 创建或编辑任务，会以 `invalid_rule` 失败。工作区被删除之后，指向它的任务每次投递都以 `workspace/not-found` 失败，不创建会话，任务保持启用和到期。调用方属于某个工作区时，`schedule_create` 和 `schedule_edit` 工具的结果里是 `target.create.workspaceId`。

**Webhook 规则。** `WebhookSessionRequest.workspacePath` 变为可选，一个请求里 `workspaceId` 和 `workspacePath` 恰好有一个。路径对应的目录有多个工作区从它开始时，请求失败，不再取第一个。

**工作区标题。** `workspace.rename` 接受与其他工作区相同的标题，Remote 错误 `workspace/name-conflict` 不再存在。

在 Web 应用里，每个任务显示它的工作区名称，或者“工作区已删除”。创建定时任务、返回 webhook 会话请求或处理重命名错误的插件和脚本会受影响。

## 迁移

1. 如果之后可能回到更早的版本，在第一次启动新版本之前，复制 `<DSH_HOME>/storages/schedule.json` 和 `workspace.json`（见[工作区环境的指南](../workspace-environment/guide.zh.md)）；部署把存储域路由到 SQLite 时，复制存储数据库。要回退时，停止应用并还原这两份副本。
2. 代码里为了让创建的会话出现在某个工作区而传 `create.cwd` 的地方，改传工作区的 id：

   ```ts
   import type { ScheduleTargetRequest } from '@deepseek-ai/dsh-schedule'
   import type { Workspace } from '@deepseek-ai/dsh-workspace'

   declare const workspace: Workspace

   const target: ScheduleTargetRequest = { kind: 'new', create: { workspaceId: workspace.id } }
   ```

3. Webhook 规则使用的目录如果有多个工作区从它开始，返回 `workspaceId`，不要返回 `workspacePath`。
4. 删除对 `workspace/name-conflict` 的处理，不要再按标题查找工作区。
5. 启动应用并打开定时任务：每个任务都显示它的工作区名称。任务显示“工作区已删除”，或者本应有工作区却显示“未分组”时，选择一个工作区并保存。
