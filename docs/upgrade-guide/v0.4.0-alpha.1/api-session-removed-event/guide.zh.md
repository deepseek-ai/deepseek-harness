---
kind: upgrade-guide
description: "api-session/removed Remote 事件已删除；被释放的会话改以 api-session/added 重新列出，或以 api-session/deleted 移除。"
---

# 被释放的会话不再发出 api-session/removed

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-api-session-controller` 不再声明或发出 `api-session/removed` 事件，`@deepseek-ai/dsh-api-remotes` 也不再转发它。会话离开 Host 注册表时，Session Controller 读取它的存储记录。存储持有的会话以 `agentAvailable: false`、`running: false` 的 `api-session/added` 摘要发布，与 `session.list` 为它返回的行相同。存储不持有的会话以 `api-session/deleted` 发布。存储记录无法读取时，会话保持列出。

客户端 `SessionManager` 和 `ClientSessions` 不再有 `handleSessionRemoved`。报告 Agent 释放的摘要会清空该会话的投影，持久子代理和持有子代理目录的存储除外。

受影响的是监听 `api-session/removed` 的插件、列出 `event:api-session/removed` 的 LiveShare viewer 策略，以及调用 `handleSessionRemoved` 的客户端。

## 迁移

1. 删除所有 `api-session/removed` 监听器。被释放的会话由 `agentAvailable: false` 的 `api-session/added` 处理，已不存在的会话由 `api-session/deleted` 处理。
2. 从 LiveShare 端点列表和 viewer 访问策略中删除 `event:api-session/removed`。
3. 把 `handleSessionRemoved(sessionId)` 调用替换为：已不存在的会话用 `handleSessionDeleted(sessionId)`，被释放的会话用 `handleSessionAdded(summary)`。
4. 对插件做类型检查，然后停止一个已存储的会话，确认它仍以不可用状态列出。
