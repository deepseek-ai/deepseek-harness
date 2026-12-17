---
kind: upgrade-guide
description: "The New Session worktree option, its `forgePanel` Remote methods, and the forge panel's `worktreePrefix` setting move to the worktree service and the new `@deepseek-ai/dsh-client-ui-worktree` package."
---

# Worktree option moves out of the forge panel

English | [中文](guide.zh.md)

## Change

The forge panel no longer owns the worktree a new Session starts in. [`@deepseek-ai/dsh-experimental-worktree`](../../../../packages/experimental/worktree/README.md) keeps the request, creation, and restoration, and the new [`@deepseek-ai/dsh-client-ui-worktree`](../../../../packages/experimental/client-ui-worktree/README.md) provides the New Session option, the creation card, and the worktree settings. The [forge bundle](../../../../packages/experimental/forge-bundle/README.md) mounts it as its `worktree-ui` row, so a profile that enables the bundle needs no change.

- **Remote methods:** `forgePanel.worktreeCleanup`, `worktreeBases`, `cancelWorktree`, `stopCreation`, `retryWorktree`, `continueInProject`, and the three-argument `requestWorktree(session, from, name)` are `worktreeUi` methods of the same names. `forgePanel.requestWorktree(session)` and `restoreWorktree(session)` remain. The moved methods throw their codes under `worktreeUi/`: `invalid-branch`, `invalid-name`, `branch-exists`, `not-waiting`, `not-a-checkout`, `session-started`, `session-busy`, and `no-worktree`.
- **Types:** the forge package's `Forge*Worktree*`, `ForgeRemote*`, and `WorktreeRecord` are the worktree package's `SessionWorktree*`, `MissingSessionWorktree`, `WorktreeBases`, and `WorktreeRemote*`; `WorktreeToggle*` and `WorktreeProgress*` come from `@deepseek-ai/dsh-client-ui-worktree/client`.
- **Panel state:** `ForgePanelState.worktree` keeps `created`, `missing`, and `restoration`. The request, creation, failure, wait, blocker, and name prefix are in `WorktreeUiState.worktree`, which `worktreeUi.follow` streams.
- **Configuration:** the `forge-panel` row no longer reads `worktreePrefix` and logs a warning for a value other than `dsh-`; the `worktree` row's `namePrefix` names generated branches. The option's Git queries follow the `worktree` row's `queryTimeoutMs`, `maxOutputBytes`, `maxBaseListBytes`, and `maxBaseBranches`, not the `forge-panel` row's limits.
- **Session data:** a request is a `plugin:worktree/request` record; `plugin:client-ui-forge/worktree` records are still read, and an earlier release does not read the new one. The `forgeWorktree` projection is `sessionWorktree`; the Session list names an existing Session's worktree once it is opened.
- **Package entry:** `@deepseek-ai/dsh-experimental-worktree` no longer exports `generatedWorktreeName`, `createdWorktreeSchema`, `CREATED_RECORD`, `worktreeProjection`, or `WorktreeProjectionState`.
- **Slot entries:** the `forge-panel.worktree` entries are `worktree-ui.option` and `worktree-ui.progress`. The Session row shows no worktree icon; its hover card's worktree lines are the `worktree-ui.row` entry.
- **LiveShare:** a share that selects individual methods keeps the `forgePanel/*` names, so the moved methods stay closed to viewers until the owner reselects them.

Affected: compositions that mount the forge panel without the bundle, profile patches that set `worktreePrefix`, and plugins that use what moved.

## Migration

1. In a composition that lists the forge rows, add the worktree surfaces beside the worktree service; without them no worktree option is offered.

   ```yaml
   - name: '@deepseek-ai/dsh-experimental-worktree'
   - name: '@deepseek-ai/dsh-client-ui-worktree'
   ```

2. In `cordis.patch.yml`, move `worktreePrefix` from the `forge-panel` row to the `worktree` row's `namePrefix`.

   ```yaml
   - id: worktree
     config:
       namePrefix: team-
   ```

3. In plugin code, call the moved methods on `ctx.worktreeUi`, or on the Host call `ctx.worktrees`: `request`, `cancel`, `stopCreation`, `retry`, `restoreMissing`, `continueInProject`, and `baseBranches`. Read `plugin:worktree/request` beside the earlier record name, `sessionWorktree` for `forgeWorktree`, and `ctx.worktrees.sessionState(session)` for the removed exports.
4. For each LiveShare share with a custom method selection, reselect the worktree methods on the share panel's Worktree option row.
5. Confirm: enable Change requests & worktrees, check New worktree in a Git checkout, send a message, and see the Session in `.agents/worktrees/<branch>`.
