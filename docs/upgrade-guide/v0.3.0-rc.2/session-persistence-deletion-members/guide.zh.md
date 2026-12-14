---
kind: upgrade-guide
description: "SessionPersistence 新增三个抽象成员，第三方持久化后端在实现它们之前无法编译或加载。"
---

# 持久化后端需要实现会话删除成员

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-session-persistence` 中的抽象类 `SessionPersistence` 新增三个抽象成员，每个后端都需要实现：

- `capabilities()` 返回 `{ delete: boolean }`，表示后端能否删除已存储会话。
- `isWriteHeldElsewhere(id, options?)` 在不保留任何锁的情况下给出此刻是否有其他进程持有该会话的写锁。
- `reserveDeletion(id, options?)` 获取并持有该会话的写锁，返回带 `delete()` 与 `release()` 的 `SessionDeletionReservation`。

随产品交付的 JSONL 后端支持删除，SQLite 后端报告 `delete: false`。受影响的是继承 `SessionPersistence` 的第三方包，包括测试替身：TypeScript 会拒绝这样的子类，在缺少这些成员的后端上调用它们的代码会在运行时失败。只调用 `create`、`open`、`stat`、`list` 与 `flush` 的消费方不受影响。

## 迁移

1. 在每个继承 `SessionPersistence` 的类中添加这三个成员。无法删除会话的后端在 `capabilities()` 中报告 `{ delete: false }`，并以错误码为 `SESSION_DELETE_UNSUPPORTED` 的 `HarnessError` 拒绝 `reserveDeletion`。`isWriteHeldElsewhere` 对调用进程自己持有的写所有权以及不存在的会话回答 `false`，否则报告是否有其他进程持有该会话的写所有权；没有跨进程所有权的后端回答 `false`。
2. 支持删除的后端遵循 [`SessionPersistence.reserveDeletion`](../../../../packages/session/session-persistence/src/index.ts) 上的约定以及[会话删除](../../../subsystems/persistence.zh.md#session-deletion)一节：持有预留期间，拒绝对该 id 的所有写模式打开与 `create`，读取照常工作；`delete()` 之后 `stat` 返回 `undefined`，`list` 不再包含该会话，`open` 抛出 `SessionPersistenceNotFoundError`。
3. 运行 TypeScript 构建。每个子类都声明这些成员后即可编译通过，已挂载后端的 `capabilities()` 返回你选定的值。
