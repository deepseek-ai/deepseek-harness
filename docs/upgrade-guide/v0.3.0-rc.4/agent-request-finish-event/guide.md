---
kind: upgrade-guide
description: "Plugins that listen to agent/request-error must listen to agent/request-finish and check the finish reason before they act."
---

# `agent/request-finish` replaces `agent/request-error`

English | [中文](guide.zh.md)

## Change

The agent loop dispatches one waterfall, `agent/request-finish`, after every model-request attempt, whatever its finish reason. `agent/request-error`, which ran only for failed attempts, is removed together with the `RequestErrorAction` type of `@deepseek-ai/dsh-agent`. Plugins and runtime extensions that listen to `agent/request-error` are affected: their listener is no longer called.

The payload field `failure` becomes `reason: FinishReason`. A failed attempt has `reason.kind` `error` or `aborted` and carries `reason.failure`. The payload field `provider` becomes `config: LlmCallConfig`, the call config of the request. The action type is `RequestFinishAction`: `{ kind: 'retry' }` and `undefined` keep their meaning. Returning `{ kind: 'retry' }` discards and resends any attempt, including one that did not fail. The payload gains `discardAttempt()`, which logs the attempt at once; the loop then resends it.

## Migration

1. Rename the event to `agent/request-finish` and the type to `RequestFinishAction`.
2. Return `next()` for every finish reason the listener does not handle, then read the failure from `reason.failure`:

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

   A listener that returns `{ kind: 'retry' }` without this check resends successful requests without end.
3. Read the provider from `config.provider` where the listener read `provider`.
4. Run a turn whose request fails and confirm that the recovery runs. Run a successful turn and confirm that it sends one request.
