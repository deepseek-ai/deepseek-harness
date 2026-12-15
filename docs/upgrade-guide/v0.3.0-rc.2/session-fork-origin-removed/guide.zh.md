---
kind: upgrade-guide
description: "`session.fork` 不再接受 `origin`；侧边对话通过 `sidechat.fork` 创建。"
---

# `session.fork` 不接受 `origin`

[English](guide.md) | 中文

## 变更

在 0.3.0-rc.2 中，`session.fork` Remote 方法接受 `origin: 'side'`。此时子会话记录 `origin: 'side'` 并把来源记录为 `parentSession`，但保留来源已排队的输入、todo 列表、plan 模式和目标。可选插件 `@deepseek-ai/dsh-client-ui-sidechat` 的 `sidechat.fork` 方法创建同一种子会话，并清除这四项。

下一个版本移除该字段：

- `SessionForkRequest` 没有 `origin` 成员；Gateway 会剥离未声明的 wire 字段，因此 `session.fork` 忽略 wire 上额外的 `origin` 字段并创建普通 Session。
- Client 的 `ctx.sessions.fork(opts)` 没有 `origin` 选项。
- `session.fork` 创建的每个子会话都是普通 Session：其 header 既没有 `origin` 也没有 `parentSession`。
- `sidechat.fork` 是唯一创建侧边对话的方法。它的请求与结果不变。

在进程内 fork Session 的 Host 插件可以调用 `ctx.sessionController.forkSession(sessionId, plan)`。两个方法运行的都是这个操作；[Session 子系统页](../../../subsystems/session.zh.md#host-fork)定义了它的 plan。

已有 Session 不受影响：已存储的侧边对话保留其 header，并像之前一样被列出。

## 迁移

1. 找出向 `session.fork` 发送 `origin` 的调用方，包括 `ctx.remote.session.fork({ ..., origin: 'side' })` 和 `ctx.sessions.fork({ ..., origin: 'side' })`。
2. 要创建侧边对话，安装 `@deepseek-ai/dsh-client-ui-sidechat` 并调用 `sidechat.fork({ sessionId })`。它切在来源最近的已存储事件处，因此去掉 `atSeq`；用 `titlePrefix` 设置初始标题。
3. 要创建普通 fork，删除 `origin` 字段，保留请求的其余部分。
4. 在需要侧边对话但不使用该插件 Client 部分的 Host 插件中，调用 `ctx.sessionController.forkSession` 并传入 `meta: { origin: 'side', parentSession: sessionId }`，在 plan 的 setup 钩子里清除你的功能不应继续的继承状态。
5. 确认结果：`session.fork` 创建的普通 Session 的 header 不带 `origin` 与 `parentSession`，通过 `sidechat.fork` 创建的子会话的 header 带有 `origin: 'side'` 并以来源作为 `parentSession`。
