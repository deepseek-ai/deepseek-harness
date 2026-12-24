---
kind: upgrade-guide
description: "针对变更请求的调用从 ctx.forge 移到六个子服务，六个方法改名，ForgeProvider 的成员按同样的方式分组，findByHead 失败时返回失败值而不再拒绝。"
---

# Forge 的调用与提供方成员按域分组

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-experimental-forge` 中，针对单个变更请求的调用从 `ctx.forge` 移到六个子服务。`register`、`describe`、URL 映射、`findByHead` 与 `readiness` 仍在 `ctx.forge` 上。

| 子服务 | 方法 |
|---|---|
| `ctx.forge.status` | `watch`、`watchBrief`、`latest`、`refresh`、`expectChange`、`fetchChecks` |
| `ctx.forge.actions` | `markReady`、`merge`、`changeState`、`setAutoMerge`、`updateBranch`、`rerunChecks`、`requestReviews`、`reviewerCandidates` |
| `ctx.forge.code` | `diff`、`fileText`、`fileUrl`、`mergeBase`、`commits`、`compare` |
| `ctx.forge.review` | `read`（原 `readReview`）、`write`（`writeReview`）、`submit`（`submitReview`）、`viewedFiles`、`setViewed` |
| `ctx.forge.discussion` | `readDescription`、`readActivity`、`addComment` |
| `ctx.forge.viewer` | `sources`（原 `viewerSources`）、`list`（`listForViewer`）、`count`（`countForViewer`） |

`ForgeProvider` 按同样的六个名字给成员分组，`review` 与 `viewer` 里的成员同样改名。只能一起工作的成员组成一个嵌套分组：`status.briefs`、`actions.reviewers`、`code.history` 与 `review.viewed`。注册表在分组对象上调用每个方法，所以方法里的 `this` 是所在分组。

提供方的 `findByHead` 和 `ctx.forge.findByHead` 在主机不受服务、请求被拒绝、超时或回答无法读取时返回 `ForgeFailure`，此前是拒绝。forge 没有提供方时抛出 code 为 `FORGE_PROVIDER_UNAVAILABLE` 的 `ForgeError`，提供方拒绝某个参数时抛出 code 为 `FORGE_INVALID_ARGUMENT` 的 `ForgeError`。消息文本不变。

第三方插件调用了上表中被移动的方法、实现了 `ForgeProvider`，或调用了 `findByHead` 时受影响。`forgePanel` Remote 的方法名不变。

## 迁移

1. 在 `inject` 里除 `forge` 外，列出调用的每个子服务；读取未列出的子服务会抛错。

   ```ts
   export const inject = ['forge', 'forge:status', 'forge:review']
   ```

2. 按上表移动每个调用：`ctx.forge.watch(…)` 改为 `ctx.forge.status.watch(…)`，`ctx.forge.readReview(…)` 改为 `ctx.forge.review.read(…)`。
3. 在提供方里把成员移进各自的分组。`status`、`actions` 与 `code` 必须提供；提供方没有某个分组的任何成员时，省略 `review`、`discussion`、`viewer` 或对应的嵌套分组。

   ```ts ignore-check
   const provider: ForgeProvider = {
     forge, hosts, label, changeRequestNoun,
     repositoryFromRemote, changeRequestFromUrl, changeRequestUrl, findByHead, readiness,
     status: { fetch, snapshotBatchSize, fetchChecks, briefs: { fetchBriefs, briefBatchSize } },
     actions: { markReady, merge, changeState, reviewers: { requestReviews, reviewerCandidates } },
     code: { diff, fileText, fileUrl, mergeBase, history: { commits, compare } },
     review: { read, write, submit, viewed: { viewedFiles, setViewed } },
     discussion: { readDescription, readActivity, addComment },
     viewer: { hosts, filters, maxItems, list, count },
   }
   ```

4. 在提供方的 `findByHead` 里，把原来抛错的地方改为返回 `{ code, message }`。调用方先检查结果再使用：

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'

   async function count(ctx: Context, repository: ForgeRepository, signal: AbortSignal): Promise<number> {
     const found = await ctx.forge.findByHead(repository, 'topic', signal)
     return 'code' in found ? 0 : found.length
   }
   ```

5. 运行类型检查，然后与 forge Bundle 一起加载插件，确认已绑定的变更请求显示出状态和评审讨论。
