---
description: "按折叠后的子串检索会话历史，覆盖标题、用户提示、助手回复、思考内容、工具调用及可选的工具结果；通过持久化服务读取任意持久化后端中的会话。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-search-sqlite

[English](README.md) | 中文

## 概述

按标题、用户提示、助手回复、思考内容与工具调用（可选包含工具结果）检索会话，范围可以是全部会话、选定工作区或单个会话。查询在大小写与兼容形式折叠后匹配任意子串，因此词的片段、数字、版本号、路径、标识符、CJK 文本与 emoji 都能匹配。结果按相关度排序、分批返回，并附带高亮摘要。索引位于独立、可随时重建的 SQLite 数据库中。它通过 `ctx.sessionPersistence` 读取会话，因而适用于所有持久化后端，包括默认的 JSONL 存储与 SQLite。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在会话持久化服务旁挂载提供方。它通过 `ctx.sessionPersistence` 读取已存储的会话，并在本进程的活跃会话追加事件时读取这些事件。只有需要覆盖默认缓存时才设置 `indexPath`。

没有持久化服务时，`capabilities().enabled` 为 `false`，查询以 `SESSION_SEARCH_SOURCE_UNAVAILABLE` 失败。

### 最小配置

```yaml
- name: '@deepseek-ai/dsh-session-search-sqlite'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `indexPath` | 按存储分配缓存 | 固定索引文件或 `:memory:` |
| `indexThinking` | `true` | 索引助手推理（reasoning），使 `thinking` 可检索 |
| `indexToolResults` | `false` | 索引工具结果文本，使 `tool-result` 可检索 |
| `maxToolCallBytes` / `maxToolResultBytes` | `1048576` / `4096` | 每次调用的工具调用参数（tool-call arguments）或每个工具结果文本保留的 UTF-8 字节数；`0` 表示全部保留 |
| `maxMessageBytes` | `1048576` | 每条提示、回复或推理文本保留的 UTF-8 字节数；`0` 表示全部保留 |
| `defaultFields` | title、prompt、response、thinking、tool-call | 查询未指定字段时检索的字段 |
| `weights` | title 4、prompt 3、response 2、toolCall 1.5、thinking 1、toolResult 0.5 | 各字段中匹配的相对权重 |
| `defaultLimit` / `maxLimit` | `20` / `100` | 每次查询的命中数 |
| `refreshIntervalMs` | `86400000` | 启动后由查询触发兜底全量存储对账的最短毫秒间隔 |
| `activeSearchRefreshMs` | `5000` | 搜索活跃使用期间触发可中止后台对账的更短最短毫秒间隔（`0` 表示禁用） |
| `buildSessions` | `2` | 每次更新分片读取的会话数，之后让出给查询与后台冷却 |
| `buildSliceMs` | `50` | 每个分片的索引时间达到该毫秒数后停止，且至少索引一个事件；更长的会话在后续分片中继续 |
| `queryWaitMs` | `250` | 查询等待索引的毫秒数，超过后就用已索引的部分作答 |
| `backgroundPauseMs` | `5` | 后台索引分片之间的最短暂停毫秒数 |
| `warmupCooldownMultiplier` / `maxWarmupPauseMs` | `3` / `2000` | 预热分片休息倍率与上限毫秒数，用于限制后台 CPU 占空比 |
| `warmupDelayMs` | `5000` | 启动后延迟多少毫秒再开始预热索引 |
| `warmup` | `true` | 启动后在后台建立索引，而不等待首次查询 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-session-search-sqlite)列出全部字段，包括摘要长度与候选上限。默认索引位于 `<DSH 主目录>/cache/session-search/`，文件名取决于持久化存储、文本提取设置与折叠版本。持久化提供方没有稳定的存储标识时，使用实例私有的内存索引。只有配置兼容的提供方才能共用显式指定的索引文件；更改该文件的设置前，须先关闭这些提供方。

### 编写查询

- 空白分隔各个词，所有词必须以任意顺序出现在同一段文本中。
- 引号内的片段是一个可包含空格的词；未闭合的引号一直延续到查询末尾。
- 词可以匹配单词内部的任意位置：`edle-1973` 能找到 `rare-needle-19739`，`0.2.3` 能找到 `v0.2.3-alpha.4`，`好世界` 能找到 `你好世界`。
- 大小写与兼容形式会被折叠：`STRASSE` 能找到 `Straße`，`api` 能找到 `ＡＰＩ`，`σίσυφος` 能找到 `ΣΊΣΥΦΟΣ`。
- 变音符号仍然有效：`cafe` 找不到 `café`，`istanbul` 找不到 `İstanbul`。
- 连续空白按一个空格比较，其他标点按字面匹配：`prerelease` 找不到 `pre-release`。

磁盘索引只保存在本机。默认缓存标识变化时，不会删除旧文件。每个文件保存会话文本的可搜索副本，较长的文本采用 Zstandard 压缩。要移除副本和倒排表，先关闭使用这些文件的所有提供方，再删除文件。下次搜索会重建当前索引。

-----

<a id="understand-the-implementation"></a>
## 理解实现

提供方在建立索引时统计已知会话和待处理修订。读取失败的修订在发生变化前不会再次进入后台队列，也可通过指定会话的读取直接重试。续查不会触发活跃搜索的短间隔对账。

<details>
<summary>实现内部机制——点击展开</summary>

**文档。** 事件的每个可检索字段在 `docs` 中占一行，保存该事件的所有者、序号、时间、字段与存储文本：经 NFC 规范化并把连续空白合并为一个空格的文本，UTF-8 达到 2 KB 时存为 Zstandard 帧。`prompt` 保存来源类型为 `user` 的 `user/message` 文本；harness 以用户消息形式注入的上下文、请求头与流分片不会被索引。标题是没有倒排项的文档；`titles` 为每个会话指向最新的一条。`sessions` 保存头部信息，`paths` 为每个会话列出它包含哪些文档所有者，以及每段历史的结束序号（该序号本身不包含在内），因此分叉会话共享继承的文档，而看不到父会话在分叉之后的事件。

**折叠与倒排。** 匹配比较的是折叠后的文本：每个码位独立经过 NFKC 与完整大小写折叠，因此文本的子串折叠后仍是折叠文本的子串，摘要也能把折叠后的匹配映射回存储文本的偏移。`docs_fts` 保存折叠文本的 trigram 倒排（`detail=none`、无内容）；`cjk_fts` 保存每对相邻的汉字、假名或谚文字符，以及每段连续字符的最后一个字符。

**SQL 与扫描开销。** 固定语句和查询模板位于 `resources/sql/`。提供方按连接缓存固定语句，用参数绑定请求值，仅在模板中填入选定的倒排表和生成的筛选条件。列举会核对所有会话的修订，但只对有变化的日志排序。每次更新除处理建索引队列中的一批日志外，还核对最多 `buildSessions` 个收到通知的会话。使用倒排表的查询每页只对候选项排序一次，然后分批核验。常见词仍可能需要读取大量倒排项，日志变化时也可能需要解码整个历史前缀。

**查询。** 三个及以上码位的词对其最多 24 个 trigram 取 AND 来选出候选；只由一到两个字符的 CJK 词组成的查询使用 `cjk_fts`；其他短查询按 `candidateWindow` 分窗口、从最新开始扫描存储文本。每个候选都在其存储文本的折叠形式上校验并统计出现次数；文本的每个码位都折叠为其小写时，折叠形式就是原生小写。通过校验的匹配，各词按查询顺序相邻出现（相邻词之间至多隔三个非单词字符）时得分最高，按这段连续匹配覆盖查询的比例计分；其次是每个词都在各自最佳出现处构成完整单词；再次是所有词落在一小段文本内。出现次数越多得分略高，文本越长得分越低，完整短语的长度惩罚减半；结果再乘以字段权重。连续匹配与最短覆盖段只分析每个词的前 64 次出现；每批用该会话截至此时已校验的最佳匹配作为摘录，同分时选择较新的匹配。摘录从最长的相邻词连续匹配处、或包含全部词的最短一段处向前最多保留四分之一长度，因此更早的零散出现不会把它挤出摘录。后续窗口不替换已发出的摘录。跨会话检索把最新的 `candidateLimit` 个候选放在一起排序；匹配的会话不超过结果上限时，会继续校验更早的候选，总数最多 `candidateDepth` 段文本。`hasMore` 表示在结果上限之外还找到了其他匹配的会话。每个 `matches` 批次内的会话按相关度从高到低排列。短查询扫描把每个窗口新找到的会话作为一批发送，因此后到的批次可能包含排名高于先前已发送会话的会话；`search()` 保持到达顺序。

**建立顺序。** 建立索引从最新的会话开始，按节流分片推进，每次更新处理一片。每个分片最多读取 `buildSessions` 个会话，索引其已存储事件所用的时间达到 `buildSliceMs` 毫秒后即停止；每个事件之后检查一次时间，且至少索引一个事件。更长的会话保留已读取的日志，在下一个分片中先于任何更早的会话继续，直到最后一个事件也建立索引之前都算作尚未索引。单会话查询，或索引缺少其较早事件的活跃会话，会一次性索引剩余部分，每个事务约 `buildSliceMs` 毫秒，事务之间让出给其他工作。由于上限按时间计算，一个包含大量无可搜索文本事件（如轮次、步骤和用量事件）的会话仍只需少数分片。在同一台机器上，一个包含 4,920 个事件、回复约 27 KB 的会话每个分片最多占用事件循环 60 ms，而在单个事务中索引时为 0.66 秒。解码日志与索引其第一个分片在不同的事件循环轮次中运行。启动预热在首次分片前等待 `warmupDelayMs`，并在分片之间按不低于 `backgroundPauseMs` 且不低于分片耗时乘以 `warmupCooldownMultiplier`（上限 `maxWarmupPauseMs`）的时间休息，使冷建立只占用单个 CPU 核心的一小部分。查询立即推进一片，最多等待 `queryWaitMs`，然后用已有的部分作答，并在 `done` 帧上报告 `complete: false`，后台分片随后按 `backgroundPauseMs` 间隔继续运行。单会话查询先索引它点名的会话中索引缺少的事件，包括索引上次读取该会话之后存储的事件。只有当该会话仍有事件暂时无法索引时（例如持久化尚未写入的实时事件），它才报告 `complete: false`。中止查询的 `signal` 会以 `SESSION_SEARCH_ABORTED` 拒绝该查询，等待索引期间也是如此；索引本身继续为其他查询运行，关闭服务时会等待它结束。

**同步。** 首次打开时对账一次已存储的会话；进程内的新建会话（含带初始历史的分叉与聊天导入）、追加事件、释放，以及直接持久化写入、迁移或删除，均通过 `session/created`、`session/event`、`session/disposed` 与 `session-persistence/flush` 按单点 `stat` 与增量追加同步。全量列举绝不在空闲定时器上运行：在搜索活跃使用期间，超过 `activeSearchRefreshMs` 的查询会在后台启动可中止的 `list({ signal })`（在途期间报告 `complete: false`，使流式调用方在进程外变更完成索引后自动重查，并在服务关闭时立即中止）；其余情况下以 `refreshIntervalMs` 作为兜底间隔。列举运行期间到达的单点读取与通知优先于其较早的快照，因此列举既不会遗忘期间读取的会话，也不会把期间删除的会话加入队列。会话变化后，只有会话头、继承边界和可搜索事件的前缀指纹仍吻合时，才复用已落盘的前缀。提供方索引后续事件，并用存储历史替换尚未确认落盘的实时事件。分叉共享已验证的父会话前缀，或自行索引继承的历史。删除父会话不会删掉分叉仍在使用的历史。读取失败或实时事件有缺口时，即使后台已空闲，索引也不完整。索引事务失败后，无需修改会话即可重试。

本进程的实时事件缓冲到查询时写入，空白新建会话在首条事件到达前不访问存储。事件不连续或缓冲超过 `maxLiveBufferEvents` 个可搜索事件时，从持久化补读。释放会话时丢弃其缓冲，并在下一次更新时排队执行单点 `stat` 对账。多个实例共用索引时，实例标识与进程号用来识别其他进程尚未落盘的实时事件。

**文件大小。** 索引文件使用增量自动整理（incremental auto-vacuum）。检查点之后，SQLite 把 WAL 截断到 4 MiB；每写入 256 页（4 MiB）自动执行一次检查点，因此除单个大事务外，WAL 保持在该大小附近。当一次更新没有剩余写入、且空闲页同时达到 256 页和文件的二十分之一时（例如会话被删除或从存储中消失之后），提供方把 256 个空闲页归还给文件系统，在 Apple Silicon 上约需 16 ms；剩余空闲页仍足够多时，再安排一个节流分片继续。因此批量删除会分多次短暂整理逐步缩小文件，不需要重写整个文件，较少的空闲页保留下来供复用。

| 源文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、配置、生命周期与流式查询 |
| [`src/database.ts`](src/database.ts) | 索引归属校验与 schema |
| [`src/writer.ts`](src/writer.ts) | 会话、路径、文档、倒排与标题 |
| [`src/source-persistence.ts`](src/source-persistence.ts) | 列出会话、只读句柄与实时事件 |
| [`src/searcher.ts`](src/searcher.ts) | 候选、校验、排序与摘要 |
| [`src/match.ts`](src/match.ts) | 查询词、trigram 表达式、得分与摘要 |
| [`src/text.ts`](src/text.ts) | 折叠、存储文本编码与 CJK 字符组 |
| [`src/query-plan.ts`](src/query-plan.ts) | 请求校验与会话过滤条件 |
| [`src/extract.ts`](src/extract.ts) | 从事件载荷提取字段 |

在同一台机器上、索引为最新时实测：包含 3,315 个会话日志（压缩后 2.8 GB）的 JSONL 根目录在 178 秒内建成 666 MB 的索引，读取其中最大的日志时内存峰值为 1.96 GB。罕见词与 CJK 词在 2–20 ms 内返回，常见词 25–60 ms，两个常见词组合约 110 ms。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [会话搜索子系统参考](../../../docs/subsystems/session-search.zh.md)——请求与结果类型。
- [独立会话搜索架构决策](../../../.agents/notes/implemented/architecture/2026-12-08-standalone-session-search-service.zh.md)——为何搜索保留自己的索引。
- [JSONL 会话持久化](../../session/session-persistence-jsonl/README.zh.md)与 [SQLite 会话持久化](../../session/session-persistence-sqlite/README.zh.md)——提供方通过持久化服务读取的两种后端。

-----

<a id="model-experience"></a>
## Model Experience

无；提供方只响应 Host 调用方，不注册任何面向模型的内容。

#### KV Cache 影响

无；索引与查询不改变模型请求。

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

当前提供方存在以下限制：

- **建立期间的部分结果**——查询用目前已建立的部分作答并报告 `complete: false`；需要覆盖全部会话的调用方应再次查询，直到其报告 `true`。
- **跨主机共用索引**——已索引实时事件的进程按本机进程号检查是否仍在运行。位于不同主机或不同 PID 命名空间、共用同一索引文件的进程，可能在持久化写入之前丢弃彼此的实时事件，直到下一次读取该会话；崩溃进程从未持久化的事件，在其进程号被其他进程重用期间会一直保留。
- **读取时的内存**——提供方整段读取每个发生变化的会话，并在分片索引某个会话期间一直保留它，直到最后一个分片，因此建立索引期间会在这段时间内于内存中保留最大的会话。
- **跨进程的新鲜度**——其他进程写入的会话在下一次列出后出现在跨会话查询中：搜索活跃使用期间约在查询后 `activeSearchRefreshMs` 内，其余情况最迟在查询请求之后的 `refreshIntervalMs` 内。
- **跨重启的修订号**——索引跳过修订号与已索引修订号相同的已存储会话。JSONL 的修订号来自文件元数据，因此被替换的文件会重新读取。SQLite 的修订号是头 Segment 和事件数，因此数据库文件被替换（例如从备份恢复）后，若某个会话回到已索引的事件数但事件不同，它在下一次变化之前保留旧文本。
- **候选上限**——出现在超过 `candidateLimit` 段文本中的词只对其中最新的部分排序，一次检索最多校验 `candidateDepth` 段文本；非 CJK 短查询最多扫描最新的 `candidateDepth` 段文本。早于该上限的匹配不会被找到，`hasMore` 也不会报告它。
- **变音符号与上下文**——变音符号不会被折叠掉，土耳其语带点大写字母 `İ` 折叠为 `i` 加组合点。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
