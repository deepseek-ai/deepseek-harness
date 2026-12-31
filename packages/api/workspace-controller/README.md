---
description: "Host and Client workspace control: mutate workspace navigation and follow its complete projection."
kind: "package-reference"
---
# Workspace Controller

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-api-workspace-controller` owns the Host `ctx.workspaceController` service and the generated Client `ctx.remote.workspace` namespace. Its Remote methods create, rename, remove, and reorder Workspaces, replace the resources of a Workspace's saved environment, reorder Sessions within a Workspace, archive and unarchive Sessions from Workspace navigation, and follow the complete Workspace projection. Use it through API Gateway when a Client must change or follow Workspace navigation. The package also owns `ctx.directoryPickerController` and the generated `ctx.remote.directoryPicker` namespace, because the directory-picking seam it carries is abstract and never a Loader entry of its own.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Host controller serializes mutations whose correctness depends on current registry state and throws `RemoteError` with a stable error code for expected failures. Its `follow()` stream synchronously attaches to durable Workspace changes, emits one complete baseline first, then emits ordered `upsert`, `remove`, `order`, `archived`, `pinned`, `environment`, and `environmentRemoved` increments. Archive and pin sets are Session id arrays, with the most recently pinned id first in the pin array. A reconnect starts another generation with a replacement baseline, so consumers do not depend on receiving every increment while disconnected. `archiveSession` without `stopActivity` refuses a Session with running work as `workspace/session-active`, whose details list that work by family (`turn`, `subagent`, `job`, `schedule`) with item ids and labels; with `stopActivity: true` the registry's providers stop the work first and the response arrives once the archive set is durable, while the stops settle in the background. `archiveAllSessions` archives every unarchived Session of one Workspace and keeps the Workspace; while any of them has running work it archives none and fails as `workspace/sessions-active`, whose details list each active Session with its activity. The response carries the complete archive set and the ids this call archived. `deleteSession` permanently deletes a Session with its subagents and side conversations through [`dsh-workspace`](../../workspace/workspace/README.md#deleting-sessions) and resolves the deleted ids; it fails as `session/not-found`, `gateway/bad-request` for a subagent Session (a side conversation is deletable), `session/delete-unsupported` when Session storage cannot delete, `workspace/session-delete-busy` when a member's release does not finish in time or another process holds a member, and `workspace/session-delete-failed` with the members that remain. The baseline carries `capabilities.sessionDelete`; the stream carries no deletion progress. The deleted Sessions leave the Session list through [`dsh-api-session-controller`](../session-controller/README.md), not through this stream.

The controller injects `remoteAccess` and registers the `workspace` resource kind with the default field `workspaceId` through `typert.resources`. `workspace/follow` reads no resource, so its call touches the `global` resource: a Peer whose principal is not the owner may follow it only when its principal kind's policy in [`dsh-api-remote-access`](../remote-access/README.md) binds a `global` role listing the action. For that caller, the baseline, `upsert` frames, and `order` ids keep only the Workspaces `ctx.remoteAccess.allows()` admits as `workspace` resources, and only the Session ids it admits as `session` resources, within each Workspace and in the archived and pinned sets, so `workspace` and `session` roles list the same action. The stream tracks the Workspaces it delivered. When one is no longer admitted at its next change, at the next change of its default environment, or in a new order, the stream sends a `replace` increment carrying the complete filtered state instead of a `remove`, because a removed id is never resurrected on the Client; `replace` is an ordinary increment that the Client applies like an opening baseline, not the start of a new generation, so it neither reports an error nor reconnects; once access returns, the Workspace reappears through an ordinary `upsert`. A `remove` frame reports a deletion and reaches only a caller that received that Workspace. Owner frames are unfiltered.

The Client entry provides `ClientWorkspaceModel` and `createWorkspaceStateStream()`. The model owns Workspace rows, registry order, the [saved environments](#environments), archived and pinned Session identities, unary mutation echoes, and stream/unary race resolution. A newer Host row wins by `updatedAt`; a committed stream order outranks an older unary response; a removed Workspace id cannot be resurrected by delayed data. Pin snapshots change only when their identities or order change. The package exposes framework-neutral snapshots and subscriptions, leaving navigation policy and React hooks to the UI owner. `WorkspaceController.archiveSession(sessionId, { stopActivity })` throws `WorkspaceArchiveError` with the Host's `rpcError`, so a surface can tell the running-work refusal from a missing Session or a carrier fault and offer to stop the work. `archiveAllSessions(workspaceId)` resolves the newly archived ids and throws the same error class for its `workspace/sessions-active` refusal. The snapshot also carries the Host `capabilities`, which report nothing supported before the first baseline, and `deletingSessionIds`, which this Client fills itself. `deleteSession(sessionId)` adds the Session to `deletingSessionIds` before the request and removes it when the deletion fails; a completed deletion, or a Session the Host reports as already gone, keeps every deleted id there, because Session ids are never reused. It resolves the deleted ids and throws `WorkspaceSessionDeleteError` with the Host's `rpcError`. The other commands, including `rename` and `updateEnvironment`, throw `WorkspaceCommandError` (code `WORKSPACE_COMMAND_REFUSED`) with the Host's `rpcError`, so a surface can explain a refusal by its code.

<a id="environments"></a>
### Environments

`WorkspaceView.defaultEnvironmentId` names the saved environment the Workspace owns, and `path` is that environment's main directory, where new Sessions of the Workspace start. `EnvironmentView` projects one saved environment as `environmentId`, `resources`, `createdAt`, and `updatedAt`; a resource is the registry's `EnvironmentResource`, `{ kind: 'dir', path }` for a physical directory on the Host, and the first resource is the main directory. Environments are a collection of their own, joined to a Workspace by `defaultEnvironmentId`; a Workspace row does not embed its environment. The baseline's `environments` lists the default environment of each Workspace in `items`, in the same order. An `environment` frame carries one environment: the environment of a new Workspace, which precedes that Workspace's `upsert`, or a changed environment, which is followed by an `upsert` of the Workspace that owns it, because the change can move that Workspace's `path`. An `environmentRemoved` frame carries the id of a deleted environment. The registry deletes a Workspace's environment after the Workspace, so the frame follows that Workspace's `remove`; a Workspace creation that fails also deletes the environment it stored, and that frame names an environment no caller received.

A caller receives the default environments of the Workspaces delivered to it: its baseline and `replace` values keep those, and an `environment` frame passes only for one of them whose Workspaces the caller may still follow; otherwise the stream sends the `replace` increment and the changed environment is not sent. The owner is delivered every Workspace, and so every environment. When the stream delivers a Workspace for the first time in a generation, that Workspace's environment arrives in an `environment` frame before its `upsert`. That frame carries the environment as stored when the Workspace change was committed, so a caller that reads the stream late receives it even after the environment was changed or deleted, followed by the later frames in their order. An `environmentRemoved` frame carries an opaque id only and reaches every caller.

`updateEnvironment` replaces the resources of one saved environment with the complete list in `resources`, the main directory first, and returns the stored environment. Each entry is an `EnvironmentResource` and names its `kind`; a directory's `path` may be any fully qualified spelling. The Gateway refuses a request whose resource has another `kind` as `gateway/input-invalid`, before the registry is asked. The write changes no Session; a Session that follows the environment takes the new directories when its next turn starts. The [Workspace registry](../../workspace/workspace/README.md) owns the directory rules. `create` stores the environment of a new Workspace, with the requested directory as its only resource, and `delete` deletes the environment of the Workspace it removes; no Remote method creates or deletes an environment on its own or changes which environment a Workspace owns. The request names no Workspace, so the call touches the `global` resource: a Peer whose principal is not the owner may call it only under a `global` role that lists `workspace/updateEnvironment`. The expected failures of `updateEnvironment` are:

| Remote error | Raised when |
| --- | --- |
| `workspace/environment-not-found` | The request names no saved environment |
| `workspace/environment-resources-invalid` | The resource list is empty, repeats a directory, or names a new entry that is not an existing directory; the details repeat the requested `resources` |

`checkResources` reports which resources of a list are unavailable on the Host now: a directory whose path is missing, is not a directory, or cannot be inspected, which is the rule `updateEnvironment` applies to a new entry. The list need not be stored in an environment, so a caller can ask about the list a refused write named, and `unavailable` in the answer holds the unavailable resources in request order. The call reads the filesystem and stores nothing. The Host watches no directory, so the answer describes the moment of the call. The request names no Workspace and may name any path on the Host, so the call touches the `global` resource: a Peer whose principal is not the owner may call it only under a `global` role that lists `workspace/checkResources`.

On the Client, `ctx.workspaces.environments` is a bare observable of the delivered environments, separate from `WorkspaceSnapshot`; a consumer finds a Workspace's environment by the row's `defaultEnvironmentId`. It is empty until the stream's baseline arrives, then lists the baseline's environments in baseline order followed by each environment delivered since, and its array keeps its identity until an environment is added, changed, or removed. The model keeps the newer of two projections of one environment by `updatedAt`, and delayed data cannot resurrect a deleted environment id. `ctx.workspaces.updateEnvironment(environmentId, resources)` merges its unary result before it resolves and rejects with `WorkspaceCommandError`, whose `rpcError` carries the Host's failure. `ctx.workspaces.checkResources(resources)` asks the Host and resolves `true` once the answer is recorded, or `false`, without throwing, when the Host refuses or fails the call. `ctx.workspaces.unavailableDirectories` is a bare observable of the directory paths those checks found unavailable. A check records an answer for every path it names and for no other; when two checks name one path, the answer of the check that started later stays, whichever arrives last. The set keeps its identity until a path joins or leaves it, and no stream frame changes it.

`create` registers an existing directory, and returns the Workspace that already owns it when there is one. With `installationDirectory` configured, a request for a directory that is not yet a Workspace and is that directory or below it fails as `workspace/installation-directory` without a write; the same request with `acceptInstallationDirectory: true` creates the Workspace. An application update replaces the installation directory as a whole, so a surface asks the person before it repeats the request. Only the installed Windows application has such a directory, so the value is a fully qualified Windows path and the comparison uses Windows path rules on every Host. The comparison reads no file: letter case is ignored, a sibling whose name starts with the directory's name is outside, and filesystem links are not resolved. On the Client, `workspaces.create(input)` throws `WorkspaceCreateError` with the Host's `rpcError`. `updateEnvironment` follows the same rule for a folder list: a list that adds a directory in the installation directory or below it fails as `workspace/installation-directory` without a write until the request sets `acceptInstallationDirectory`, and a directory the environment already holds needs no acceptance. With `installationDirectory` configured, `checkResources` also returns `insideInstallationDirectory`, the checked directories inside it, and `workspaces.insideInstallationDirectory(path)` asks that question for one folder, so a surface can ask the person when the folder is picked.

<a id="first-use-workspace"></a>
### First-use Workspace

`workspace.initializeDefault()` returns the durable default Workspace; the Client service exposes it as `workspaces.initializeDefault(signal?)`. It takes no request: the Host owns the fixed `default-workspace` directory name, and the registry derives the initial title from that same segment, so one installation keeps one on-disk path and one stored title in every language. The Host places the directory under its account's `<Documents>/deepseek-harness`, including on remote Web hosts. OS filename restrictions apply. Linux system lookup requires `xdg-user-dir` with an enabled Documents directory; hosts without it must configure `documentsDirectory` or use the folder picker.

The [Workspace registry](../../workspace/workspace/README.md#first-use-workspace) owns eligibility, directory creation, and durable initialization. An existing default Workspace is returned without another Documents lookup and is never renamed or relocated. Ineligible first use returns `undefined`, so startup can leave directory selection to the user. Lookup and creation failures use standard Remote error handling. Initialization creates no Session and sends no message.

`DEFAULT_WORKSPACE_DIRECTORY` and `workspaceDisplayTitle(title, localizedDefault)` are published from `./default-workspace` for browser consumers: a Workspace still carrying the automatic title reads as the reader's localized default name, and every other title reads verbatim. A Workspace the user renamed to exactly `default-workspace` — or a folder of that name adopted from the picker — is labeled as the default; nothing else depends on the distinction.

| Configuration | Default | Purpose |
| --- | --- | --- |
| `documentsDirectory` | System Documents directory | Fully qualified Host directory override |
| `installationDirectory` | Unset | Fully qualified Windows directory that an application update replaces; creating a Workspace in it, or adding it to a Workspace's folders, needs acceptance |
| `documentsLookupTimeoutMs` | `10000` | Positive maximum duration of OS directory lookup, in milliseconds |

Documents lookup holds the registry mutation queue, so other Workspace mutations, including registration of a picked directory, can wait up to `documentsLookupTimeoutMs`. Cancellation can stop the lookup; after resolution succeeds, it does not roll back creation or registration.

-----

<a id="model-experience"></a>
## Model Experience

None, as Workspace organization is browser and Host control state and registers no prompt, tool, or session event.

#### KV Cache effect

No direct effect; Workspace mutations do not alter model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- `follow()` replaces the whole projection after reconnect and has no durable cursor or incremental catch-up protocol.
- Process-local deletion markers prevent delayed data from reviving a removed Workspace or a deleted environment only for the lifetime of the Client model.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
