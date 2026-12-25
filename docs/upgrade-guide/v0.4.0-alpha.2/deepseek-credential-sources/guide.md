---
kind: upgrade-guide
description: "DeepSeekAccount loses resolveRequestCredential, openChatHistoryExport, and its three notification methods; the browser reads notifications from the accountNotifications namespace, which a new Host package serves."
---

# The DeepSeek account service stops sending Harness requests and releasing credentials directly

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-deepseek-account` registers the account sign-in with `ctx.deepseekAuth` and no longer releases it or sends Harness API requests for other plugins.

| Removed from `ctx.deepseekAccount` | Replacement |
|---|---|
| `resolveRequestCredential(url)` | `ctx.deepseekAuth.authorize({ accepts: ['account'], … })` |
| `openChatHistoryExport(client)` | `@deepseek-ai/dsh-deepseek-chat-import` sends the two export requests itself |
| `getNotifications`, `getNotificationContent`, `reportNotificationEvent` | The same methods on `ctx.deepseekAccountNotifications`, from `@deepseek-ai/dsh-deepseek-account-notifications` |

The types `AccountRequestCredential`, `ChatHistoryExportAccess`, `ChatHistoryExport`, and `ChatHistoryExportRequestOutcome` leave `@deepseek-ai/dsh-deepseek-account/types`. The `AccountNotification*` types move to `@deepseek-ai/dsh-deepseek-account-notifications/types`.

In the browser, the three notification methods move from the Remote namespace `account` to `accountNotifications`. Their names, arguments, and results are unchanged.

`ctx.deepseekAuth` gains `registerSource()`, the destination `{ deployment: 'harness', path }`, the request field `client`, and the event `deepseek-auth/sources-changed`. `@deepseek-ai/dsh-deepseek-chat-import` gains the setting `exportRequestTimeoutMs`.

A plugin is affected when it calls a removed method, imports a moved type, or stands in for the account service in tests by providing `deepseekAccount` with `resolveRequestCredential`. A composition is affected when it mounts `@deepseek-ai/dsh-client-ui-account-notifications` without the `web-app` bundle. Signed-in users and stored grants are not affected.

## Migration

1. Replace a `resolveRequestCredential` call with `authorize()`. For a Harness API, name the deployment and parse the response with the account package's parser:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import { parseAccountApiResponse } from '@deepseek-ai/dsh-deepseek-account/api-response'
   import type { DeepSeekAuthClient } from '@deepseek-ai/dsh-deepseek-auth'

   async function read(ctx: Context, client: DeepSeekAuthClient): Promise<unknown> {
     const authorization = await ctx.deepseekAuth.authorize({
       consumer: 'my-plugin', accepts: ['account'], destination: { deployment: 'harness', path: '/api/v0/things' }, client,
     })
     if (authorization === undefined) return undefined
     const signal = authorization.revoked ?? null
     const response = await fetch(authorization.endpoint, { redirect: 'error', headers: authorization.headers, signal })
     const answer = await parseAccountApiResponse(response)
     if (!answer.rejected) return answer.bizData
     await authorization.reject?.()
     return undefined
   }
   ```

2. In a composition that mounts the notification browser package by hand, add the Host row:

   ```yaml
   - id: deepseek-account-notifications
     name: '@deepseek-ai/dsh-deepseek-account-notifications'
   ```

3. In browser code, call `ctx.remote.accountNotifications` and inject `remote:accountNotifications`.
4. Import the notification types from `@deepseek-ai/dsh-deepseek-account-notifications/types`.
5. In tests, register a source instead of providing an account stand-in: `ctx.effect(() => ctx.deepseekAuth.registerSource({ kind: 'account', deployments: {}, resolve }))`.
6. A plugin that watched `internal/service` for `deepseekAccount` to refresh credential readiness listens to `deepseek-auth/sources-changed`.
7. Run your typecheck, sign in, and confirm that an account model request succeeds and that the notification card appears.
