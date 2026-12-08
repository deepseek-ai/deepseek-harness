# Agent Note: 独立的会话全文搜索服务

Status: implemented

[English](2026-12-08-standalone-session-search-service.md) | 中文

## Problem

全文搜索此前作为 `@deepseek-ai/dsh-session-query` 中 `ctx.sessionQuery` 上的两个抽象方法（`searchSessions`、`searchEvents`）存在，并由 `@deepseek-ai/dsh-session-query-sqlite` 实现。这种绑定带来了四个结构性问题：

- **耦合 `SessionObservation` 与全量轮询对账。** 每次搜索都通过调用两次 `sessionPersistence.list()` 来对账，完整读取冷会话日志、克隆实时 `Session` 事件数组、折叠完整消息表面并对序列化历史计算哈希。并发 subagent 写入会破坏双次列表一致性检查；即使在禁用搜索的部署中，调用方也必须先付出全量列出会话的开销才能发现搜索已关闭。
- **语义索引范围失配。** 共享提取器无差别索引了合成的 `user/message` 上下文注入与 `todo/write` 载荷，在 `assistant/message` 与 `tool/call` 之间重复索引工具调用，遗漏了 `session/title` 事件，且在不可配置的情况下直接丢弃了 `reasoning`（思考）块。
- **剥离高亮位置且不支持流式返回。** 后端将 FTS5 高亮标记剥离为纯文本并按单页返回，无法支撑 Web 侧边栏在输入过程中的实时渐进式展示与匹配词高亮。
- **与 `Session` 及 `SessionData` 的分层混淆。** `Session` 与 `ReadonlySessionData` 表达单个对话的事件日志及单会话状态折叠，而全文搜索是横跨全局、工作区与单会话范围并结合归档和来源过滤的跨语料倒排索引。

## Decision

在 [`packages/session-search/session-search`](../../../../packages/session-search/session-search/README.zh.md)（`@deepseek-ai/dsh-session-search`）中引入独立的能力 seam，提供 `ctx.sessionSearch`（`SessionSearchService`），与 `ctx.sessionQuery`、`SessionObservation`、`SessionDataService` 及 `SessionPersistence` 完全解耦。

### 服务分层与依赖方向

