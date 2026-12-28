---
kind: upgrade-guide
description: "DeepSeekAccount loses resolveRequestCredential, openChatHistoryExport, and its three notification methods; the browser reads notifications from the accountNotifications namespace, which a new Host package serves."
---

# The DeepSeek account service stops sending Harness API requests for other plugins

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-deepseek-account` registers the account sign-in with `ctx.deepseekAuth` for the model API and no longer sends Harness API requests for other plugins.

| Removed from `ctx.deepseekAccount` | Replacement |
|---|---|
| `resolveRequestCredential(url)` | `ctx.deepseekAuth.authorize({ accepts: ['account'], … })` |
| `openChatHistoryExport(client)` | `@deepseek-ai/dsh-deepseek-chat-import` sends the two export requests itself |
| `getNotifications`, `getNotificationContent`, `reportNotificationEvent` | The same methods on `ctx.deepseekAccountNotifications`, from `@deepseek-ai/dsh-deepseek-account-notifications` |

The types `AccountRequestCredential`, `ChatHistoryExportAccess`, `ChatHistoryExport`, and `ChatHistoryExportRequestOutcome` leave `@deepseek-ai/dsh-deepseek-account/types`. The `AccountNotification*` types move to `@deepseek-ai/dsh-deepseek-account-notifications/types`.

In the browser, the three notification methods move from the Remote namespace `account` to `accountNotifications`. Their names, arguments, and results are unchanged.

`ctx.deepseekAuth` gains `registerSource()`, through which the account service supplies the sign-in, and the event `deepseek-auth/sources-changed`. `ctx.deepseekAccount` gains Host-only `authorize(domain, path, client)`, which authorizes a Harness API request that the calling plugin sends itself, and `parseApiResponse(response, signal?)`, which parses a response in the envelope `{ code, data: { biz_code, biz_data } }`. `@deepseek-ai/dsh-deepseek-chat-import` gains the setting `exportRequestTimeoutMs`.

A plugin is affected when it calls a removed method, imports a moved type, or stands in for the account service in tests by providing `deepseekAccount` with `resolveRequestCredential`. A composition is affected when it mounts `@deepseek-ai/dsh-client-ui-account-notifications` without the `web-app` bundle. Signed-in users and stored grants are not affected.

## Migration

1. Replace a `resolveRequestCredential(url)` call with `ctx.deepseekAuth.authorize()`. The authorization carries the same `headers`, `credentialHeaders`, `reject()`, and `revoked`:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { DeepSeekAuthorization } from '@deepseek-ai/dsh-deepseek-auth'

   async function accountCredential(ctx: Context): Promise<DeepSeekAuthorization | undefined> {
     return await ctx.deepseekAuth.authorize({
       consumer: 'my-plugin', accepts: ['account'], billing: 'account', destination: { path: '/v1/tools/search' },
     })
   }
   ```

2. In a composition that mounts the notification browser package by hand, add the Host row:

   ```yaml
   - id: deepseek-account-notifications
     name: '@deepseek-ai/dsh-deepseek-account-notifications'
   ```

3. In browser code, call `ctx.remote.accountNotifications` and inject `remote:accountNotifications`.
4. Import the notification types from `@deepseek-ai/dsh-deepseek-account-notifications/types`.
5. In tests, register a source instead of providing an account stand-in: `ctx.effect(() => ctx.deepseekAuth.registerSource({ kind: 'account', resolve }))`.
6. A plugin that watched `internal/service` for `deepseekAccount` to refresh credential readiness listens to `deepseek-auth/sources-changed`.
7. Run your typecheck, sign in, and confirm that an account model request succeeds and that the notification card appears.
