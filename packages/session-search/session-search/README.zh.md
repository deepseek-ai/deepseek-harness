---
description: "定义并消费跨会话标题、用户提示、助手回复、思考内容与工具活动的独立全文搜索，支持流式返回高亮匹配。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-search

[English](README.md) | 中文

## 概述

跨全部会话、选定工作区或单个对话检索标题、用户提示、助手回复、思考内容、工具调用及可选的工具结果。调用方获得按相关度排序的命中、有界摘要以及精确的 UTF-16 高亮区间——既可按流式分批读取以支撑实时输入搜索界面，也可一次性收集完整有界结果。实现搜索提供方或从控制器与工具调用 `ctx.sessionSearch` 时选择本包；需同时挂载具体后端以执行查询。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

导入服务约定与浏览器安全类型，以消费 `ctx.sessionSearch` 或实现具体的搜索后端。

### 何时选择本包

当功能需要在全局、工作区或单会话范围内进行带高亮片段的全文检索，且不希望打开 `SessionObservation` 租约或耦合 `ctx.sessionPersistence` 时选择本包。本包是抽象服务定义，仅挂载它不会提供可用的搜索引擎；需另挂载具体提供方插件来提供 `ctx.sessionSearch`。

### 最小配置

本包声明抽象类 `SessionSearchService`，自身不接受插件配置；索引路径、字段索引开关与结果上限均由具体后端插件配置。其 seam 分类见生成的[配置目录](../../../docs/config-catalog.zh.md)。

消费方在发起查询前检查 `ctx.get('sessionSearch')?.capabilities()`，流式界面调用 `stream(query, { signal })`，单次汇总调用 `search(query, { signal })`，单会话内部事件检索调用 `searchSession(query, { signal })`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`done` 帧分别用 `hasMore` 表示还有命中、用 `complete` 表示历史已全部覆盖。覆盖不完整时，`progress.state` 区分仍在建立索引、已结束但有缺口和失败。只有 `indexing` 需要自动重试。无法可靠统计总数时，提供方可以省略计数。

<details>
<summary>实现内部机制——点击展开</summary>

本包将纯协议安全类型与 Cordis 服务类分离，使浏览器与协议层可以在没有运行时依赖的情况下导入 `@deepseek-ai/dsh-session-search/types`。`SessionSearchService` 注册在 `ctx.sessionSearch` 下，并把 `search()` 实现为抽象生成器 `stream()` 之上的轻量收集器，保证单次调用与流式调用观察到相同的排序、`hasMore` 与 `complete`。

| 源码 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `SessionSearchService`、`SessionSearchError` 与 `SESSION_SEARCH_FIELDS` |
| [`src/types.ts`](src/types.ts) | 搜索范围、字段、查询、流式帧、能力描述与高亮区间类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [会话搜索子系统参考](../../../docs/subsystems/session-search.zh.md)——完整类型声明与生成的 Cordis API。
- [独立会话搜索架构决策](../../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.zh.md)——服务边界与解耦索引的设计依据。
- [session-search 分组概览](../README.zh.md)——同族包导航。

-----

<a id="model-experience"></a>
## 模型体验

无；该抽象搜索服务定义仅向 Host 调用方暴露查询约定，不注册任何面向模型的内容。

#### KV Cache 影响

无；本包既不组装也不修改模型请求。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与待办

以下边界适用于该服务约定的所有消费方与提供方：

- **不内置调用方鉴权**——`ctx.sessionSearch` 是受信任的 Host 能力；API 控制器与模型工具必须通过查询过滤条件和结果校验自行实施主体权限、工作区边界与归档可见性控制。
- **字段索引由提供方配置决定**——部署可在后端配置中关闭 `thinking` 或 `tool-result` 索引；调用方通过 `capabilities().indexedFields` 查询当前生效的可检索字段。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