`@deepseek-ai/dsh-session-search` 位于对等服务层，仅依赖 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-error` 以及 `@deepseek-ai/dsh-session` 中的纯值定义（`SessionId`、`SessionSeq`、`OptionalSessionSeq`、`SessionOrigin`），不导入 `dsh-session-data`、`dsh-session-store`、`dsh-session-persistence`、`dsh-session-query` 或 `dsh-workspace`。

- **显式语义字段。** `SessionSearchField` 枚举 `title`、`prompt`、`response`、`thinking`、`tool-call` 与 `tool-result`，其中 `prompt` 是用户发送的文本；排除合成的用户上下文注入、请求头、原始流分片与结构边界标记。部署配置是否索引 `thinking` 与 `tool-result`，提供方通过 `capabilities()` 报告已索引的字段。
- **支持全局、工作区与单会话范围及调用方传入的归档集合。** `SessionSearchQuery` 支持 `global` 与 `workspace`（`paths`）范围，以及 `includeSessionIds`、`excludeSessionIds` 和 `origins`。由于用户级会话归档存储在 `dsh-workspace` 而非会话持久化层中，通过传入 ID 集合即可在不耦合工作区存储的前提下支持未归档、仅已归档与全部会话视图。`searchSession()` 覆盖单会话内部事件检索。
- **流式命中与 UTF-16 高亮区间。** `stream(query, options)` 分批产出按相关度排序的 `matches` 帧并以单帧 `done` 收尾，`search(query, options)` 为单次调用方收集该流。每个 `SessionSearchMatch` 携带长度受限的 `snippet` 及规范化后的 `[start, end)` UTF-16 码元 `highlights`，可直接用于界面切片高亮。
- **物理加速与逻辑解耦并存。** 具体提供方自行管理索引生命周期，且只通过 `ctx.sessionPersistence` 的只读句柄、其落盘通知与活跃会话事件读取会话，因此一个提供方即可服务所有持久化后端。提供方不在 `ctx.sessionSearch` 上暴露持久化类型，也不给主事件提交事务增加写入延迟。如果跨进程新鲜度的要求超出列举间隔所能提供的范围，扩展点是持久化服务上的存储级变更信号；提供方不读取后端的私有表。
- **以有界延迟覆盖完整索引。** 提供方从最新的会话开始按片建立索引，查询最多等待 `queryWaitMs` 取得下一片，然后用已索引的部分作答，在 `done` 帧上报告 `complete: false`，由调用方再次询问。任何部署都不会让首次搜索等待整个会话存储建完。
- **折叠后的子串匹配。** SQLite 提供方匹配按码位经 NFKC 与完整大小写折叠后的文本中的任意子串。三个及以上码位的词由 trigram 倒排选出候选，一到两个字符的 CJK 词由 CJK 双字倒排选出候选，每个候选都对照其存储文本校验，因此词的片段、数字、标识符、CJK 文本与 emoji 无需语言列表即可匹配。变音符号仍然有效。

[会话搜索子系统参考](../../../../docs/subsystems/session-search.zh.md)承载完整类型定义与生成的 Cordis API。

## Alternatives considered

- **将搜索方法挂载到 `Session` 或 `SessionDataService` 上。** 否决：`Session` 与 `ReadonlySessionData` 建模单会话状态与日志回放；将跨会话倒排索引放入 `SessionDataService` 会迫使内存与 JSONL 数据提供方提供桩实现，并把搜索职责泄漏进 agent loop（智能体循环）的核心数据 seam。
- **继续演进 `SessionQueryEngine.searchSessions` 与 `searchEvents`。** 否决：`SessionQueryEngine` 强依赖 `ctx.sessions`、`ctx.sessionProjections`、`SessionObservationReader` 与 `foldSurface()`，会把实时会话克隆与投影机制拖入搜索路径，无法形成零依赖的纯净搜索 seam。
- **在 `SessionSearchService` 内直接导入 `dsh-workspace` 处理归档与工作区过滤。** 否决：headless、SDK 与自定义组合可在不挂载 Web 工作区注册表的情况下使用会话搜索；接收规范化 `cwd` 路径与 `includeSessionIds`／`excludeSessionIds` 能将业务策略留在调用侧控制器或工具中。
- **先索引全部内容再回答首次查询。** 否决：大型 JSONL 历史的首次搜索会阻塞数分钟——实测 1,000 个会话需 20 秒，3,300 个会话需 178–286 秒。只回答已索引的部分可把首次响应控制在配置的等待时间内。
- **使用 `unicode61` 词元并把 CJK 字符逐个拆开。** 否决：查询只能匹配完整词元或输入中的前缀：`edle-1973` 找不到 `rare-needle-19739`，`STRASSE` 找不到 `Straße`，emoji 与标点查询什么也匹配不到。
- **通过只读 `ATTACH DATABASE` 直接读取 SQLite 会话存储。** 否决：提供方会依赖 `dsh-session-persistence-sqlite` 的私有表、视图、载荷编码与行顺序，而该后端可以随时修改它们；且没有任何随附组合选用这种方式。在 1,000 个会话（179,000 个事件、405 MB 存储）上实测：两种来源建立索引的耗时相近，因为写入索引占主要开销；通过持久化读取能更早返回首个结果；挂接来源唯一的优势是在搜索使用期间约早 5 秒看到其他进程的写入。
- **按 PR #2451 的方案，在折叠文本伴随库上运行后台 worker。** 本提供方否决：trigram 倒排加进程内校验即可获得相同的召回，而 worker、SQLite 持久化的 schema 变更以及按修订号记录的投影元数据会增加生命周期与迁移成本。
- **返回 HTML 或嵌入哨兵字符的字符串而非结构化高亮区间。** 否决：转义与哨兵冲突处理会在每个消费方重复出现；经过校验的 `[start, end)` UTF-16 码元区间可安全渲染为 React 元素或终端高亮，消除 HTML 注入风险。

## Consequences

- 消费方（`dsh-api-session-controller`、模型搜索工具）依赖精简专一的 `ctx.sessionSearch` 约定，并可通过 $O(1)$ 的 `capabilities().enabled` 判断可用性，无需预先全量列出会话。
- 浏览器与协议层包可以零运行时依赖导入 `@deepseek-ai/dsh-session-search/types`。
- Session 控制器的 `session.search` 与实验性的 `session_search`、`session_event_search` 工具调用 `ctx.sessionSearch`。随附组合挂载通过 `ctx.sessionPersistence` 读取会话的 [`dsh-session-search-sqlite`](../../../../packages/session-search/session-search-sqlite/README.zh.md)，因此搜索可用于默认的 JSONL 存储。
- `ctx.sessionQuery` 的 `searchSessions` 与 `searchEvents` 方法仍供直接调用方使用；随附消费方均不再使用它们。
- 侧边栏读取 `session.searchStream`，它在每批提供方结果到达时立即转发，因此首批命中会在有界结果完成前渲染。控制器把侧边栏的归档筛选映射为 `excludeSessionIds` 或 `includeSessionIds`；侧边栏搜索覆盖所有 Workspace。
