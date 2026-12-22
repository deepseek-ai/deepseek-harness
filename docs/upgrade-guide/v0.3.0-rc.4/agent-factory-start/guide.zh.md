---
kind: upgrade-guide
description: "Agent 工厂须实现 start。把导入或 fork 的 Session 数据交给 createFromData，用 resume 恢复已存储的 Session。"
---

# 用统一的工厂方法启动 Agent

[English](guide.md) | 中文

## 变更

已发布的 `@deepseek-ai/dsh-agent` 包用 `AgentFactory.start(ownerCtx, request)` 取代工厂的 `createAgent`、`createFromData` 和 `resume` 三个方法。注册表仍提供三个方法，均返回由调用方持有的 `AgentHandle`。`ctx.agents.create()` 允许省略 ID 并启动空白 Session。`ctx.agents.createFromData(data)` 接收新建、导入或 fork 得到的可写数据，并发出 `startup` 通知。只有 `ctx.agents.resume({ resumeSessionId })` 会重新打开已存储的 Session 并发出 `resume` 通知。

插件若向 `create` 传入非空 `seed`、大于零的 `inheritedEventCount`、`parentSource` 或 `meta.isSeeded: true`，注册表会在调用工厂前抛出错误码为 `AGENT_INVALID_OPTIONS` 的 `HarnessError`。向 `createFromData` 传入 `mode: 'restore'` 时，注册表会尝试关闭数据，再抛出同一错误。运行时仍接受空历史、零个继承事件、`meta.isSeeded: false` 和旧选项 `mode: 'create'`。已有 Session 日志无需转换。

当 `sessionData.create`、`fork` 或 `sessionData.open(id, { mode: 'write', signal })` 仍在等待写句柄时取消，数据服务会停止等待，并关闭之后才返回的写句柄。写句柄关闭前，同一 ID 可能仍被占用。已提交的历史仍然保留。

## 迁移

1. 若注册了工厂，请实现 `start(ownerCtx, request: AgentStartRequest)`，并按 `request.kind` 分支处理。`'create'` 和 `'resume'` 都使用 `request.sessionId`。仅 `'create'` 接受 `request.meta`。在 `'data'` 分支中，工厂一经调用就接管 `request.data`。
2. 工厂创建或打开数据时，将调用方取消、所有者释放和工厂卸载合并为一个信号，传给数据服务。失败或拆除时关闭写句柄。
3. 导入历史时，等待 `ctx.sessionData.create(sessionId, meta, { seed, signal })` 返回。fork 时，等待 `parent.session.readonlyView().fork(childId, { at, meta, signal })` 返回。将取得的数据直接传给 `ctx.agents.createFromData(data, { agentOptions, setup, signal })`，并等待调用结束。若不再调用该方法，请自行关闭数据。
4. 将 `CreateAgentFromDataOptions` 替换为 `AgentStartOptions`。删除 `mode`。`createFromData` 的第二个参数可省略。原来先以可写方式打开数据再传入 `mode: 'restore'` 的调用，改用 `await ctx.agents.resume({ resumeSessionId, agentOptions, setup, signal })`。
5. 若自行实现 `SessionDataService.open` 的写入模式，请在访问存储前调用 `signal?.throwIfAborted()`，并用 `this.waitForWriter(id, pending, signal)` 回收迟到的写句柄。基类已为 `create` 处理这两步。
6. 对插件执行类型检查。启动新建或导入的 Session，核对历史和 `startup` 通知。释放句柄后，用持久化的 ID 恢复会话并核对 `resume` 通知。
