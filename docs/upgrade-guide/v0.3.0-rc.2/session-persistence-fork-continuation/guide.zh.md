---
kind: upgrade-guide
description: "`SessionPersistence.create` 以 `parentSource.continuation` 接收 fork 的自有事件，每个后端都从父会话的已存储日志读取继承前缀。"
---

# fork 存储接收 continuation，而不是完整的子日志

[English](guide.md) | 中文

## 变更

在 0.3.0-rc.2 中，`SessionPersistence.create(header, { parentSource })` 接收 `parentSource.events`：从 seq 0 起的完整子日志。SQLite 后端忽略前 `endSeq` 个事件，共享父会话的已存储前缀。JSONL 后端不读取父会话，直接写入传入的事件，因此它接受不存在的父会话，也接受比父会话已存储内容更长的前缀。

下一个版本替换该字段：

- `parentSource` 为 `{ sessionId, endSeq, continuation }`。`continuation` 是子会话的自有事件，从 seq `endSeq` 起连续；调用方不传入任何继承事件。
- 两个后端都先等待父会话上打开的写者存储其已接受的事件，再要求父会话存在且至少存储了 `endSeq` 个事件。父会话不存在时以 `SessionPersistenceNotFoundError` 拒绝，父会话过短时以错误码为 `SESSION_FORK_PREFIX_NOT_PERSISTED` 的 `HarnessError` 拒绝。JSONL 现在从父会话的已存储日志复制前缀，因此父会话日志无法读取时会拒绝创建。
- 对 seeded header，`inheritedEventCount` 必须等于 `endSeq`；其他任何值都会在读取父会话之前以错误码为 `SESSION_FORK_INHERITED_COUNT_MISMATCH` 的 `HarnessError` 被拒绝。子会话不能再把父会话从未存储的事件（例如读取时在内存中补出的中断轮次结束事件）计为继承事件。

调用 `ctx.agents.create({ seed, parentSource, inheritedEventCount })` 的代码保持其请求字段不变：那里的 `parentSource` 仍是 `{ sessionId, endSeq }`。seed 的前 `endSeq` 个事件必须等于父会话的已存储前缀，因为后端从存储而不是从 seed 取得该前缀。

已存储的 Session 及其格式不变。自定义持久化后端必须遵循新规则。

## 迁移

1. 在以 `parentSource` 调用 `SessionPersistence.create` 的代码中，把 `events: log` 替换为 `continuation: log.slice(endSeq)`。
2. 在以 `parentSource` 调用 `ctx.agents.create` 或 `SessionDataService.create` 的代码中，传入等于 `parentSource.endSeq` 的 `inheritedEventCount`，并选择不大于父会话已存储事件数量的 `endSeq`。对未恢复而读取的父会话，该数量是 `persistedEventCount`。
3. 在自定义 `SessionPersistence` 后端中，读取 `parentSource.continuation`，在任何存储访问之前调用 `@deepseek-ai/dsh-session-persistence` 的 `checkForkSource`，并以错误码 `SESSION_FORK_INHERITED_COUNT_MISMATCH` 抛出它返回的消息，等待打开的父写者，并以上述两种错误拒绝不存在或过短的父会话。
4. 确认迁移：创建一个 fork，以读取方式重新打开子会话，检查其前 `endSeq` 个事件等于父会话的事件，其后的事件等于 continuation。然后指定一个不存在的父会话，检查创建被拒绝且没有存储子会话。
