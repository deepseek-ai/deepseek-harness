---
kind: upgrade-guide
description: "Workspace Client 服务新增 deleteSession，Workspace 快照与 baseline 新增 deletingSessionIds 和 capabilities，第三方实现和 fixture 在补上它们之前无法编译。"
---

# Workspace Client 实现需要支持会话删除

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-api-workspace-controller` 在 Client 接口和 Workspace 状态中加入永久删除会话：

- `IWorkspaces` 声明 `deleteSession(sessionId)`，返回此次删除移除的所有会话；宿主拒绝或删除失败时以 `WorkspaceSessionDeleteError` 拒绝。
- `WorkspaceSnapshot` 与 `WorkspaceBaseline` 声明两个必填字段：`deletingSessionIds` 是正在进行的删除的成员，`capabilities` 是 `WorkspaceCapabilities` 对象，其中 `sessionDelete` 表示宿主能否删除会话。
- feed 新增 `deleting` 增量，携带完整的 `deletingSessionIds` 集合。

受影响的是实现 `IWorkspaces`、构造 `WorkspaceSnapshot` 或 `WorkspaceBaseline` 值（包括测试替身与 fixture），或对 Workspace feed 增量做穷尽 switch 的第三方包：补上这些成员之前 TypeScript 会拒绝它们。只读取 `list`、只调用已有操作的客户端不受影响。

## 迁移

1. 在每个实现 `IWorkspaces` 的类或对象中添加 `deleteSession(sessionId)`。不涉及删除的替身可以返回 `[sessionId]` 或直接拒绝。
2. 在每个 `WorkspaceSnapshot` 或 `WorkspaceBaseline` 值中添加 `deletingSessionIds: []` 与 `capabilities: { sessionDelete: false }`；fixture 代表能删除会话的宿主时用 `true`。
3. 在对 Workspace 增量的穷尽 switch 中处理 `case 'deleting'`：用 `frame.deletingSessionIds` 替换已保存的删除集合，并在隐藏已归档会话的位置同样隐藏这些会话。
4. 运行 TypeScript 构建。每个实现和值都声明新成员后即可编译通过。
