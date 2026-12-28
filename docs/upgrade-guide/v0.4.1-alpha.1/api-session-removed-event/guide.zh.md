---
kind: upgrade-guide
description: "api-session/removed 现在表示会话对客户端已不存在；存储仍持有的被释放会话改以 api-session/added 重新列出。"
---

# api-session/removed 现在只通告已不存在的会话

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-api-session-controller` 过去在会话离开 Host 注册表时总是发出 `api-session/removed`，包括存储仍持有其历史的会话。客户端 `SessionManager` 随后把 durable subagent 行保留为不可用，并删除其他所有行。

现在会话离开 Host 注册表时，Session Controller 读取它的存储记录。存储持有的会话以 `agentAvailable: false`、`running: false` 的 `api-session/added` 摘要发布，与 `session.list` 为它返回的行相同。只有存储不持有的会话才以 `api-session/removed` 发布；存储记录无法读取时，会话保持列出。永久删除会话时，也为每个已删除的会话发出 `api-session/removed`。`SessionManager.handleSessionRemoved` 和 `ClientSessions.handleSessionRemoved` 现在在所有情况下都删除该行及其缓存的投影，包括 durable subagent 行。报告 Agent 释放的摘要会清空该会话的投影，持久子代理和持有子代理目录的存储除外。

受影响的是靠监听 `api-session/removed` 得知会话被释放的插件，以及为被释放的会话调用 `handleSessionRemoved` 的客户端。

## 迁移

1. 把 `api-session/removed` 视为"会话已不存在"：删除该行以及为它保存的所有状态。
2. 在 `api-session/added` 监听器中处理被释放的会话：该会话已有行且摘要为 `agentAvailable: false`，表示它的 Agent 已被释放。
3. 把为被释放的会话调用的 `handleSessionRemoved(sessionId)` 替换为 `handleSessionAdded(summary)`。
4. 对插件做类型检查，然后停止一个已存储的会话，确认它仍以不可用状态列出。
