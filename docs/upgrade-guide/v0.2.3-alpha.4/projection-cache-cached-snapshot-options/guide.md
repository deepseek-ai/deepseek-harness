---
kind: upgrade-guide
description: "`ctx.sessionProjectionCache.cachedPredecessorTitle(header)` is removed; `ctx.sessionProjections.getProjectionsFromCache(header, keys, { acceptLowerFormatVersion: true })` reads a record written under the header's Session format version or a lower one."
---

# `sessionProjections.getProjectionsFromCache` replaces `cachedPredecessorTitle` on the projection cache

English | [中文](guide.zh.md)

## Change

`ctx.sessionProjectionCache` from `@deepseek-ai/dsh-session-projection-cache` no longer has `cachedPredecessorTitle(header)`, which served only the `title` row of a lifecycle-matching record written under an earlier Session format. The zero-I/O read of stored projection values is `ctx.sessionProjections.getProjectionsFromCache(header, keys?, options?)` from `@deepseek-ai/dsh-session-projection`: it runs each unit's `view` on the stored state that `sessionData` decodes from the cache's rows, running no transition and opening no log. `options.acceptLowerFormatVersion` defaults to `false`, which accepts only a record written under the header's Session format version, as before; `true` also accepts a record written under a lower format version, serving the selected keys through the same version and schema checks, and a record written under a higher format version is never served. The caller chooses which keys of a lower-format record to read; the Session list and the `list_session` tool read only `title`, whose text is invariant across the adjacent format edges.

Plugins and test doubles that call or implement `cachedPredecessorTitle` are affected. The `forge-panel` change request stream of `@deepseek-ai/dsh-client-ui-forge` no longer requires the cache: without it, the bindings of Sessions that are not loaded stay unknown.

## Migration

1. Replace each `cache.cachedPredecessorTitle(header)` with `ctx.sessionProjections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })`; keep the current-format read first when either is acceptable:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { SessionHeader } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-session-projection'

   declare const ctx: Context
   declare const header: SessionHeader

   const projections = ctx.sessionProjections
   const hints = projections.getProjectionsFromCache(header, ['title', 'sessionListMetadata'])
     ?? projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
   ```

2. In test doubles, drop `cachedPredecessorTitle` from `sessionProjectionCache` and let `sessionProjections.getProjectionsFromCache` answer by its `options` argument.
3. Confirm with `pnpm run typecheck`: no caller of `cachedPredecessorTitle` remains, and a Session list of a store written by the previous release still shows its titles.
