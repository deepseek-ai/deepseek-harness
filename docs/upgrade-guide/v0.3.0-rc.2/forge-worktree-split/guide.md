---
kind: upgrade-guide
description: "The New Session worktree option, its `forgePanel` Remote methods, and the forge panel's `worktreePrefix` setting move to the worktree service and the new `@deepseek-ai/dsh-client-ui-worktree` package."
---

# Worktree option moves out of the forge panel

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-experimental-client-ui-forge` no longer owns the worktree a new Session starts in. [`@deepseek-ai/dsh-experimental-worktree`](../../../../packages/experimental/worktree/README.md) keeps the request, the creation, and the restoration, and the new [`@deepseek-ai/dsh-client-ui-worktree`](../../../../packages/experimental/client-ui-worktree/README.md) provides the New Session option, the creation card, and the worktree settings. The [forge bundle](../../../../packages/experimental/forge-bundle/README.md) mounts the new package as its `worktree-ui` row, so a profile that enables the bundle needs no change.

- **Remote methods:** `forgePanel.worktreeCleanup`, `worktreeBases`, `cancelWorktree`, `stopCreation`, `retryWorktree`, and `continueInProject` are `worktreeUi` methods of the same names, and the three-argument `forgePanel.requestWorktree(session, from, name)` is `worktreeUi.requestWorktree`. `forgePanel.requestWorktree(session)` and `forgePanel.restoreWorktree(session)` remain. The codes `forgePanel/invalid-branch`, `forgePanel/invalid-name`, `forgePanel/branch-exists`, and `forgePanel/not-waiting` are `worktreeUi/*` codes.
- **Panel state:** `ForgePanelState.worktree` keeps `created`, `missing`, and `restoration`. The request, creation, failure, wait, blocker, and name prefix are in `WorktreeUiState.worktree`, which `worktreeUi.follow` streams.
- **Configuration:** the `worktreePrefix` key of the `forge-panel` row is removed, and the panel refuses to load with it. The `worktree` row's `namePrefix` names generated branches. The option's Git queries follow the `worktree` row's `queryTimeoutMs`, `maxOutputBytes`, `maxBaseListBytes`, and `maxBaseBranches` instead of the `forge-panel` row's `gitTimeoutMs`, `maxOutputBytes`, `maxDiffBytes`, and `maxBranches`.
- **Session data:** a new request is a `plugin:worktree/request` record. `plugin:client-ui-forge/worktree` records are still read; an earlier release does not read the new record. The `forgeWorktree` projection is `sessionWorktree`; the Session list names an existing Session's worktree again once the Session is opened.
- **Package entry:** `@deepseek-ai/dsh-experimental-worktree` no longer exports `generatedWorktreeName`, `createdWorktreeSchema`, `CREATED_RECORD`, `worktreeProjection`, or `WorktreeProjectionState`.
- **Slot entries:** the `forge-panel.worktree` entries are `worktree-ui.option` and `worktree-ui.progress`. The Session row shows no worktree icon; its hover card's worktree lines are the `worktree-ui.row` entry.
- **LiveShare:** a share that selects individual methods keeps the `forgePanel/*` names, so the moved methods stay closed to viewers until the owner selects them again.

Affected: compositions that mount the forge panel without the bundle, profile patches that set `worktreePrefix`, and plugins that call the moved Remote methods, read the request record or the projection, or import the removed exports.

## Migration

1. In a composition that lists the forge rows itself, add the worktree surfaces beside the worktree service; without them no worktree option is offered.

   ```yaml
   - name: '@deepseek-ai/dsh-experimental-worktree'
   - name: '@deepseek-ai/dsh-client-ui-worktree'
   ```

2. In `cordis.patch.yml`, move `worktreePrefix` from the `forge-panel` row to `namePrefix` of the `worktree` row.

   ```yaml
   - id: worktree
     config:
       namePrefix: team-
   ```

3. In plugin code, call the moved methods on `ctx.worktreeUi`, or on the Host call `ctx.worktrees`: `request`, `cancel`, `stopCreation`, `retry`, `restoreMissing`, `continueInProject`, and `baseBranches`. Read `plugin:worktree/request` beside the earlier record name, `sessionWorktree` for `forgeWorktree`, and `ctx.worktrees.sessionState(session)` for the removed exports.
4. For each LiveShare share with a custom method selection, select the worktree methods again on the share panel's Worktree option row.
5. Confirm: enable Change requests & worktrees, check New worktree in a Git checkout, send a message, and see the Session continue in `.agents/worktrees/<branch>`.
