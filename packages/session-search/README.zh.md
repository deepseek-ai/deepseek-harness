---
description: "session-search 包分组：跨会话标题、用户提示、助手回复、思考内容与工具调用的独立全文搜索，支持流式返回高亮匹配片段。"
kind: "package-group"
---

# session-search/：独立的会话全文搜索

[English](README.md) | 中文

## 概述

`session-search/` 组提供跨全局会话、工作区与单个会话的独立全文搜索，且不耦合持久化 API 或会话观测。调用方按流式批次读取排序后的会话命中，或在单个会话内检索带精确高亮区间的标题、用户提示、助手回复、思考内容与工具活动匹配。UI 控制器或模型工具通过抽象服务定义消费搜索能力，并搭配具体的索引后端运行。每个包的 README 分别定义各自的配置与运行时保证。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

各包 README 说明其在会话搜索能力 seam 中的职责：

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`session-search/`](session-search/README.zh.md) | 独立的会话全文搜索服务约定、流式帧类型与高亮区间类型 | `ctx.sessionSearch` |
| [`session-search-sqlite/`](session-search-sqlite/README.zh.md) | 通过持久化服务或只读挂接的 SQLite 存储读取会话的 SQLite FTS5 trigram 提供方 | `ctx.sessionSearch` |

<a id="related-documentation"></a>
## 相关文档

- [会话搜索子系统参考](../../docs/subsystems/session-search.zh.md)——查询范围、字段词汇、高亮区间、流式帧与服务方法。
- [独立会话搜索架构决策](../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.zh.md)——为何将全文搜索与 `ctx.sessionQuery`、`SessionObservation` 及持久化 API 解耦。

<a id="dev-note"></a>
## 开发备注

无。
