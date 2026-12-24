---
kind: upgrade-guide
description: "Calls on a change request move from ctx.forge to six sub-services, six methods are renamed, ForgeProvider groups its members the same way, and findByHead resolves to a failure instead of rejecting."
---

# Forge calls and provider members are grouped by domain

English | [中文](guide.zh.md)

## Change

In `@deepseek-ai/dsh-experimental-forge`, the calls on one change request move from `ctx.forge` to six sub-services. `register`, `describe`, the URL mappings, `findByHead`, and `readiness` stay on `ctx.forge`.

| Sub-service | Methods |
|---|---|
| `ctx.forge.status` | `watch`, `watchBrief`, `latest`, `refresh`, `expectChange`, `fetchChecks` |
| `ctx.forge.actions` | `markReady`, `merge`, `changeState`, `setAutoMerge`, `updateBranch`, `rerunChecks`, `requestReviews`, `reviewerCandidates` |
| `ctx.forge.code` | `diff`, `fileText`, `fileUrl`, `mergeBase`, `commits`, `compare` |
| `ctx.forge.review` | `read` (was `readReview`), `write` (`writeReview`), `submit` (`submitReview`), `viewedFiles`, `setViewed` |
| `ctx.forge.discussion` | `readDescription`, `readActivity`, `addComment` |
| `ctx.forge.viewer` | `sources` (was `viewerSources`), `list` (`listForViewer`), `count` (`countForViewer`) |

`ForgeProvider` groups its members under the same six names, with the same renames in `review` and `viewer`. Members that only work together form one nested group: `status.briefs`, `actions.reviewers`, `code.history`, and `review.viewed`. The registry calls each method on its group, so `this` inside a method is the group.

`ForgeProvider.findByHead` and `ctx.forge.findByHead` resolve to a `ForgeFailure` where they rejected for an unserved host, a refusal, a timeout, or an unreadable answer. A forge without a provider throws `ForgeError` with code `FORGE_PROVIDER_UNAVAILABLE`, and an argument a provider refuses throws it with `FORGE_INVALID_ARGUMENT`. Messages are unchanged.

A third-party plugin is affected when it calls a moved method or `findByHead`, or implements `ForgeProvider`. The `forgePanel` Remote keeps its method names.

## Migration

1. List each sub-service you call in `inject`, beside `forge`; reading one that is not listed throws.

   ```ts
   export const inject = ['forge', 'forge:status', 'forge:review']
   ```

2. Move each call by the table: `ctx.forge.watch(…)` becomes `ctx.forge.status.watch(…)`, and `ctx.forge.readReview(…)` becomes `ctx.forge.review.read(…)`.
3. In a provider, move the members into their groups. `status`, `actions`, and `code` are required; omit `review`, `discussion`, `viewer`, or a nested group when the provider has none of its members.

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

4. In a provider's `findByHead`, return `{ code, message }` where it threw. In a caller, check the result before using it:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'

   async function count(ctx: Context, repository: ForgeRepository, signal: AbortSignal): Promise<number> {
     const found = await ctx.forge.findByHead(repository, 'topic', signal)
     return 'code' in found ? 0 : found.length
   }
   ```

5. Run your typecheck, then load the plugin with the forge bundle and confirm a bound change request shows its status and review threads.
