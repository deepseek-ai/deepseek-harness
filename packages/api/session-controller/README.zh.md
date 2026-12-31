---
description: "Host 与 Client 会话控制：创建、恢复、提示、跟随历史并投影实时会话状态。"
kind: "package-reference"
---
# Session Controller

[English](README.md) | 中文

桌面端和 Web 交互遵循[产品采集策略](../../client/product-analytics/README.zh.md)。

## 概述

`@deepseek-ai/dsh-api-session-controller` 拥有 Host 的 `ctx.sessionController` 服务，以及生成的 Client `session` 和 `skills` Remote namespace。它提供 Session 生命周期与历史、人工后台任务终止和用户可调用 skill（技能）发现。当 Client 需要按 Session 寻址的操作时，请通过 API Gateway 使用它。Agent（智能体）范围的文件引用由 [`dsh-file-reference`](../../context/file-reference/README.zh.md) 提供。

## 目录

- [使用本包](#use-this-package)
- [Client 引用](#client-references)
- [会话媒体引用](#session-media-references)
- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

fork 保留包含截点的 `atSeq` 请求字段，并默认选择已完成轮次的截点。`session.fork` 运行 Host fork，即 `ctx.sessionController.forkSession(sessionId, plan)`，其他 Host API 域在进程内调用它：它在不恢复来源的情况下观察来源，调用 `plan` 选择截点、子 header 字段与 setup 钩子，向 `data.fork(childId, { at, meta, signal })` 传入控制器卸载时触发的取消信号，等待它返回，再用与其他激活路径相同的 Agent 选项将子数据交给 `ctx.agents.createFromData(child, { agentOptions, setup })`。[Session 子系统页](../../../docs/subsystems/session.zh.md#host-fork)定义了截点种类与钩子。子会话 log 依次包含截至截点的父事件、子会话的标记和修复事件。截点是已存储事件：冷观察的 `persistedEventCount` 同时限定默认截点和显式 `atSeq`，因此冷读取在内存中追加的中断轮次结束事件既不会被选为截点，也不会被继承，存储共享的父前缀正好截至截点。后端在共享或复制父会话的已存储前缀之前先排空父写者；父会话已存储历史短于截点时不会创建子会话。创建参数见 [fork 升级指南](../../../docs/upgrade-guide/v0.2.2-rc.3/session-fork-source/guide.zh.md)。

提示重试按首次已提交入队记录中的请求标识去重，消息被领取或删除后仍然有效。异步附件准备结束后再次检查，因此并发重试只接受一条输入。接受确认入队，不代表执行或完成。

控制器通过可选服务方法 `agentPresets.presetForSession(session)` 读取 Session 已记录的预设。null 结果表示未记录预设；服务缺席表示控制器无法获知预设身份。

历史页与 follow opening 快照为每个持久 Session 事件携带一条 `{ type: 'event', event: SessionWireEvent }` record。Client 把每条已接受 record 保留为一个持久 `SessionEventLikeEntry`；Assistant token 边界保留在 `assistant/message` 或 `assistant/attempt` 的紧凑流内。工具参数、结果内容、失败信息和 `tool/result.data.meta` 原样通过；控制器不解析工具定义、不运行展示转换器，也不附加 UI 数据。

Client journal 在发布 follow 快照、live entry 或历史页之前验证当前 Session 事件 envelope。它复用浏览器安全的 Session validator，检查必需的 surface marker、精确的 replacement endpoint、更早且唯一的 source seq、内嵌 Assistant 提供方元数据、request header 可选字段的省略规则以及工具错误一致性。无效 record 直接失败，不删除字段或归一化；范围成员与来源存在性仍由 Host 的持久日志检查。

每个 endpoint 都声明自己的激活策略。对冷 Session，列表只读取持久化 header 与 projection cache row，绝不调用逐 Session stat 或打开冷 Session body。已接入 Session 从其内存日志生成摘要。当前格式 cache identity 可以提供全部列表 hint；生命周期匹配的 predecessor cache 只能提供版本兼容的 title，作为可能过时的展示事实，绝不能作为权威 fold seed。搜索、历史页、日志跟随、以及 skill 发现可以在不激活 Agent 的情况下检查 persistence。取消要求 live 状态；queue 变更、模型、重命名、prompt 和文件引用操作可以解析或恢复普通 Session。提示词会在解析 Agent 或追加 Session 事件前，拒绝既没有非空白文本也没有附件的 content；queue edit 只接受非空文本 content。prompt 准入从注入的 [`fileUploads`](../../client/file-upload/README.zh.md) Host 服务取得不透明凭证，在把完整有序内容列表交给 `ctx.attachments` 前解析每个属于同一 Agent 的凭证。凭证指向一个暂存文件或一张暂存图片；图片凭证与编码图片一样要经过图片输入检查。`requestId` 已进入 queue 或日志时，prompt 重试直接返回原来的接受结果，不会重复插入消息。只有 create 与 fork 会直接创建新 Agent。该服务把同一套感知 preset 的恢复策略和由 `origin: 'subagent'` 确定的 subagent ownership fence 同时用于自身方法，以及其他 Remote namespace 使用的 Typert Agent 与 Session lookup。Queue 变更只有一个狭窄例外：当前 projection identity 为 continuable 且来自自身非 seed suffix 的在线 child，可以在两个 inbox 目标上使用普通 Edit、Remove、QueueDock Steer 与 `resumeQueue` action。`resumeQueue` 会唤醒空闲普通 Session 或在线 continuable child，按原顺序消费已有待处理 inbox 输入而不插入新消息；已在运行或 inbox 为空时幂等返回。One-shot、缺失、未知、损坏、仅含 seed identity 或冷 child 继续被拒绝，且不会恢复。skill 目录优先使用已有 live Agent 的有效工作目录与限定范围内的注册表。冷态列表使用投影中的当前目录，依次回退到记录的起始目录与配置的默认目录。它保留 preset 常驻 scope，不会激活 Agent。`session.projections` 正常读取准确基线，包括当前格式的冷日志，返回 `kind: sequenced`。只有需要迁移时才返回不带 `asOfSeq` 的 `kind: migration-required` 提示，缺少的键保持缺席。Session 不存在时返回 null。Fork 调用者可设置 `allowMigration: false`，在源历史需要迁移时收到 `session/migration-required`；省略则保持自动迁移。Client 通过 `projectionsBySession` 暴露共享值和显式读取状态，由领域选择自身的 key。Session 列表摘要携带 `agentAvailable`，通过已有摘要与状态事件更新，与持久化 projection 相互独立。有序读取与实时 projection 帧使用相同的序号排序规则；缓存读取只补充提示，不替换有序值。

`session/searchStream` 默认最多返回 20 条命中。`expanded: true` 请求重新排序的前 100 条命中，不按偏移量分页。两者均受提供方上限、归档筛选和访问权限约束。`seen` 排除已返回的命中，同时保留归档筛选。

每个 Remote 端点都受访问控制：principal 不是 owner 的 Peer 只有在本次调用访问的每个资源上，该 principal kind 在 [`dsh-api-remote-access`](../remote-access/README.zh.md) 中的 policy 都有某个 binding 授予列出该 action 的 role 时，才能调用该端点。控制器注入 `remoteAccess`，并经 `typert.resources` 为 `session` 资源种类登记默认 resolver。它读取具名 `sessionId` 参数，否则读取第一个对象参数的 `sessionId` 或 `address`；无关字符串参数不指明 Session。对象同时包含 `sessionId` 和 `address` 时无效，即使两者指向同一 Session。`session/events`、`session/observeEvent` 与 `session/follow` 使用该 resolver：对普通 Session 地址读 `address.sessionId`，对 subagent 地址读 `address.childSessionId`；父会话的访问权是否覆盖其子会话由 policy 决定。`session/projections`、`session/observeProjections`、`session/state`、`session/observeState` 与 `session/wait` 从 `request.sessionId` 读取会话资源，因此每次调用与订阅都只点名它可读的会话。`session/list`、`session/searchStream` 与 `session/control` 不读取资源，其调用访问 `global` 资源，需要 `global` role；对非 owner 调用方，`session/list` 只返回其 Session 被 `ctx.remoteAccess.allows()` 按同一 action 允许的行，`session/searchStream` 只返回这类 Session 的命中，`session/control` 也只返回这类 Session 的 baseline projection 与 projection 帧，因此该 action 也要列在 `session` role 中；owner 的结果不过滤。`session/prompt` 在其 Remote 方法内构造持久的 `user-rpc` 消息 source，且只为非 owner 调用方记录经 `principalOf(this.ctx.invocation)` 读取的 `principal`；不带 `principal` 的 source 属于 owner。

`events` 从一个持久切点读取一页时间正序的记录，返回记录、`hasMore` 和包含末项的 `cursor`；省略 `throughSeq` 时选取观察到的日志末尾。`events`、`observeEvent` 和 `follow` 接收 Address，投影和状态操作接收 Session ID。分页读取与 Follow 开场会校验传入的 Address。纯 `observeEvent` 和 `observeProjections` 订阅既不获取 Observation，也不确认实体存在：其 `ready` 帧不携带快照游标。

列表行在状态可用时携带 `formatStatus`，Client 无需请求其投影即可识别需要迁移的 Session。

Host 仅在配置的工作时间片耗尽时，于完整条目之间让出事件循环；剩余工作较少时直接返回，不强制让出。每行及每次让出之后检查请求取消，取消时拒绝返回部分结果。每行同步计算；列表不承诺跨 Session 的统一快照。已经进入冷态队列的 Session 若在让出期间接入，仍返回缓存行：Client 对进行中请求的变更重放会纠正其可用性，带序号的投影会覆盖缓存提示。已接入 Session 的摘要通过[`sessionQuery.getListMetadata`](../../session-query/session-query/README.zh.md#session-list-metadata)读取是否为空和最后一次提示词的最近活动时间，其投影提示携带通过 `snapshot` 计算的每个摘要 key。已接入 Session 的首次摘要在其完整内存日志上计算这些投影，之后的摘要增量推进；这次计算在单行的同步工作内进行，`listWorkSliceMs` 无法切分它。

Client 列表行和驻留 Session 使用当前 `sessionListMetadata` 投影纠正过期的空白会话提示；最近活动时间取摘要时间戳与投影中最后一次用户提示词时间的较晚值。当 SessionManager 在列表行到达前创建实例时，会使用已保留的该 Session 元数据对账空白状态。因此，即使旧列表响应仍将已有对话标为空白，新会话操作也不会复用已经打开过的对话。

`session.create` 返回一个用于新对话的 Session，响应指明实际使用的 Session。请求指明的 `sessionId` 在满足以下条件时被复用：仍为空白（尚未开始任何轮次）、属于请求的目录、是请求的工作区中未归档的成员，且未被其他写者占用；活动 Session 原地复用，持久化 Session 被恢复并持续持有其写锁。被复用的 Session 运行请求的 `agentPreset`，请求未指明时运行配置的默认 preset：不解析它记录的 preset，变更在 Agent 发布前记录为 `agent-preset/selected`。指明的 Session 若已开始、不满足工作区归属，或被其他写者占用，则保持不变，改为新建 Session。没有对应已存储 Session 的 `sessionId` 成为新 Session 的标识。指明其他目录中的 Session 返回 `session/conflict`，指明由 subagent 路由拥有的 Session 返回 `session/agent-busy`；这两项检查先于 preset 解析。记录目录的符号链接写法指向同一目录。指明同一标识的创建请求按到达顺序执行，preset 解析也包含在内，每个响应报告其自身请求完成时该 Session 运行的 preset。`session.list` 根据缓存元数据列出持久化空白会话，不打开冷日志正文。

Client 列表刷新保留未变化的行对象，并在顺序和值均相同时复用条目数组。每行的 `retainedBy` 包含正数的本地引用来源计数，Host 元数据刷新不能覆盖它们。缓存成员检查使用每次刷新构建的 ID 集合，因此对账成本随当前列表和保留缓存的规模线性增长。 Host 摘要更新会替换运行状态与 Agent 可用性；本地 create/fork 响应只补充已有行缺失的元数据。普通 Session 被移除后，仅在目录仍有子项时保留其投影 store。

后台 job 的名册行与观测流属于 [`dsh-api-job-controller`](../job-controller/README.zh.md)；控制流只承载投影。

投影读取独立于其值保留加载与失败状态。重连会取消上一连接的读取，并重新加载已请求的投影；实时成员更新通过 control stream 到达。父 Agent 可用性来自 Host 摘要，在收到对应摘要或成功的列表 baseline 前保持未知。地址查找直接解析投影中的子项，不会选择它们或创建 scope。

已受理的提示词与已观察到的运行，会使客户端展示转换跨列表刷新、重连及 Session 对象替换保留。Manager 按 Session id 保留这些观察；它们不证明持久历史已经产生。草稿、投影存储和侧边栏展示规则保留原有行为。

Client 适配器提供 `SessionEventStream`，即绑定到一个普通 Session 或 direct subagent address 的 Gateway `RemoteJournalStream`。它在读取首个 page 前打开 follow，只发布连续的 `replace`、`prepend`、`append` 与 `assistant-stream` 变更，并通过 tail page 修复重连或 seq 缺口。向后分页有两个动词：`loadOlder()` 拉一页按轮次开头对齐的历史，而 `loadThrough(seq)`——轮次跳转加载器——按轮次开头对齐页面循环拉取直到窗口覆盖目标 seq，重复调用会下调共享目标，遇到无进展的页即停止，忙碌状态复用同一个 `loadingOlder` 快照位。Web 适配器显式选择接收无 cursor 的 Assistant frame（`assistantStream: true`）：每个 opening 在携带首屏 `projections` 基线的同时携带活跃 attempt 的 `startedAfterSeq`、`nextIndex` 与紧凑 stream，每个 stream member 都成为排在持久 cursor 之间的 Client-only `assistant/live-chunk` 条目。Host 会随该 baseline 捕获 follower 本地到达序号，并抑制该 cut 及之前的 buffered frame；replacement Agent 可以从 revision 一重新开始。活跃 opening 之后到达的持久 `assistant/message` 或 `assistant/attempt` 只有在其 seq 晚于 `startedAfterSeq` 且轮次与步骤匹配时才会保持暂存；匹配的 end type、seq 与 index 会发布持久条目。成功消息的瞬态 row 保留到所属 `step/end`，让待派发工具的身份持续可用；失败或中断的 settlement 立即移除对应 row，同一步骤中更早的 retry 仍然保留。已知 attempt 的 revision、密集 index 或 settlement 缺口会重新打开 follow；若 controller 错过 start，则忽略 unknown-attempt frame，并正常发布其持久 settlement。Abandoned end 会发布不含持久条目的 settlement delta，使瞬态 row 立即退出。持久缺口修复 page 不携带 Assistant baseline，因此 held notification 会重新打开 follow 一次，以取得配对的 page 与 baseline。每条历史 record 只覆盖自身的事件 seq。业务、persistence 或无法恢复的连续性错误会终止 stream，只有物理载体断开才触发自动恢复。`SessionControlStream` 是 Gateway `RemoteSnapshotStream`；每代都以完整的进程本地 baseline 开始，重连时替换 projection 状态而不会把瞬态值当作 durable event。每次 Host generation 就绪时，同步的 Client 订阅会先清除保留的投影值及其水位，再刷新查询并重新打开 control stream，其中也包括 control baseline 中没有列出的 Session。首次 control stream 会等待 generation 就绪，确保其 opening 值不会先于旧状态清理到达。上一代尚未完成的 list 响应无法重新发布这些值。同一 generation 内，延迟到达的 control baseline 不能覆盖或清除较新的 sequenced 值，无论它们来自活 Session 的 list block、history page 还是 frame；冷 Session 从 projection cache 看出来的 cached list block 则不论水位都让位于建连 Session 的 baseline。持久 `inbox` 与 `admitting` 投影通过与其他投影相同的冷读取和重连路径传输待处理队列、准入中批次与最近结算条目。Client Agent 上下文提供独立 [`fileUpload`](../../client/file-upload/README.zh.md) 服务使用的身份；Session 对象提供生命周期、prompt、queue 与历史操作，不提供文件传输。

Session 对象还持有纯客户端收件箱展示对账函数，将本地提交（`session.beginSubmission`）、Host `inbox`（`next-turn`、`next-step`）与 `admitting`（`admitting`、`settled`）投影以及 `session/follow` 中的持久 `user/message` 事件统一对账为 `SessionSnapshot.inbox`（`InboxDisplay`：`queue`、`admitting`、`steering`、`latestLocalChat`、`steeringId`、`hasUnsettled`）。本地提交只有在 Host 接收后才进入 `SessionSnapshot.inbox`，以 `prompt` 回执（`{ accepted: true, admitted?: true }`）、Host `inbox` 或 `admitting` 行、已提交结算记录或持久 `user/message` 中先到者为准；新会话从空白进入 engaging 也发生在同一次接收。`queue` 依次列出 Host `next-turn` 行与未被直接准入且尚未进入 Host `inbox` 的已接收本地 `'queued'` 回显（进入 `inbox['next-turn']` 即同步退休）；`admitting` 列出直接准入的本地回显，并保留已被领取的 Host `admitting` 行（及匹配的本地回显）直至持久 `user/message` 到达；`steering` 列出 Host 用户 `next-step` 行及尚未进入 Host `inbox` 的已接收本地 `'steering'` 回显。带标识的失败、放弃与 `admitting.settled` 中的 `canceled` 立即退休未入档回显，销毁时将剩余未结算提交按 failed 退休。接收触发一次 `onAccept`；每次退休同步且恰好触发一次 `onRetire`，在事件流追加之前完成持久附件引用交接，避免渲染闪烁。回显仅存于 Client 内存；刷新与重连完全从持久事件和投影重建。


正常在线时，进入 `admitting` 或 `'steering'` 的回显在接受、领取与已提交结算期间留在 Chat，直到持久 `user/message` 到达；若 Host 将未入档的回显退回 `inbox['next-turn']`（Stop 或 `preStep()` 失败），Session 按 observed 将其退休并交由 QueueDock 展示，而 `canceled` 结算则按 failed 退休。其他排队消息照常显示。新的 follow 基线会保留仍处于 `inbox['next-step']` 或 `admitting.admitting` 的本地回显，将已离开当前 Host 投影的既有投影回显（以及重连基线中位于 `next-turn` 的回显）按 observed 撤去并使用已接受的附件引用完成结算，同时继续保留尚未确认接收的提交。其余待处理、准入中或已结算的行由 Host 数据（`inbox['next-turn']`、`inbox['next-step']`、`admitting.admitting` 与 `admitting.settled`）呈现；撤去回显只确认接收，不代表执行或失败。

面向用户调用的 `skills/list` 元数据包含胜出提供方可选的指令文件 `path`。输入框可据此预览文件，无需加载每个 skill 的正文或激活冷态 Agent。

Fork 将 `atSeq` 选定的含边界事件前缀（包括开放轮次内的截点）复制到不记录来源的独立 Session。请求不接受 `origin`；侧边对话通过 `sidechat.fork` 创建，其子会话把来源记录为 `parentSession`。列表缩进仅适用于 subagent 来源的行，side 子会话和保留父 ID 的历史普通 fork 都不缩进。工作区绑定及可选标题递增使用本次操作选定的源会话；递增时会跳过其他由 Host 列出的标题已使用的编号。子会话在合成的 fork 结果和结束事件之前记录继承标记。省略 `atSeq` 时选择最近已存储的已结束轮次及其独立尾部，在下一轮次或排队输入之前停止；不存在或未存储的事件以 `session/fork-unavailable` 拒绝。因此，最后一轮因崩溃中断、此后未以写入方式打开过的已存储 Session，默认在前一轮处 fork；该轮是唯一一轮时请求被拒绝。聊天操作选择已结束轮次。

恢复会话时若已有写句柄占用，返回 `session/writer-held`，并携带会话 id；其他恢复失败仍返回 `gateway/internal`。

`loadThrough(seq)` 在共享目标被覆盖或加载结束前私下保留较早页面，随后把成功取得的页面按顺序作为一次前插发布。历史加载期间实时事件仍然可见。后续页面失败时保留已成功取得的部分；历史窗口被替换时丢弃被替换窗口的暂存页面。普通 `loadOlder()` 准备并消费 Host 选取的一页；传入 `{ deferConsumption: true }` 时保留这一页，直到 `consumeOlder()` 同步发布。暂存页阻止重复普通请求，但不阻止实时事件。`historyLoadStatus` 区分 `idle`、`loading`、`pendingConsumption` 和 `error`；`loadingOlder` 从 `loading` 派生，包含 Turn 跳转。失败和无进展页面允许明确重试，不伪装成历史耗尽。`historyWasPartial` 在客户端 Session 生命周期内记住可见窗口曾不完整，重连保留，但不持久化呈现状态。

Client 的首次 `follow`、重连首屏与 `loadOlder()` 至少请求 50 条以 append 方式追加的 `user/message` 和 `assistant/message` 事件，并向前跨过至少两个 `turn/start`，其中包含已加载窗口开头尚未补齐的轮次。Host 在首次同时满足两个下限的轮次开头停止；若先达到 500 条计数消息或历史已耗尽，则立即返回。Steering 不增加轮次分界。区间内的其他事件随页返回，但不计入消息预算。分页和 follow 请求可选的 `turnWindow` 在 `maxMessages` 上限内指定这两个下限。`loadThrough()` 复用相同规则，仅将每页消息数下限设为 200；500 条上限不限制整次跳转。不带 `turnWindow` 的请求保留按消息对齐的分页方式。

队列编辑仅允许用非空文本替换待处理内容。

`session.attachment` 接收 `{ sessionId, attachment: ImageAttachmentRef }`，并把完整引用交给 `AttachmentStore.readImage()`，不读取或遍历 Session 历史。Client 通过 `session.readAttachment(ref)` 传入消息中的引用。连接身份认证和 Gateway 权限检查仍然适用；`sessionId` 为该接口的权限检查指定 Session 资源。授权通过后，处理函数不检查该 Session 是否存在，也不会仅因其不存在而返回 `session/not-found`。获准调用的身份可以读取同一存储中的任意图片，包括仅被其他 Session 引用或未被任何 Session 引用的图片。响应在把 ID、媒体类型、字节数、宽度和高度与存储字节校验后，保留传入的引用。响应原样返回调用方提供的可选字段 `name`、`originalDimensions` 和 `coordinateSpace`，不根据文件校验这些字段。对象缺失或无效时返回明确的附件失败。Client 的历史图片缓存按 Session 和附件 ID 保留一份结果与浏览器 URL。`readAttachment` 用 `base64ToBytes` 解码 base64 响应，返回由独立缓冲区支撑的 `Uint8Array<ArrayBuffer>`；[历史图片基准](../../../benchmarks/historical-image/README.zh.md)约束这次解码的耗时。

本控制器通过 `ctx.use` 组合 `ArchivedSessionGate`：在 Agent 注册表、Session store 与 Workspace 注册表就绪后加载，随控制器一起释放。它的 `agent/pre-step` 监听器会拒绝为已归档会话或其子代理子孙——沿可用的 Session header 读取，从不包括 fork——提出的步骤，因此迟到的唤醒投递会让该回合以 `blocked` 收口而不发出模型请求；取消归档即为整条血缘解除门禁。Subagent runtime 另行检查保留的创建祖先，覆盖中间创建者已离线的托管后代。已归档会话仍在跑的工作由各自的 owner 通过 Workspace 注册表的归档准入（[接缝](../../workspace/workspace/README.zh.md)）报告与停止：运行中的回合由 [Agent 注册表](../../core/agent/README.zh.md)负责，所属任务由[任务注册表接缝](../../jobs/jobs/README.zh.md)负责，子代理子孙由 [Subagent](../../subagent/subagent/README.zh.md) runtime 负责，提醒由 [Schedule](../../schedule/schedule/README.zh.md) 插件负责；本控制器自己不报告任何内容。

停止会话（无论归档还是[永久删除](../../workspace/workspace/README.zh.md#deleting-sessions)）会释放本控制器创建或恢复的 Agent；之后打开时会恢复它们。收到 `workspace/session-stop` 时，它先等待这些会话仍在进行的创建和恢复，然后 dispose 它们；任何失败都使监听器 reject，其他 Agent 照常 dispose。收到 `workspace/session-deleted` 时，它为每个已删除的会话发出一次 `api-session/removed`，客户端据此删除它的行和缓存的投影，即使这是释放时会保留的 durable subagent 行。

<a id="client-references"></a>
## Client 引用

`sessions.retain(target, { source, connection?, facets?, signal? })` 立即获取一个精确 Client generation 的引用，并启动其共享的首次历史打开。目标是已知 Session id 或持久的直接父子 subagent 地址；Host 在打开历史时校验显式地址。返回引用支持幂等的 `release()` 和 `Symbol.dispose`；其 `ready` Promise 跟随共享的 `Session.open()` 结果，并在该次尝试结算时解析为确切 binding，包括 Remote failure 以 `openState: 'error'` 表示的情况。仅当 `Session.open()` 拒绝、等待方取消或引用提前释放时，`ready` 才拒绝。取消一个等待方不会取消其他 owner 的打开。`sessions.using(target, options, operation)` 等待该次结算，持有引用直到回调结束，并传播被拒绝的就绪与回调失败。

引用保活本地会话数据、作用域 Context 和历史流，不保活 Host Agent。普通 Session 不因保留引用而添加目录行。已保留且具有明确直接父子地址的 subagent 即使尚未收到父目录，也会保留兜底行并通知列表读取方；这些行不加入 Host 列表成员集合。Fork 标题设置直接发送 rename 并应用返回的标题投影，不 retain 子会话，也不打开其历史。最后一个引用释放时，generation 先退出可访问映射，再执行清理；后续获取可以为同一 id 创建新 generation。`binding(id)` 和 `scope(id)` 只借用已有 generation。`retainInfo(id)` 独立于目录成员关系观察稳定的只读来源计数，不执行历史 I/O。消费方来源键可通过声明合并扩展；导航和完成确认属于 UI 消费方，不属于本控制器。每个引用都保活 Session 对象及其作用域。`connection` 默认为 `true`，同时保活 Session 自己的事件连接及其维持最新的事件窗口；没有引用保留连接时，Session 断开连接、清空窗口并保留发送回显等本地状态，下一个保留连接的引用按首次打开的流程重新连接。`connection: false` 的引用在 binding 建好时即就绪。`facets` 指明由 owner 声明、基于这些数据的计算，例如 `conversation`。连接仍在而最后一个子要素被释放时，Session 只让按 Turn 对齐的最后一页可见，更早的条目由其事件流留在内存里，读页时先从本地返回、不发请求，用完后再走 Host 分页。owner 通过声明合并扩展 `SessionRetainFacetMap`；只有值为 `true` 的键才被保留，该集合在引用生命周期内固定，`retainInfo(id)` 在 `retainedFacets` 中报告各子要素的正计数，在 `connectionCount` 中报告保留连接的引用数，为零时字段不存在。控制器只计数，不解释子要素含义或其依赖。模式未知的子代理地址允许读取历史，但仍校验直接父级的一致性；访问权单独按子 Session 检查。成功恢复 descriptor 后确定展示模式；失败只影响该子会话。控制请求仅携带目标 id，由 Host 检查是否支持继续执行。Client 快照仅保留子代理地址；是否能接收续接输入由运行时校验。

客户端插件通过 `ctx.sessions.binding(sessionId)?.session` 读取已持有的 Session，不会打开会话。持有 Session 的调用方用 `session.workingDirectory()` 解析本地路径。Session 组件用 `useProjection('workingDirectory')` 订阅目录，投影没有提供字符串时回退到 `useSession(s => s.cwd)` 读取的原始项目目录。原始项目目录来自该 Session 的列表行或 follow 首帧，已知的值不会因为之后的列表缺少它而丢失。两者都缺失时目录为 `undefined`。Host 移除 Session 时，客户端丢弃它的投影值；已持有的 Session 保留已有的投影订阅，Host 重新加入该 Session 后到达的值仍会通知这些订阅。

会话的 `agentPreset` 投影保留记录的 ID。安装[预设注册表](../../preset/agent-preset-registry/README.zh.md#use-this-package)后，`session.create` Remote 返回生效的 ID。若记录的是别名，两者可能不同。复用活动或已持久化的空白会话时，请求仍可按 ID 显式选择隐藏的预设。

选定 `@` 文件或文件夹时，`session.executionWorkingDirectory()` 优先使用远程执行主机的 `cwd`，否则回退到本地工作目录。需要主机标识和目录的 Session 组件可以读取 `useProjection('workingDirectoryHost')`。只有 Session ID 的调用方可通过 [Workspace 路径工具](../../util/workspace-path/README.zh.md) 从该 Session 的列表行读取本地目录，不必打开会话。

<a id="session-media-references"></a>
## 会话媒体引用

当 `connection`、`fs` 与 `attachments` 均被组合时，`SessionMediaReferences` 在鉴权 `connection.fetch` 通道上挂载 `GET|HEAD /api/file?path=<绝对路径>[&sessionId=<id>][&host=<hostId>][&v=<ver>]`。同时省略 `sessionId` 与 `host` 时通过 `ctx.fs` 读取普通文件，包括已注册工作区之外的临时路径。携带任一参数时必须提供非空的 `sessionId`（否则返回 400），经 `ctx.workspaceFiles.scopeOf` 解析会话作用域（Session 不存在返回 404），并以 `{ path, hostId }` 调用 `ctx.workspaceFiles.stat` 与 `ctx.workspaceFiles.readFileBytes` 读取。省略 `host` 表示本机。Session 未获授权的主机返回 403，因此远程 Session 的请求缺少 `host` 时不会读取本机文件。从执行主机读取时，`readFileBytes` 按执行主机的消息上限分块传输，每一块都固定到同一个文件版本。文件在传输前或传输中发生变化时，路由重新读取元数据：文件已删除返回 404，不再是普通文件返回 403，否则以 `private, no-store` 的 302 跳转到当前版本，旧版本的字节不会带上 immutable 缓存头。目录包含关系与 MIME 类别均不限制访问；`mime-types` 提供响应类型，未知扩展名使用 `application/octet-stream`。当元数据表明文件超限时，GET 和 HEAD 都会在重定向前拒绝请求。HEAD 只读取元数据，GET 在传输过程中也会检查字节上限。本机与远程文件均使用 `ctx.attachments.imageLimits.maxImageBytes`（通常为 50 MiB）；超过此上限返回 413。`v` 参数与文件当前版本不同（包括没有该参数）的请求，会收到 `private, no-store` 的 302，跳转到带 `path` 与当前 `v` 的同一路由，并保留请求中的 `sessionId` 与 `host`；版本化响应为 `private, max-age=31536000, immutable`，因此浏览器在文件变化前复用缓存内容，私有文件内容可能进入浏览器磁盘缓存。响应包含完整文件，忽略 Range，并携带 `nosniff` 与沙箱 CSP，使直接打开的 HTML/SVG 无法以 API 源身份执行脚本。客户端重写位于 `ui-chat`（`AssistantMarkdown`）；音视频文件响应已可用，Markdown 音视频播放器节点仍是独立工作。

GUI 模型选择要求确切提供方／模型对出现在可用目录中；不可用的选择以 `session/model-unavailable` 拒绝。提示词准入保留已保存的路由，不按目录可用性阻断发送，由请求执行报告凭据缺失或模型不可用。可用性变化不会替换模型或改写会话选择。

`selectModel` 成功返回表示会话模型选择已记录，不等待默认 profile 设置保存。循环注册该投影；变更从下一个步骤开始生效，已准备的步骤保留捕获的选择。默认设置在后台按提交顺序保存；保存失败会记录警告，并保留会话选择。尚未记录选择或请求的会话通过 `AgentOptions` 的动态访问器读取最近一次成功保存的默认值。显式选择即使与默认值相同也会记录。省略推理强度会清除显式强度，让每次请求使用适配器默认值。

-----

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---:|---|
| `listWorkSliceMs` | `16` | 列表工作时间片，单位为毫秒，取正整数；在完整条目之间检查 |
| `searchExpandedLimit` | `100` | `session/searchStream` 展开续查时单次请求的最大命中数 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-api-session-controller)是所有受支持字段及其 JSDoc 的完整来源。

-----

Blockquote 作为普通 prompt 文本传递，不携带 quote 元数据。本地提交回显与持久消息使用同一文本渲染规则；队列编辑替换 content，同时保留 prompt 关联信息。

空的 `prompt.content` 数组仅在普通 Session 空闲、最新失败符合继续条件且使用 queue 模式时请求新轮次。待消费的用户输入阻止准入，非唤醒的注入上下文保留。`conversationContinuation` 提供共用的六码手动策略，独立于提供方重试配置。输入遵循普通 inbox 和 Loop 准入，记录带 `source.kind: 'retry'` 的空 `user/message`；输入身份与调用方元数据用于去重和恢复。仅含空白的文本块仍无效。

<a id="model-experience"></a>
## 模型体验

无；任何模型可见效果都由被调用的 Agent 命令负责。

#### KV Cache 影响

无直接影响；模型请求仍由 Agent 和 LLM（大语言模型）包拥有。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 单个摘要、查询提供方自身的枚举、最终排序和响应序列化都可能超出列表时间片目标；它不是 Host 延迟的硬上限。
- 图片字节上限不校验解码后的尺寸或像素数。
- follow 恢复失败会对调用方可见，而不会无限重试。
- 浏览器原始字节上传使用一次不带断点续传偏移的流式 HTTP 请求；重试会从第零字节重新传输整个文件。
- Fork 标题递增会在 Host 规范化候选标题之前，先将其与客户端列表比较：同一来源的并发 Fork，或被 Host 按字节上限截断的标题，仍可能产生重复标题。
- 文件引用补全使用共享 Agent lookup，因此可能恢复冷 Session；`skills/list` 目录是不激活 Agent 的 skill 元数据读取路径。
- 受理/运行的展示记忆只存在于客户端内存，页面重载后即丢失。
- 该记忆不在 tab 之间共享：同一会话可能在一个 tab 中已转正，在另一个 tab 中仍显示为 `New Session`。


<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
