---
kind: upgrade-guide
description: "一元 Remote 端点 session/search 已移除；客户端与访问角色改用流式端点 session/searchStream。"
---

# `session/searchStream` 取代 `session/search` Remote 端点

[English](guide.md) | 中文

## 变更

在此版本之前，Session 控制器公开一元 Remote 端点 `session/search`，通过 `ctx.remote.session.search({ query })` 调用，一次返回一页有界的内容命中。该端点已移除。流式端点 `session/searchStream` 是 Remote 连接上唯一的会话内容搜索：它按索引的排序逐批发送 `matches` 帧，最后发送一个携带 `hasMore`、`available` 与 `complete` 的 `done` 帧。

受影响的是经 Web 连接调用 `session/search` 的客户端插件与脚本，以及列出 `session/search` action 的 remote-access 角色。调用已移除的端点会失败；只列出 `session/search` 的角色不再授予搜索权限。

## 迁移

1. 把每个 `ctx.remote.session.search({ query })` 调用替换为遍历 `ctx.remote.session.searchStream({ query, archived: 'include' }, signal)`。收集每个 `matches` 帧的 `items`，并从最后的 `done` 帧读取 `hasMore`、`available` 与 `complete`。`archived: 'include'` 保留已移除端点会返回的已归档会话；省略它则不返回这些会话。
2. 在每个列出 `session/search` 的 remote-access 角色中改为列出 `session/searchStream`，包括准入调用的 `global` 角色和准入每条命中的 `session` 角色。
3. 以持有更新后角色的非 owner 身份执行一次搜索以确认迁移：流以 `done` 帧结束，且只返回这些角色准入的会话中的命中。
