---
kind: upgrade-guide
description: "消息反馈操作现在需要活跃 Session；冷反馈写入、冷读取、feedback/committed 事件与冷遥测上传均已移除。"
---

# 通过活跃 Session 列出、评分和撤回消息反馈

[English](guide.md) | 中文

## 变更

`messageFeedback/put` 与 `messageFeedback/delete` 过去在没有 Agent 运行时直接写入 Session 已存储的日志。每次实质的冷写入都会发出 `feedback/committed`，OTel 后端将其作为已提交快照上传。`messageFeedback/list` 直接从已存储数据作答，不激活任何对象。

这三项操作现在都会在触碰日志前，把请求里的 `sessionId` 解析为活跃 Session。该解析由 Host 自行完成，而不经过 Typert 的 `session` 查找——后者绑定 Agent，按设计会拒绝子会话：已挂载的 Session 直接返回，因此运行中或挂起但可续接的子会话既可读也可评分；其余 id 由 Session 控制器恢复。wire 请求仍然携带 `sessionId`，因此调用方签名不变。`list` 只读取已解析活跃 Session 的投影状态，因此列出已存储 Session 的反馈会恢复该 Session，并让它常驻直到 Host 退出。`feedback/committed`、冷反馈写入与冷读取均已移除，只有活跃的权威 `feedback/message-put` 或 `feedback/message-delete` 追加才授权 OpenTelemetry 捕获；已存储的反馈本身绝不会被上传。投影缓存不再是消息反馈的依赖。

这会影响发出或监听 `feedback/committed` 的代码、挂载 `dsh-message-feedback` 但缺少 `sessionProjections` 或 Session 控制器的 Host profile，以及依赖冷反馈上传的遥测接收方。

## 迁移

1. 请求继续携带 `sessionId`：`remote.messageFeedback.put({ sessionId, messageId, rating, ifVersion })`、`delete({ sessionId, messageId, ifVersion })` 与 `list({ sessionId })` 保持上一版本的签名，直接调用 Host 的代码也继续传入请求对象。`list` 没有新增业务失败；无法解析的 Session id 会让调用 reject。
2. 凡是 Remote 反馈操作需要触达已存储 Session 的地方，都挂载 `@deepseek-ai/dsh-api-session-controller` 及其持久化栈。没有该控制器时只能访问已挂载到运行中 Host 的 Session，子会话也仅在其 Agent 存活时可访问。
3. 停止发出或监听 `feedback/committed`，并移除任何直接向存储写入 `feedback/message-put` 或 `feedback/message-delete` 的代码。改用 `messageFeedback/put`、`delete` 与 `list`；它们会先解析 Session。挂载 `sessionProjections`，因为反馈状态是一个 Session 投影；本服务不再需要投影缓存。
4. 把三项操作的解析失败都当作调用被 reject，而不是业务结果：处理 `session/not-found`、子会话 Agent 已结束时的 `session/agent-busy`、`session/writer-held`，以及恢复失败时的 `gateway/internal`。`target-not-found`、`version-conflict`、`note-blank` 与 `note-too-large` 仍是 put/delete 的业务失败。被恢复的 Session 会常驻，直到 Host 退出。
5. 确认方式：对已存储 Session 中已定稿的 assistant 消息打开反馈界面，`messageFeedback/list` 会恢复该 Session，并返回从权威日志折叠出的反馈条目。随后评分或撤回都通过活跃 Session 成功执行；Host 再次重启后列出反馈会再次恢复 Session 并返回相同条目。遥测采集端只会收到来自活跃反馈追加的记录。
