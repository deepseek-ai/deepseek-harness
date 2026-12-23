---
kind: upgrade-guide
description: "Workspace Client 服务新增 deleteSession，Workspace 快照新增 deletingSessionIds 和 capabilities，Workspace baseline 新增 capabilities，第三方实现和 fixture 在补上它们之前无法编译。"
---

# Workspace Client 实现需要支持会话删除

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-api-workspace-controller` 在 Client 接口和 Workspace 状态中加入永久删除会话：

- `IWorkspaces` 声明 `deleteSession(sessionId)`，返回此次删除移除的所有会话；宿主拒绝或删除失败时以 `WorkspaceSessionDeleteError` 拒绝。
- `WorkspaceSnapshot` 与 `WorkspaceBaseline` 声明必填字段 `capabilities`，即 `WorkspaceCapabilities` 对象，其中 `sessionDelete` 表示宿主能否删除会话。
- `WorkspaceSnapshot` 还声明必填字段 `deletingSessionIds`，即本 Client 已删除或正在删除的会话，分组界面会隐藏它们。

受影响的是实现 `IWorkspaces`，或构造 `WorkspaceSnapshot` 或 `WorkspaceBaseline` 值（包括测试替身与 fixture）的第三方包：补上这些成员之前 TypeScript 会拒绝它们。只读取 `list`、只调用已有操作的客户端不受影响。

## 迁移

1. 在每个实现 `IWorkspaces` 的类或对象中添加 `deleteSession(sessionId)`。不涉及删除的替身可以返回 `[sessionId]` 或直接拒绝。
2. 在每个 `WorkspaceSnapshot` 值中添加 `deletingSessionIds: []` 与 `capabilities: { sessionDelete: false }`；在每个 `WorkspaceBaseline` 值中添加 `capabilities: { sessionDelete: false }`。fixture 代表能删除会话的宿主时用 `true`。
3. 运行 TypeScript 构建。每个实现和值都声明新成员后即可编译通过。
