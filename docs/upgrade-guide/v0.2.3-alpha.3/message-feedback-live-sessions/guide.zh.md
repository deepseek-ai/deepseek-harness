---
kind: upgrade-guide
description: "消息反馈操作现在需要活跃 Session；冷反馈写入、冷读取、feedback/committed 事件与冷遥测上传均已移除。"
---

# 通过活跃 Session 列出、评分和撤回消息反馈

[English](guide.md) | 中文

## 变更

`messageFeedback/put` 与 `messageFeedback/delete` 过去接收一个带 `sessionId` 的请求，在没有 Agent 运行时直接写入该 Session 已存储的日志。每次实质的冷写入都会发出 `feedback/committed`，OTel 后端将其作为已提交快照上传。`messageFeedback/list` 只接收原始 `sessionId`，直接从已存储日志或投影检查点作答，不激活任何对象。

这三项操作现在都把 Session 作为独立的第一个参数。Host 通过配置的 `session` 查找解析 wire 上的 `sessionId`，并在调用执行前恢复已存储的 Session；请求不再携带 `sessionId`，`MessageFeedbackListRequest` 已移除（生成客户端上为 `list(sessionId)`）。`list` 只读取已解析活跃 Session 的投影状态，因此列出已存储 Session 的反馈现在会恢复该 Session，并让它常驻直到 Host 退出。`feedback/committed`、冷反馈写入与冷读取均已移除，只有活跃的权威 `feedback/message-put` 或 `feedback/message-delete` 追加才授权 OpenTelemetry 捕获；已存储的反馈本身绝不会被上传。本地/Host 投影缓存不再是消息反馈的依赖。

这会影响调用这些操作的自定义 Remote 客户端、发出或监听 `feedback/committed` 的代码、挂载 `dsh-message-feedback` 但没有 `session` 查找解析器或 `sessionProjections` 的 Host profile，以及依赖冷反馈上传的遥测接收方。

## 迁移

1. 更新 Remote 调用方，把 Session id 单独传入：`remote.messageFeedback.put({ sessionId, messageId, rating, ifVersion })` 改为 `remote.messageFeedback.put(sessionId, { messageId, rating, ifVersion })`，`delete({ sessionId, messageId, ifVersion })` 改为 `delete(sessionId, { messageId, ifVersion })`，`list({ sessionId })` 改为 `list(sessionId)`。从 `@deepseek-ai/dsh-message-feedback/remote` 导出的生成客户端提供新签名；`MessageFeedbackPutRequest` 与 `MessageFeedbackDeleteRequest` 不再声明 `sessionId`，`MessageFeedbackListRequest` 已移除。
2. 凡是 Remote 反馈操作需要触达已存储 Session 的地方，都挂载 `@deepseek-ai/dsh-api-session-controller` 及其持久化栈；没有该解析器的 profile 只能访问已挂载到运行中 Host 的 Session。直接调用 Host 的代码现在把已解析的活跃 `Session` 对象传给 `put`、`delete` 与 `list`。
3. 停止发出或监听 `feedback/committed`，并移除任何直接向存储写入 `feedback/message-put` 或 `feedback/message-delete` 的代码。改用 `messageFeedback/put`、`delete` 与 `list`；它们会先解析或恢复 Session。挂载 `sessionProjections`，因为反馈状态是一个 Session 投影；本服务不再需要投影缓存。
4. 把三项操作的 Session 解析失败都当作调用被 reject，而不是业务结果：处理 `session/not-found`、子会话归属 Session 的 `session/agent-busy`、`session/writer-held`，恢复失败时为 `gateway/internal`。`target-not-found`、`version-conflict`、`note-blank` 与 `note-too-large` 仍是 put/delete 的业务失败；`list` 除传输层载体外没有业务失败。被恢复的 Session 会常驻，直到 Host 退出。
5. 确认方式：对已存储 Session 中已定稿的 assistant 消息打开反馈界面，`messageFeedback/list` 会恢复该 Session，并返回从权威日志折叠出的反馈条目。随后评分或撤回都通过活跃 Session 成功执行；Host 再次重启后列出反馈会再次恢复 Session 并返回相同条目。遥测采集端只会收到来自活跃反馈追加的记录。
