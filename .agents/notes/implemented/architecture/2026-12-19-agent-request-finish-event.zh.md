# Agent Note: 每次结束的模型请求尝试都走同一个 loop 事件

Status: implemented

[English](2026-12-19-agent-request-finish-event.md) | 中文

## 问题

agent loop 只在模型请求尝试失败时才把它交给插件：`agent/request-error` 只对 `error` 和 `aborted` 两种结束原因运行。其他结束原因的尝试会在插件能够处理之前追加为 `assistant/message`，而已追加的消息无法从 surface 上撤回。

需要丢弃这类尝试的插件没有可用的 loop 事件。上下文压缩就有这个需要：回复在输出上限处被截断（`max-tokens`）时，如果缩小上下文能让模型把话说完，这条回复就值得丢弃。它唯一的办法是包装 `llm/stream` waterfall，把结束分片替换成一次失败。这样每个流分片都要经过该插件，日志里还会记下一次提供方并未报告的失败。

## 决策

loop 对每次结束的尝试派发一次 waterfall 事件 `agent/request-finish`，payload 带有该尝试的 `reason: FinishReason`。`agent/request-error` 和 `RequestErrorAction` 不再存在；动作类型为 `RequestFinishAction = { kind: 'retry'; beforeResend?: () => Promise<void> } | undefined`。契约见[核心子系统页面](../../../../docs/subsystems/core.zh.md#interception-decisions)。

- **失败的尝试在派发之前写入日志**，记为 `assistant/attempt`。默认动作让该步骤以这次失败结束。
- **其他尝试在派发之后写入日志**：默认记为 `assistant/message`；监听器返回 `{ kind: 'retry' }` 时记为 `assistant/attempt`，随后 loop 重发该步骤的请求。
- **重试可以带一段在尝试写入日志之后运行的工作。** 动作带 `beforeResend` 时，loop 先把被丢弃的尝试写入日志，等待该回调，再重发请求；回调 reject 则轮次失败。
- **监听器把自己不处理的情况委派下去。** `dsh-llm-retry` 和 `dsh-compaction-image-offload` 只处理失败；`dsh-compaction-basic` 处理失败，也处理在 loop 调低的输出上限处以 `max-tokens` 结束的尝试。三者对其他结束原因都调用 `next()`。
- **尚未写入日志的尝试仍然会被结算。** 监听器运行期间轮次被取消时，loop 把该尝试的文本与推理保留为一条中断的 `assistant/message`，与流式输出期间取消的处理相同。监听器抛出时，loop 把该尝试记为 `assistant/attempt`，轮次以该错误失败。
- **payload 描述这次尝试。** 它带有请求的调用配置（`config`）、适配器收到的输出上限（`maxTokens`）、它在 `agent/assistant-stream` 帧中的 id（`attemptId`）、适配器报告的用量（`usage`），以及 loop 发出请求和读完其流的时刻（`startTime`、`endTime`）。Session 日志不记录发出时刻，被丢弃尝试的用量也只记录在该尝试的流中。

## 考虑过的替代方案

**保留 `agent/request-error`，再为其他结束原因增加一个事件。** 两个事件的动作类型相同，payload 只有一个字段不同。失败本身就是一种结束原因，`reason.kind` 已经能区分它，第二个事件名只是重复这一区分；对截断回复和上下文溢出做同样处理的插件还要注册两次。

**包装 `llm/stream`，把结束分片替换成失败。** 这样插件会看到每个请求的每个分片，Session 日志会记下一次提供方并未报告的失败，`LlmFailure` 还需要一个字段来标记被替换的结束。

**在 `agent/turn-stopping` 里处理。** 该事件在回复追加为 `assistant/message` 之后运行。监听器只能向轮次里再 steer 一条消息：被截断的回复仍留在上下文里，轮次的结束原因仍是 `max-tokens`。

**在监听器里先改动 Session，再返回 `retry`。** 对未失败的尝试，监听器在该尝试写入日志之前运行，所以在那里做的压缩在日志里排在该尝试之前，而该尝试的请求是在压缩之前构造的。从日志推导的回放脚本、用结算之前的事件重建每个请求、上下文压力采样都按顺序读日志，会把该尝试当成压缩之后发出的请求。

**在派发之前写入每一次尝试。** loop 就得在监听器做出决定之前选定 `assistant/message` 或 `assistant/attempt`，而已追加的消息无法撤回。

## 影响

- 每个监听器在处理前都要检查 `reason.kind`。无条件返回 `{ kind: 'retry' }` 的监听器会不停地重发成功的请求；迁移方法见[升级指南](../../../../docs/upgrade-guide/v0.3.0-rc.4/agent-request-finish-event/guide.zh.md)。
- 监听器对未失败尝试所做的工作发生在该尝试写入日志之前，此时客户端仍在显示它的实时流。重试会以 `assistant/attempt` 结算结束这条流，客户端据此移除该尝试的实时行。
- 每次模型请求多经过一次 waterfall 派发。
- 插件无需包装 `llm/stream` 就能丢弃并重发任何一次已结束的尝试。
