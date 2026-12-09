---
kind: upgrade-guide
description: "侧边栏与实验性模型搜索工具中的会话内容搜索改由 ctx.sessionSearch 提供方承担；模型搜索工具的参数有变化。"
---

# 会话内容搜索改由会话搜索提供方承担

[English](guide.md) | 中文

## 变更

在此版本之前，侧边栏内容搜索以及可选 `@deepseek-ai/dsh-experimental-session-search` 配置包中的 `session_search` 与 `session_event_search` 工具使用 `ctx.sessionQuery` 的全文索引。只有配置文件在 `session-query-sqlite` 行上设置 `openAt` 后，该索引才会打开；可选配置包则挂载自己的内存副本。

现在两者都通过 `ctx.sessionSearch` 搜索，由 base 与 Web 配置包中的 `session-search-sqlite` 行提供。它通过配置文件的会话持久化读取会话（包括默认的 JSONL 存储），并按存储来源和索引设置在 `<DSH 主目录>/cache/session-search/` 中选择文件。查询在大小写折叠后匹配任意子串，因此词的片段、数字与 CJK 文本都能匹配。`session-query-sqlite` 的 `openAt` 设置不再影响搜索。

两个模型搜索工具的参数有变化：移除了 `availability`、`event_types`、`event_surfaces` 与 `surfaces`，新增可选的 `fields` 列表，用于选择标题、用户提示、回复、思考内容、工具调用或工具结果。

## 迁移

1. 如果只是为了启用内容搜索而在 `session-query-sqlite` 行上添加了 `openAt` 覆盖，请将其移除；它不再影响搜索。
2. 从调用 `session_search` 或 `session_event_search` 的提示词、技能或脚本中移除已删除的参数，需要缩小搜索范围时传入 `fields`。
3. 在侧边栏中搜索早先某条回复里的词以确认迁移：结果会显示包含该词的摘要。
