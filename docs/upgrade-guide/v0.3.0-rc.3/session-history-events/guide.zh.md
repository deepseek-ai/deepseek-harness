---
kind: upgrade-guide
description: "已弃用的 session/page 端点移除后，读取会话历史的客户端和访问策略须使用 session/events。"
---

# 通过 `session/events` 读取会话历史

[English](guide.md) | 中文

## 变更

Host 移除了已弃用的 `session/page` Remote 方法。对普通会话和子代理会话，`session/events` 均按请求的游标读取同一页时间正序历史记录。

## 迁移

1. 将 `ctx.remote.session.page(request, signal)` 改为 `ctx.remote.session.events(request, signal)`。HTTP 客户端将同一请求发往 `POST /api/session/events`。
2. 对授予 `session/page` 的每个自定义角色，为相同会话授予 `session/events`。使用该角色向前翻页，确认响应包含 `records`、`cursor` 和 `hasMore`。
3. 原先从旧分页响应读取 `forkLineage` 的 LiveShare 客户端，改从会话列表的对应行或 `session/follow` 开场快照读取。
