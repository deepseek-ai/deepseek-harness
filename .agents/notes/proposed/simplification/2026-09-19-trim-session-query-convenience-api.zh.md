# Agent Note: 精简未使用的 SessionQuery 便利方法

Status: proposed

[English](2026-09-19-trim-session-query-convenience-api.md) | 中文

## 问题

[会话 Markdown 导出器](../../../../packages/session-query/session-log-export/src/index.ts)需要 `readSession` 及其 `SessionLogSnapshot` 结果。[`SessionQueryEngine`](../../../../packages/session-query/session-query/src/index.ts) 还有三个方法尚未找到独立的第一方调用方。`readTitle` 委托给 `readTitleSnapshot`，[查询工具](../../../../packages/experimental/tool-session-query/src/workspace-access.ts)使用复数形式的 `readTitleSnapshots`，而 `listEvents` 没有已知的产品调用方。生成的发现条目向插件公开方法，但不会执行这些方法。

维护这些公开入口需要单独的包装函数、数据副本和测试。已安装的插件仍可能使用它们。

## 提案

删除 `readTitle`、`readTitleSnapshot`、`listEvents` 及其专用辅助函数 [`eventRecords`](../../../../packages/session-query/session-query/src/tracing.ts)。更新相关文档和生成的清单。保留 `readSession` 及其回放校验、`SessionLogSnapshot` 和相关类型检查。

保留 `filterEvents` 和 `_filterEvents`，以及语义提取和过滤辅助函数。保留 `observeSession`、`readTitleSnapshots`、`readSurface`、`readEvent`、列举、搜索和追踪。保留共享会话集合解析及其现有所有权和失败行为。

[历史上的统一查询决策](../../archived/architecture/2026-07-23-unified-session-query-service.md) 解释了保留的单服务结构。本提案删除选定的便利操作，不改变该结构。没有活动记录被完全取代；保持归档记录冻结，并从受影响的当前文档链接到这一较窄的决策。

## 考虑过的替代方案

**为外部调用方保留这三个方法。** 这样可以避免插件迁移，但需要在批量和追踪 API 之外继续维护单个标题和事件列表 API。

**同时删除 `filterEvents`。** 不采用，因为其提供方无关的字面子串扫描不同于 FTS 的 token 匹配。[SQLite 查询文档](../../../../packages/session-query/session-query-sqlite/README.zh.md) 明确推荐该操作；删除它会撤销一项独立的查询能力。

## 验收标准

- 只删除指定的三个方法及其专用辅助函数。验证 Markdown 导出和字面子串查询仍可用。
- 保留实时数据优先、拒绝损坏数据、取消、独立结果副本、冷读和批量标题行为。将相关断言迁至保留的操作。
- 运行针对查询、SQLite 查询、查询工具及受影响的会话引用的测试，相关无密钥查询录制回放、目录生成、类型检查、lint 和 doc-sync（文档同步门禁）。已发布的 Session 代际文件保持不变。

## 风险

依赖单个标题或事件列表操作的插件需要迁移。如果消费方依赖某一操作特有的所有权或失败行为，应单独重新评估该项删除。
