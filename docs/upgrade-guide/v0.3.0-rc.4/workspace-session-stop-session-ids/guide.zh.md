---
kind: upgrade-guide
description: "workspace/session-stop 请求改为携带会话 id 列表，该事件还会停止并释放永久删除中的会话。"
---

# 会话停止请求携带多个会话

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-workspace` 的 `workspace/session-stop` 事件现在接收 `SessionStopRequest` `{ sessionIds }`，不再接收 `SessionActivityRequest` `{ sessionId }`。带 `stopActivity: true` 的归档以被归档的那个会话派发它。永久删除会话会在获取写锁之前以删除集合的全部成员（root 在前）派发一次，并最多等待 `deleteReleaseTimeoutMs`。

监听器必须为列出的每个会话停止自己拥有的工作，并释放为该会话持有的资源，例如 Agent handle。它不需要区分归档和删除。任务注册表接缝现在以原因 `session stopped` kill 任务，不再使用 `session archived`。

## 迁移

1. 把每个 `workspace/session-stop` 监听器中的 `({ sessionId }) => …` 改为 `({ sessionIds }) => …`，并处理列出的每个会话。
2. 监听器标注请求类型的地方，把 `SessionActivityRequest` 改为 `SessionStopRequest`。
3. 在监听器中释放插件为每个会话持有的 Agent handle 和其他资源；没有在 `deleteReleaseTimeoutMs` 内完成的监听器会让删除失败。
4. 匹配 kill 原因 `session archived` 的代码改为匹配 `session stopped`。
5. 对插件做类型检查，然后归档一个有工作在运行的会话，确认你的工作已停止。
