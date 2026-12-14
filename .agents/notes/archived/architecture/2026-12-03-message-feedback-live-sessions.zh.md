# Agent Note: 消息反馈只通过活跃 Session 记录与读取

Status: implemented
Archived: 2026-12-13

[English](2026-12-03-message-feedback-live-sessions.md) | 中文

## 问题

[权威反馈日志决策](2026-09-05-canonical-feedback-log.zh.md)把 Session 日志确立为消息反馈的唯一权威来源。它最初的写入路径还允许反馈服务直接修改已存储的 Session：冷写入持有持久化句柄、自行分配序号与时间戳、追加、flush，并广播 `feedback/committed`，让 [OTel 决策](2026-09-05-nonofficial-feedback-otel.zh.md)能从借用的日志前缀重建一个 detached Session。冷 `list` 则打开日志并用私有扫描再折叠一遍。

这一设计让反馈无需唤醒 Agent 即可记录，也让 `list` 无需激活 Session 即可作答。但它同时在 `Session.append` 与 `sessions.flush` 之外造出第二套变更生命周期，在 Session 投影之外造出第二套折叠规则，并让 live 变更反复扫描完整日志。评审后期用读取投影缓存替代了冷扫描，但在此投影出现之前存储的 Session 没有对应的缓存行，因此这些 Session 的已有评分会在冷 `list` 中持续不可见，直到之后的检查点写入该 key。此时对不可见条目用 `ifVersion: null` 重新评分，即使投影里已有权威条目，也会得到 `version-conflict`。

## 决策

- **由唯一一个 host-only 投影拥有派生状态。** 包内私有的 `messageFeedback` Session 投影（`stateVersion: 1`）保存 `{ owner, items, targets }`。`apply` 把被接受的、非空的 append-origin `assistant/message` 记为可评分目标，原位替换或追加属于本 Session 的 `feedback/message-put` 条目，并移除 `feedback/message-delete` 条目。无关事件与其他 owner 保持同一状态引用。注册表对每个已提交事件只折叠一次。条目与目标都不进入客户端投影快照或 Session 摘要。
- **三项操作各自解析活跃 Session。** `messageFeedback/put`、`delete` 与 `list` 携带 wire 上的 `sessionId` 并在服务内解析：已挂载的 Session 直接返回，其余 id 交给可选的 Session 控制器，由它恢复普通的已存储 Session。该解析刻意绕开 Typert 的 `session` 查找，因为那个查找绑定 Agent 且拒绝子会话；因此只要子会话的 Agent 存活，它的日志既可读也可评分。对已存储 Session 打开反馈界面会恢复该 Session，并让它常驻直到 Host 退出。无法解析的 Session 会以 Session 控制器的错误码被拒绝，而不是返回反馈业务失败。
- **`list` 只返回投影已计算的状态。** 它读取 `stateOf(session).items`。服务从不读取缓存行、header 元数据或存储事件，也从不自行折叠事件。已有评分不会被迁移或重写：恢复后的 Session 投影折叠权威日志时，`list` 会立即返回它们。wire 结果仍只有成功一种形态：服务无法解析的 Session 会让调用 reject，因此不存在 `MessageFeedbackSessionNotFound` 业务结果。
- **写入使用 live 持久化路径。** `put` 与 `delete` 通过 `Session.append` 追加，并等待 `sessions.flush`。没有监听器参与的 flush 会让调用失败；监听器错误原样传播。服务不会重新打开存储核对写入，因为这种读取既无法让不落盘的监听器变得持久，也会要求业务代码读取存储内部。持久性由监听器契约承担。flush 失败可能留下可观测的内存条目以供重试。
- **版本与目标规则不变。** `ifVersion: null` 要求条目不存在；非 null 版本必须匹配当前条目；陈旧 token 一律冲突，即使请求值与当前值相等。同版本同值的无变更操作不追加事件，但仍等待持久化。可评分目标是由投影记录的被接受的 append-origin assistant 消息。
- **`feedback/committed` 已移除。** 只有追加到活跃 Session 的、自身新的权威反馈事件才通过 `session/event` 授权 OTel 捕获。加载 `list` 或恢复 Session 不会上传任何内容。

[权威日志决策](2026-09-05-canonical-feedback-log.zh.md)仍拥有日志权威性、事件身份、fork 隔离、投递与命令确认。[OTel 决策](2026-09-05-nonofficial-feedback-otel.zh.md)仍拥有仅显式反馈授权捕获的规则；其冷快照分支由本决策取代。

## 考虑过的替代方案

**在 live 写入之外保留冷写入。** 这能保留离线记录能力，但事件排序与持久化仍有两个 owner。若只为 live 写入保留 `feedback/committed`，就必须对已经 live 的日志再伪造一份 `SessionInspection` 快照。

**保留基于投影缓存或日志读取的冷 `list`。** 只读缓存的冷路径只能提供本投影写出的行，因此升级前的 Session 在之后的检查点到来前持续未命中，并且会悄悄落后于持久日志。打开日志会重新引入第二套折叠与第二套可见性规则。要求解析出活跃 Session 能从权威日志算出唯一答案；接受的代价是激活。

**在 `ifVersion: null` 时覆盖，或对跨陈旧版本的同值请求做幂等。** 一旦 `list` 返回当前条目与版本，放宽版本校验所依赖的“条目不可见”前提就消失了。直接覆盖会让创建变成盲替换并削弱 ABA 保护；因此保持严格版本校验。

**保留追加后的存储回读。** 读取最后一条事件只能证明存储当时的瞬时内容。它无法发现之后未能持久化的监听器，还会把服务耦合到持久化句柄。因此改以 flush 监听器契约作为显式持久性边界。

## 后果

- 已存储的反馈保留在权威日志中；Session 一旦 live，`list` 就能看到它。首次列出或评分已存储 Session 时会执行这次恢复。只有在组合能够恢复 Session 的环境中才能离线查看与记录反馈，且每个被恢复的 Session 都会占用 Host 资源直到退出。
- 持久化的可信性转移给 `session/flush` 监听器：正常返回却未实际持久化的监听器会被接受而不会被察觉。失败会被报告，包括没有监听器参与。
- 遥测失去了从未经 live 追加的反馈的冷上传能力。`list` 或恢复不会回填历史反馈；只有新的显式反馈才授权日志前缀，而该前缀仍可能包含更早的权威上下文。需要历史遥测的部署必须另行导出。
- [消息反馈测试](../../../../packages/feedback/message-feedback/tests/message-feedback.spec.ts)覆盖 live 与恢复后 Session 的读取、缺失查找、严格版本、fork 隔离与 flush 故障；[投影测试](../../../../packages/feedback/message-feedback/tests/projection.spec.ts)覆盖折叠；[OTel 测试](../../../../packages/session/session-telemetry-otel/tests/otel.spec.ts)覆盖仅 live 捕获。[升级指南](../../../../docs/upgrade-guide/v0.2.3-alpha.3/message-feedback-live-sessions/guide.zh.md)记录调用方可见的迁移。
