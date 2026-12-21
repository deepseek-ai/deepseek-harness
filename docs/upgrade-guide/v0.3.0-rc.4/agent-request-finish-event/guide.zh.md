---
kind: upgrade-guide
description: "监听 agent/request-error 的插件需改为监听 agent/request-finish，并在处理前检查结束原因。"
---

# `agent/request-finish` 取代 `agent/request-error`

[English](guide.md) | 中文

## 变更

agent loop 在每次模型请求尝试结束后派发一个 waterfall 事件 `agent/request-finish`，不论结束原因。只在尝试失败时运行的 `agent/request-error` 已移除，`@deepseek-ai/dsh-agent` 的 `RequestErrorAction` 类型也一并移除。监听 `agent/request-error` 的插件和运行时扩展受影响：它们的监听器不再被调用。

payload 字段 `failure` 改为 `reason: FinishReason`。失败尝试的 `reason.kind` 为 `error` 或 `aborted`，并带有 `reason.failure`。payload 字段 `provider` 改为 `config: LlmCallConfig`，即这次请求的调用配置。动作类型为 `RequestFinishAction`：`{ kind: 'retry' }` 和 `undefined` 的含义不变。返回 `{ kind: 'retry' }` 会丢弃并重发任何一次尝试，包括没有失败的尝试。payload 新增 `discardAttempt()`，它立即把这次尝试写入日志，随后 loop 重发该尝试。

## 迁移

1. 把事件改名为 `agent/request-finish`，把类型改名为 `RequestFinishAction`。
2. 对监听器不处理的结束原因返回 `next()`，再从 `reason.failure` 读取失败信息：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type {} from '@deepseek-ai/dsh-agent'

   export function apply(ctx: Context): void {
     ctx.on('agent/request-finish', async ({ reason }, next) => {
       if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
       if (reason.failure.code !== 'RATE_LIMIT') return next()
       return { kind: 'retry' }
     })
   }
   ```

   没有这项检查就返回 `{ kind: 'retry' }` 的监听器会不停地重发成功的请求。
3. 监听器原来读取 `provider` 的地方改为读取 `config.provider`。
4. 运行一个请求失败的轮次，确认恢复逻辑运行。运行一个成功的轮次，确认它只发送一次请求。
