---
kind: upgrade-guide
description: "A projection unit whose `apply` throws stops at the events it accepted instead of failing reads and drives; `ProjectionSnapshot` reports it through new `meta` and `error` fields."
---

# Projection reads report a stopped unit instead of throwing

English | [中文](guide.zh.md)

## Change

`ctx.sessionProjections` used to let a unit's `apply` exception escape: the drive logged it on every event, `snapshot`, `snapshotData`, `restore`, and `hydrate` threw it, and the persisted cache refolded every unit when one row failed.

Now a unit whose `apply` throws stops for that Session at the prefix it accepted: its state and watermark stay at the last accepted event, no later event reaches it, and the other units keep driving and publishing. The drive warns once when it meets the stop itself.

`ProjectionSnapshot` gains two fields. `meta: Record<key, ProjectionStateMeta>` covers every key the read folded or decoded, host-only keys included when no selection was given, with `seq`, `stateVersion`, `registered`, and `error`. `error?: unknown` is the value the first stopped key in `values` threw; a host-only key's stop shows in `meta` only. Every registry and cache read fills them; a stopped key's value is the view of its accepted prefix. The cache's header-only reads (`cachedSnapshot`) serve stored rows, which hold no stop: their `meta[key].error` is always `false`, and a stopped unit is served as the prefix its row stores.

`handle.stateOf(session)`, `readerFor(session)()`, and the deprecated `stateOf(session, key)` still throw the thrown value. Checkpoint rows keep a stopped unit at the seq it stopped at; a later fold seeded from it stops at the same event. Over the full log, `restore` and `hydrate` discard, key by key, a row the unit's `stateSchema` rejects or cannot fold through, refolding that key from `init`; `hydratePrepared` no longer retries every unit when one row fails.

Affected: callers of these reads and checkpoint readers.

## Migration

1. Where a `snapshot`, `snapshotData`, `restore`, `hydrate`, or cache read must still fail when any unit failed, rethrow the field after the call:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Session } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-session-projection'

   declare const ctx: Context
   declare const session: Session

   const snapshot = ctx.sessionProjections.snapshot(session)
   if ('error' in snapshot) throw snapshot.error
   ```

   Readers serving partial values consult `snapshot.meta[key].error` on a read that folds the log; a cache read never reports a stop.

2. Expected-object assertions on snapshots (`toEqual({ asOfSeq, values })`) add `meta`; wire payloads that copy `asOfSeq` and `values` explicitly need no change.
3. Confirm by registering a unit whose `apply` throws on one event: `snapshot(session).error` holds the thrown value, `meta[key].error` is `true`, the other keys keep updating, and `checkpoint(session)` holds that key's row at the seq before the throw.
