---
kind: upgrade-guide
description: "The workspace storage domain writes version 4 after its first write, which an earlier release refuses to open."
---

# Workspace storage stamps version 4

English | [中文](guide.zh.md)

## Change

The `workspace` storage domain in `@deepseek-ai/dsh-workspace` now writes media version 4, whose optional `pendingDeletion` marker records a Session deletion in progress without a list of archived members, so deletion never changes `archivedSessionIds`. A version 2 or 3 store is still read on startup without a write, so upgrading needs no action. After the upgraded Host performs its first registry write, such as pinning a session, the unit is stamped version 4: an earlier release's reader rejects it with `StorageError` (`version-mismatch`). Only downgrading is affected.

## Migration

1. Before upgrading, back up the `workspace` storage directory under your DSH data directory (or the store's own location) if you may need to run an earlier release again.
2. Upgrade and run normally; no migration command is needed, and existing projects, pins, and archived sessions are kept.
3. To return to an earlier release, restore the backup taken in step 1 before starting it. Verify that the earlier release lists your projects and pinned sessions as before.
