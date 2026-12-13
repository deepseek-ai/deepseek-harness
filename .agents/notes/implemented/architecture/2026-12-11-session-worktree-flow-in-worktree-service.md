# Agent Note: The worktree a Session starts in belongs to the worktree service

Status: implemented

English | [中文](2026-12-11-session-worktree-flow-in-worktree-service.zh.md)

## Problem

The [forge panel](../feature/2026-10-09-forge-panel.md) package held two features that share only a Plugins entry: the change request panel, and the worktree a new Session starts in. The worktree feature lived in the panel's Host Remote and Client: the request record and its projection, the hold that makes the first message wait, creation at the first step, restoration of a removed worktree, the New Session option, and the creation card. Three costs followed.

- The worktree service could not offer the feature without the forge panel, although nothing in it reads a code host.
- The panel's Remote, state, dictionary, and specs grew with a feature its change request code never calls, which blocks promoting either feature on its own.
- A composition without the GUI, such as a headless profile, could not use a recorded request, because the code that creates the worktree at the first step was part of a GUI package.

## Decision

The [worktree service](../../../../packages/experimental/worktree/README.md) owns the whole flow of the worktree a Session starts in: the `plugin:worktree/request` record, the `forgeWorktree` projection, creation at the first step proposal, the holds, restoration, and the read-only Git queries the option needs. `ctx.worktrees` exposes it as `request`, `cancel`, `stopCreation`, `retry`, `restoreMissing`, `continueInProject`, `sessionState`, `inspectSource`, `checkMissing`, `baseBranches`, and `holdTurn`, and announces changes with `worktree/session-changed`.

[`dsh-client-ui-worktree`](../../../../packages/experimental/client-ui-worktree/README.md) holds the surfaces: the `worktreeUi` Remote, which keeps no worktree state and forwards to the service, and the New Session option, creation card, settings form, archive notices, and the worktree lines of a Session row's hover card, which read the `forgeWorktree` value of the stored Session summary and so show without the forge panel. The [forge bundle](../../../../packages/experimental/forge-bundle/README.md) mounts it as the `worktree-ui` row, so the Plugins page shows one entry for both features.

The forge panel is a consumer of the service. It reads the created worktree, the missing worktree, and a running restoration from `ctx.worktrees.sessionState`, and calls `ctx.worktrees.restoreMissing` for the checkout row's Restore and `ctx.worktrees.request` for a review page prompt that needs a worktree. It reads the service with `ctx.get('worktrees')`, so it runs without one and then reports no worktree facts.

### Who makes a message wait

A hold starts only when a consumer calls `ctx.worktrees.holdTurn` from its `agent/inbox/inserted` listener; the worktree surfaces do. The service never subscribes to the inbox itself. A message that waits needs someone who can retry, withdraw the request, restore the worktree, or leave it, and only a mounted surface offers those actions. In a composition without one, the first step proposal creates the requested worktree and no message waits.

### Persisted names

New requests are `plugin:worktree/request` records, because a plugin record is named after the package that writes it. The projection also folds `plugin:client-ui-forge/worktree` records, which earlier releases wrote, so existing Sessions keep their worktree. The projection key stays `forgeWorktree`: Client code and the cached Session summaries of existing Sessions read that key.

## Alternatives considered

**Extension points on the forge panel.** The panel would declare slots and a waterfall that the worktree package fills. The dependency would point from the worktree feature to the panel, the feature would still need the panel to run, and the panel would carry extension points with one user.

**The surfaces inside the worktree service package.** One package would hold the service and its GUI. The service is also the provider behind the model's `enter_worktree` tool in compositions without a GUI; a Client face on it would add browser dependencies and a Remote to every such composition. The repository's other optional services keep their GUI in a `client-ui-*` package for the same reason.

**A separate Plugins entry for the worktree surfaces.** The user asked to keep the worktree option inside the Change requests & worktrees entry for now, so the bundle gained a row instead.

**The service holding every message itself.** A `ctx.on('agent/inbox/inserted')` listener in the service would make a headless Session wait for an action no one can take.

**Renaming the projection key with the record.** Cached summaries written under `forgeWorktree` would stop marking worktree Sessions in the Session list until each Session is opened again, for no reader-visible gain.

## Consequences

The forge panel validates no branch names, lists no worktree bases, records no worktree requests, and has no prefix setting: the service's `namePrefix` names generated branches for the option and for the model tool. The [upgrade guide](../../../../docs/upgrade-guide/v0.3.0-rc.2/forge-worktree-split/guide.md) lists the moved Remote methods and the configuration change.

A Session written by this release holds `plugin:worktree/request` records, which an earlier release does not read; such a Session opened there shows no worktree request.

Both the panel and the worktree surfaces ask `checkMissing` at their inspections. The service records the answer once per Session and announces a change, so the two consumers publish the same fact.
