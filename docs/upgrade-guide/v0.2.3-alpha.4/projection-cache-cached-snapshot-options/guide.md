---
kind: upgrade-guide
description: "`ctx.sessionProjectionCache.cachedPredecessorTitle(header)` is removed; `cachedSnapshot(header, keys, { checkSchemaVersion: false })` reads a predecessor-format record."
---

# `cachedSnapshot` replaces `cachedPredecessorTitle` on the projection cache

English | [中文](guide.zh.md)

## Change

`ctx.sessionProjectionCache` from `@deepseek-ai/dsh-session-projection-cache` no longer has `cachedPredecessorTitle(header)`, which served only the `title` row of a lifecycle-matching record written under an earlier Session format. `cachedSnapshot(header, keys?, options?)` takes a third `CachedSnapshotOptions` argument instead. `checkSchemaVersion` defaults to `true`, which accepts only a record written under the header's Session format, as before; `checkSchemaVersion: false` accepts only a record written under an earlier Session format and rejects one written under the header's format, serving the selected keys through the same version and schema checks. The caller chooses which keys of a predecessor record to read; the Session list and the `list_session` tool read only `title`, whose text is invariant across the adjacent format edges.

Plugins and test doubles that call or implement `cachedPredecessorTitle` are affected. The `forge-panel` change request stream of `@deepseek-ai/dsh-client-ui-forge` no longer requires the cache: without it, the bindings of Sessions that are not loaded stay unknown.

## Migration

1. Replace each `cache.cachedPredecessorTitle(header)` with `cache.cachedSnapshot(header, ['title'], { checkSchemaVersion: false })`; keep the current-format read first when either is acceptable:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { SessionHeader } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-session-projection-cache'

   declare const ctx: Context
   declare const header: SessionHeader

   const cache = ctx.sessionProjectionCache
   const hints = cache.cachedSnapshot(header, ['title', 'sessionListMetadata'])
     ?? cache.cachedSnapshot(header, ['title'], { checkSchemaVersion: false })
   ```

2. In test doubles of `sessionProjectionCache`, drop `cachedPredecessorTitle` and let `cachedSnapshot` answer by its `options` argument.
3. Confirm with `pnpm run typecheck`: no caller of `cachedPredecessorTitle` remains, and a Session list of a store written by the previous release still shows its titles.
