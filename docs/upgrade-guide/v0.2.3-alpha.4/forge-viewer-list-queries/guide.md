---
kind: upgrade-guide
description: "ForgeViewerQuery requires state, order, and author, and ChangeRequestSummary requires state and createdAt, so a Forge provider's viewer lists and every caller of listForViewer change."
---

# Forge viewer lists are read for one state, order, and author

English | [中文](guide.zh.md)

## Change

In `@deepseek-ai/dsh-experimental-forge`, `ForgeViewerQuery` gains three required fields: `state` (`'open'`, `'merged'`, or `'closed'`, where `closed` leaves out the merged change requests), `order` (the new `ForgeViewerOrder`: `'updated'`, `'newest'`, or `'oldest'`), and `author` (one login, or `null` for every author). A list was always the open change requests, most recently updated first, of every author. `ChangeRequestSummary` gains the required `state`, the state the list was read for, and `createdAt`, the ISO 8601 creation time. `ForgeProvider.listForViewer` and the registry's `listForViewer` take the wider query; `countForViewer` still counts the open change requests.

[forge-github](../../../../packages/experimental/forge-github/README.md#use-this-package) and [forge-gitlab](../../../../packages/experimental/forge-gitlab/README.md#use-this-package) read all three. In `@deepseek-ai/dsh-experimental-client-ui-forge`, the Remote stream `forgePanel.reviewLists` takes a `ForgeReviewQuery` (`{ repository, states, order, author }`) in place of the repository alone.

A third-party plugin is affected when it provides `ForgeProvider.viewer`, calls `listForViewer`, builds a `ChangeRequestSummary`, or calls `forgePanel.reviewLists`.

## Migration

1. In a provider's `listForViewer`, read `query.state`, `query.order`, and `query.author`: list only change requests in that state, cut the list to `query.limit` in that order, and narrow it to that author's login when it is not `null`.
2. Set `state` and `createdAt` on every `ChangeRequestSummary` the provider returns.
3. Pass the three fields from every caller. The earlier lists are:

   ```ts
   import type { ForgeViewerQuery } from '@deepseek-ai/dsh-experimental-forge'

   const query: ForgeViewerQuery = {
     host: 'github.com', filter: 'review-requested', repository: null, limit: 50,
     state: 'open', order: 'updated', author: null,
   }
   ```

4. Replace `forgePanel.reviewLists(repository, signal)` with `forgePanel.reviewLists({ repository, states: ['open'], order: 'updated', author: null }, signal)`.
5. Run your typecheck, then open the Code review page and confirm that Merged and Closed in its view menu list the change requests your provider returns for those states.
