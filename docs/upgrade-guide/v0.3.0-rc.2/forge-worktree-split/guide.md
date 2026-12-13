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
- **Session log:** a new request is a `plugin:worktree/request` record. Records written as `plugin:client-ui-forge/worktree` are still read, so existing Sessions keep their worktree; an earlier release does not read the new record.
- **Slot entries:** the two entries with id `forge-panel.worktree` are `worktree-ui.option` and `worktree-ui.progress`. The Session row no longer shows a worktree icon; the worktree lines of its hover card are the `worktree-ui.row` entry, and `forge-panel.row` keeps the change requests.
- **LiveShare:** a share whose plugin selection lists individual methods keeps the `forgePanel/*` names, so the moved methods stay closed to viewers until the owner selects them again.

Affected: compositions that mount the forge panel without the bundle, profile patches that set `worktreePrefix`, and plugins that call the moved Remote methods or read the request record.

## Migration

1. In a composition that lists the forge rows itself, add the worktree surfaces beside the worktree service. Without them the forge panel still shows the checkout and restores a removed worktree, and no worktree option is offered.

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

3. In plugin code, call the moved methods on `ctx.worktreeUi`, or on the Host call `ctx.worktrees` directly: `request`, `cancel`, `stopCreation`, `retry`, `restoreMissing`, `continueInProject`, and `baseBranches`. Read `plugin:worktree/request` beside the earlier record name.
4. For each LiveShare share with a custom method selection, select the worktree methods again on the Worktree option row of the share panel.
5. Confirm the migration: enable Change requests & worktrees, check New worktree for a new Session in a Git checkout, send a message, and see the Session continue in `.agents/worktrees/<branch>`.
