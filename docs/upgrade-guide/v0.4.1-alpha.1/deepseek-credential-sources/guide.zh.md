---
kind: upgrade-guide
description: "DeepSeekAccount 不再有 resolveRequestCredential、openChatHistoryExport 和三个通知方法；浏览器从 accountNotifications 命名空间读取通知，该命名空间由一个新的 Host 包提供。"
---

# DeepSeek 账号服务不再替其他插件发送 Harness API 请求

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-deepseek-account` 为模型 API 把账号登录注册给 `ctx.deepseekAuth`，不再替其他插件发送 Harness API 请求。

| 从 `ctx.deepseekAccount` 移除 | 替代 |
|---|---|
| `resolveRequestCredential(url)` | `ctx.deepseekAuth.authorize({ accepts: ['account'], … })` |
| `openChatHistoryExport(client)` | `@deepseek-ai/dsh-deepseek-chat-import` 自己发送两个导出请求 |
| `getNotifications`、`getNotificationContent`、`reportNotificationEvent` | `ctx.deepseekAccountNotifications` 上的同名方法，来自 `@deepseek-ai/dsh-deepseek-account-notifications` |

类型 `AccountRequestCredential`、`ChatHistoryExportAccess`、`ChatHistoryExport` 和 `ChatHistoryExportRequestOutcome` 不再从 `@deepseek-ai/dsh-deepseek-account/types` 导出。`AccountNotification*` 类型移到 `@deepseek-ai/dsh-deepseek-account-notifications/types`。

在浏览器里，三个通知方法从 Remote 命名空间 `account` 移到 `accountNotifications`。方法名、参数和返回值不变。

`ctx.deepseekAuth` 新增 `registerSource()`（账号服务通过它提供账号登录）和事件 `deepseek-auth/sources-changed`。`ctx.deepseekAccount` 新增仅供 Host 使用的 `authorize(domain, path, client)`，为调用方插件自己发送的 Harness API 请求授权；还新增 `parseApiResponse(response, signal?)`，解析外壳为 `{ code, data: { biz_code, biz_data } }` 的响应。`@deepseek-ai/dsh-deepseek-chat-import` 新增设置 `exportRequestTimeoutMs`。

插件在调用被移除的方法、导入被移走的类型，或者在测试里用带 `resolveRequestCredential` 的 `deepseekAccount` 充当账号服务时受影响。组合在不通过 `web-app` Bundle 而单独挂载 `@deepseek-ai/dsh-client-ui-account-notifications` 时受影响。已登录的用户和已存储的授权不受影响。

## 迁移

1. 把 `resolveRequestCredential(url)` 调用换成 `ctx.deepseekAuth.authorize()`。授权里带有同样的 `headers`、`credentialHeaders`、`reject()` 和 `revoked`：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { DeepSeekAuthorization } from '@deepseek-ai/dsh-deepseek-auth'

   async function accountCredential(ctx: Context): Promise<DeepSeekAuthorization | undefined> {
     return await ctx.deepseekAuth.authorize({
       consumer: 'my-plugin', accepts: ['account'], billing: 'account', destination: { path: '/v1/tools/search' },
     })
   }
   ```

2. 在手工挂载通知浏览器包的组合里，加上 Host 这一行：

   ```yaml
   - id: deepseek-account-notifications
     name: '@deepseek-ai/dsh-deepseek-account-notifications'
   ```

3. 在浏览器代码里调用 `ctx.remote.accountNotifications`，并注入 `remote:accountNotifications`。
4. 从 `@deepseek-ai/dsh-deepseek-account-notifications/types` 导入通知类型。
5. 在测试里注册一个来源，而不是提供账号服务的替身：`ctx.effect(() => ctx.deepseekAuth.registerSource({ kind: 'account', resolve }))`。
6. 为了刷新凭据就绪状态而监听 `internal/service` 里 `deepseekAccount` 的插件，改为监听 `deepseek-auth/sources-changed`。
7. 运行类型检查，登录，确认账号模型请求成功，通知卡片照常出现。
