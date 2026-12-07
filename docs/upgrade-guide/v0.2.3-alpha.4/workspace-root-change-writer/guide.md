---
kind: upgrade-guide
description: "`workspace-root/change` records the saved environment a Session follows in `envProfile`; a plugin that appends the event itself drops that record, so every change goes through `ctx.workingDirectory`."
---

# `ctx.workingDirectory` is the only writer of `workspace-root/change`

English | [中文](guide.zh.md)

## Change

`workspace-root/change` gains an optional `envProfile: { id, additionalRoots }`: the saved environment the Session follows and the other directories copied from it. Every event states the complete state, so an event without `envProfile` means the Session follows none. The [type acknowledgement](../../../persistence-changes/2026-12-07-workspace-root-change-env-profile.md) records the reader rules; the Session format version does not change.

`WorkingDirectoryService` now writes every such event and repeats the parts a write does not change. A plugin that calls `session.append('workspace-root/change', …)` still compiles, but its event ends the Session's environment record: the Session loses the write grants and the model-context listing of its other directories until its next turn. Only plugins that append this event themselves are affected.

## Migration

1. Replace an appended tool-environment selection with the service call, which keeps the directory and the followed environment:

   ```ts
   import type { Context } from '@deepseek-ai/cordis'
   import type { Session } from '@deepseek-ai/dsh-session'
   import type {} from '@deepseek-ai/dsh-working-directory'

   declare const ctx: Context
   declare const session: Session

   ctx.workingDirectory.setEnvironment(session, { id: 'ssh-build-box', cwd: '/srv/app' })
   ctx.workingDirectory.setEnvironment(session, undefined)
   ```

2. Move a Session's directory with `ctx.workingDirectory.set(agent, path)`, as before.
3. Confirm that no source appends the event: `git grep -n "append('workspace-root/change'"` lists only the working-directory service and tests that model stored logs.
