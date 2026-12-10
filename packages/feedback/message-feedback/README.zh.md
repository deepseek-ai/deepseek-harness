---
description: "在权威 Session 日志中保存已完成 assistant 消息的评分、分类与备注。"
kind: "package-reference"
---

# @deepseek-ai/dsh-message-feedback

[English](README.md) | 中文

## 概述

本服务为已完成的 assistant 消息记录好评、差评、固定反馈分类表中的可选分类，以及可选的原样备注。每次创建、编辑和删除都由权威 Session 日志保存。三个操作都先把 wire 上的 `sessionId` 解析为活跃 Session：已挂载的 Session 直接返回，因此运行中的子会话也可评分，普通已存储的 Session 会被恢复。反馈仅写入日志，不进入模型历史。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

将 `dsh-message-feedback` 与 `sessions`、`sessionProjections` 一起挂载。提供 Remote 调用的组合还需要 Session 控制器及其持久化栈来配置 `session` 查找。Web 组合提供浏览器消费方，并将备注上限设为 8192 字节。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxNoteBytes` | 必填 | 单条可选备注的 UTF-8 字节上限，必须为大于零的安全整数。 |

提交的备注必须包含非空白字符，且不超过配置的字节上限。空白备注返回 `note-blank`；过长备注返回 `note-too-large`。通过校验的文本会完整保留，包括首尾空白。省略备注会清除它。备注校验先于 Session 解析，因此无效备注不会加载任何 Session。提交的分类必须是[固定反馈分类](../command-feedback/README.zh.md#the-web-feedback-dialog)之一；Remote schema 拒绝其他值，省略分类会清除它。

### 读取与修改反馈

| 操作 | 请求 | 成功 | 业务失败 |
|---|---|---|---|
| `list` | Session id | 按创建顺序返回当前条目 | 无 |
| `put` | Session id、消息、评分、可选备注、可选分类、预期版本 | 当前条目 | 目标不存在、版本冲突、备注无效 |
| `delete` | Session id、消息、预期版本 | 条目不存在 | 版本冲突 |

创建时传入 `ifVersion: null`；编辑或删除时使用返回的版本。陈旧修改返回 `version-conflict` 及当前条目。每次实质 put 都生成新 token，并保留原始创建时间。重复已存评分、备注与分类的 put 是无变化操作：返回相同条目，不追加事件。删除不存在的条目始终成功，不受所传版本影响，也不追加事件。重新创建已删除条目会产生新的创建时间和排序位置。

`put`、`delete` 与 `list` 在请求中携带 Session id 并自行解析，不再经过 Typert 的 `session` 查找——该查找绑定 Agent，按设计会拒绝子会话。已挂载的 Session 直接返回，包括运行中或挂起但可续接的子会话；其余 id 交给 [Session 控制器](../../api/session-controller/README.zh.md)，由它恢复普通的已存储 Session。Agent 已结束的子会话无法解析，会以该控制器的 `session/agent-busy` reject；其余错误码为未知 id 的 `session/not-found`、Session 被其他 owner 写入时的 `session/writer-held`，以及恢复失败时的 `gateway/internal`。解析失败会让调用 reject，而不是返回反馈业务失败。被激活的 Session 会常驻，直到 Host 退出。`list` 读取已解析活跃 Session 的投影状态，没有冷存储路径。

目标必须是由 append 来源事件产生的非空 assistant 消息。用户消息、空 assistant 占位及 replacement 来源消息返回 `target-not-found`。反馈跨重启保留；fork 即使继承了包含父会话反馈的前缀，初始时也没有自有反馈。

<a id="understand-the-implementation"></a>
## 理解实现

### 权威日志与持久性

`feedback/message-put` 保存所属 Session id 及完整条目，包括版本和时间戳。`feedback/message-delete` 保存所属 Session 和消息 id。当前状态从这些事件推导，忽略属于其他 Session 的事件。持久化 payload 在使用前经过校验。不存在第二个反馈存储。

`put`、`delete` 与 `list` 针对为该次调用解析出的活跃 Session 执行。`put` 与 `delete` 通过 `Session.append` 追加，并等待 `sessions.flush`；没有监听器参与时调用失败，监听器失败时异常传播。持久性由注册的 `session/flush` 监听器契约保证：服务既不打开持久化句柄，也不回读存储事件核对结果。普通已存储的 Session 在该解析过程中由 Session 控制器恢复；服务从不读取或写入冷 Session 的持久化存储，也不自行折叠事件。`list` 返回已解析活跃 Session 的最终投影状态。每次被接受的变更都是活跃 Session 上的普通 `session/event`。

每个 Session 的队列在同一服务实例内串行化操作。销毁时停止接收操作并排空已接收操作，然后释放服务。持久化故障会 reject，而非变成业务失败。flush 失败不会回滚已接受的事件；调用方可以读取并使用其版本重试。成功的无变化修改也会 flush 当前前缀。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Remote 服务、payload 校验与活跃 Session 持久性检查 |
| [`src/message-feedback-projection.ts`](src/message-feedback-projection.ts) | 包内私有 `messageFeedback` Session 投影：生效条目与可评分 assistant 消息 id 的纯 `init`/`apply` 折叠 |
| [`src/types.ts`](src/types.ts) | 请求、结果和 Session 事件声明；仅类型 |

各自的 API 见[反馈子系统](../../../docs/subsystems/feedback.zh.md)、[Session 持久化](../../../docs/subsystems/persistence.zh.md)和[浏览器消费方](../../client/ui-message-feedback/README.zh.md)。

<a id="model-experience"></a>
## 模型体验

### 消息反馈

#### 模型看到什么

无。`feedback/message-put` 和 `feedback/message-delete` 不携带 surface 位置、工具、提示词段落或模型可见上下文。日志导出与投递策略由相应消费方负责。

#### Token 影响

为零。评分、备注和服务结果不进入模型请求。

#### KV Cache 影响

相互独立。反馈不改变模型请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅日志具有权威性：**不读取或迁移现有 `message_feedback` 伴随数据。这些文件保持不变，但其反馈无法通过本服务访问。
- **删除保留历史：**delete 移除当前反馈，不会从仅追加日志中清除更早的评分或备注；它不是隐私擦除操作。
- **活跃 Session 解析：**`put`、`delete` 与 `list` 自行解析 wire 上的 id：已挂载的 Session 直接返回，其余 id 交给 `ctx.sessionController`，组合可以省略这个可选服务，此时只能访问已挂载的 Session。Agent 已结束的子会话无法解析，因而不可评分。被恢复的 Session 会常驻直到 Host 退出。`session/flush` 监听器若正常返回却未实际持久化 Session，服务不会察觉。
- **受信任调用方：**请求不包含经过认证的 actor 或审计身份。部署方必须保护 Host 网关。
- **遥测导出：**对于所有用户和提供方，包括 `deepseek-official`，随附 OTel 后端在 `FEEDBACK_ONLY` 模式下仅在追加到活跃 Session 的新的自身显式文本反馈、评分、备注或分类编辑、撤回后释放完整权威日志前缀。前缀包含上下文和原样备注；后续记录等待下一次反馈，已存储的反馈绝不授权捕获，`DISABLED` 阻止捕获。部署方负责脱敏；见 [OTel 导出策略](../../session/session-telemetry-otel/README.zh.md)。
- **投影成本：**生效条目与可评分 assistant 消息 id 是服务启动时注册的 `messageFeedback` Session 投影的 host-only 状态。注册表对每个已提交事件只折叠一次；`put` 以该状态校验目标，`put`、`delete` 与 `list` 从中读取既有条目，服务内不扫描日志。该投影不进入客户端快照或 Session summary，也没有缓存或冷读路径。
- **保留量：**`maxNoteBytes` 只限制单条备注，不限制日志总大小或变更次数。

<a id="dev-note"></a>
### 开发备注

[包测试](tests/message-feedback.spec.ts)覆盖当前状态与持久历史语义；[Loader 组合](tests/loader-composition.spec.ts)验证跨重启的 JSONL 持久性。
