---
description: "Workspace entity registry (ctx.workspaceRegistry) for hosts choosing, mounting, or debugging durable workspace records, their session membership, and the saved environments they start Sessions in."
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace

English | [中文](README.zh.md)

## Summary

Use this package to keep an ordered, persistent list of projects, the sessions grouped under each, and the saved environment each project starts its sessions in. A project owns one environment, an ordered list of directories on this machine; new sessions start in the first, and a session stays in its project whatever directory it works in. Hosts can build project sidebars, hide or permanently delete sessions, and remove projects without deleting folders, files, or sessions. It adds no model-visible surface of its own (the optional [listing tools](../../session-query/tool-session-list/README.md) expose Workspace metadata to models), but requires session persistence and storage backends.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Use this package to give the product a project list: named groups of sessions, the environment each group starts new sessions in, a stable order, and a way to hide sessions without losing them or bring them back. The API contracts behind each action live in the implementation section.

### When to use it

Use it when the product shows a persistent workspace surface — a sidebar, session grouping, or automation that names directories and orders them. It is invisible to the model, so it adds no token or request cost. Skip it when there is no grouping surface; nothing else in the harness needs it.

### Setting up

The package needs a session store, a session persistence backend, and the storage rows that keep its records. A minimal composition:

```yaml
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-workspace'
```

With these rows mounted, creating a project shows up in the list immediately and survives a restart; the first start also groups existing sessions by the directory they ran in. If a required peer is missing, the workspace feature stays unavailable until it is mounted.

`indexConcurrency` (default `4`) caps the directory lookups (`realpath` and `stat`) in flight during the one-time history bootstrap, which resolves every distinct Session directory once. A registry that has been initialized reads no Session directory.

`deleteReleaseTimeoutMs` (default `3000`) is how long a Session deletion waits for the `workspace/session-stop` listeners to stop and release its live Sessions before it takes their write locks; a deletion whose listeners take longer fails without changing registry state and its Sessions stay visible.

### Creating and ordering projects

Create a project from any fully qualified directory that exists: filesystem roots such as `C:\` and ordinary directories are valid. Relative paths, Windows drive-relative paths such as `C:work`, missing paths, and files are rejected without creating a project. The registry stores the project together with a new environment of its own, the project's default environment, whose only resource is that directory; the first resource of an environment is its main directory, where the project's new sessions start. Creating a project for a directory that is already the main directory of a project's default environment returns the first such project in list order, unchanged. Rename a project at any time, and move it to any position in the list:

```text
// Host consumer code, after the composition above is loaded:
const project = await ctx.workspaceRegistry.create('/path/to/dir', 'My Project')
await project.setTitle('Renamed')
ctx.workspaceRegistry.list() // shows the project, newest first
ctx.workspaceRegistry.environments.mainDirectory(project.defaultEnvironmentId) // the directory its new sessions start in
```

### Saved environments

Every project owns exactly one saved environment, its default environment, which `project.defaultEnvironmentId` names. The registry creates a new environment with every project and deletes it with the project, and it has no operation that shares an environment, points a project at another one, or creates, deletes, or lists environments on their own, so two projects never name the same environment. `ctx.workspaceRegistry.environments` reads an environment by id (`get` returns `undefined` for an unknown id, `require` throws `EnvironmentUnknownError`), reads its main directory (`mainDirectory`), replaces its resources (`setResources`), and reports which resources of a list are unavailable now (`unavailable`). An environment has an id of its own, a generated uuid, and at least one resource. A resource is a directory on a host; every resource is on this machine, and the record stores no host. The first resource is the main directory, where a new session of the project starts; a reader that needs it calls `mainDirectory` and leaves the order of the resources to the store. Resources are stored as physical paths (`fs.realpath`), because the sandbox refuses a write root reached through a symlink, and they may contain each other.

```text
const { environments } = ctx.workspaceRegistry
await environments.setResources(project.defaultEnvironmentId, [
  { kind: 'dir', path: '/code/shop-web' },
  { kind: 'dir', path: '/code/shop-api' },
  { kind: 'dir', path: '/docs/wiki' },
])
environments.mainDirectory(project.defaultEnvironmentId) // the main directory; later sessions start here
```

`setResources` takes the complete new list of resources, the main directory first. Each is `{ kind: 'dir', path }`, the only kind, with `path` in a fully qualified spelling. A directory the record already stores is kept without a filesystem check, so a list that still names a deleted directory stays valid; a new entry must be an existing directory. An empty list, the same directory twice, or a new entry that is not an existing directory is refused with `EnvironmentResourcesInvalidError`, and an id that has no record with `EnvironmentUnknownError`; a refused call writes nothing. Replacing the resources writes no Session: a Session that follows the environment takes the new directories when its next turn starts, through the [session environment plugin](../../session/session-environment/README.md). Changing the main directory only moves where later sessions start. `unavailable(resources)` answers which of the given resources do not resolve to an existing directory now, in the given order, by the rule for a new entry. It reads no record and writes nothing, so it also answers for a stored directory that has since been deleted and for a list no environment stores.

Removing a project deletes its environment and touches no directory and no Session: a Session that followed the environment keeps its own directory and the record in its log, and has no other directory from then on.

<a id="first-use-workspace"></a>
### First-use Workspace

`initializeDefault(resolveDirectory)` initializes the default Workspace without creating a Session. Initial creation requires an empty Workspace registry and no live, persisted, or archived Session, including Sessions without a working directory. The registry checks persistent history directly; an empty visible sidebar is insufficient.

The directory resolver runs inside the mutation queue only when creation is eligible. It returns an absolute path; the registry creates missing parent directories, canonicalizes the path, rechecks Session history, and commits the Workspace with its initialization marker, titled after the requested directory's final segment rather than the canonical one, so a symlink at that path does not retitle the Workspace after its target. An existing directory is reused; a file conflict or directory failure rejects initialization. The [Host controller](../../api/workspace-controller/README.md#first-use-workspace) supplies the Documents path policy.

The first successful registration records its identity durably. Repeated calls return it without resolving a directory again; renaming keeps that identity, and deleting its registration does not permit another automatic creation. Directory or registration failure leaves initialization unset for retry. Directories created before a later failure remain on disk. Once directory resolution succeeds, caller cancellation does not roll back directory creation or registration. The [historical first-use decision](../../../.agents/notes/archived/feature/2026-09-20-default-workspace.md) explains this lifetime.

### Grouping sessions under a project

A session belongs to the project that accounts its id: `attachSession` prepends it, and it appears under that project, newest first. The session's directory decides nothing, so a session keeps its project and order when its directory is missing or when it works in another directory. A session can only belong to one project: attaching one that another project accounts is refused with `WorkspaceSessionOwnedError`, and an id that names no stored or live session is refused too. An accounted id whose session no longer exists is left out of the list and removed from the account at the project's next write. `resolveBySession(sessionId)` returns the project that accounts a session, and `resolveByPath(path)` returns the first project in list order whose default environment has that directory as its main directory. `findByMainDirectory(path)` returns all of them, in list order, for a caller that must not let the order choose.

### Hiding and restoring sessions, and removing projects

Hide a session from the grouping when it should stop appearing there: it disappears from the visible list, while its session, history, and place in the project stay intact. A session with running work — its own turn, a running subagent, a background job, or an active reminder — is not hidden underneath that work: the registry refuses with the list of what runs, and a caller that asks to stop the work first has it stopped the way the user's own stop actions do, then hidden. Restore a hidden session when it should appear again: it returns to its recorded position under its project, or to the ungrouped sessions when it belongs to none, and continues the conversation from a regularly ended log. Remove a project when it is no longer needed: it leaves the list, and its folder, files, and session histories are never touched — those sessions become ungrouped. Adding the same directory again afterwards starts a fresh project without the old sessions.

<a id="deleting-sessions"></a>
### Deleting sessions

Delete a session permanently when its history should be gone: the session, every subagent it created, and every side conversation started from it are removed from session persistence and from the project list together. Ordinary forks of the session keep their own copy of the history and stay. A subagent cannot be deleted on its own while the session that created it still exists, and a session that another process has open, such as a terminal or SDK process, is refused before anything changes. While the deletion runs, their live Agents are released and owners such as schedules remove their own data. When the deletion fails, the sessions that still exist keep their archive state and pins. Deletion needs a session persistence backend that supports it; the SQLite backend does not.

Workspace registration does not establish ownership of its directory. A future destructive filesystem action must be separately named, explicitly confirmed, and enforce ownership and safety checks.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the feature and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **A project owns one environment and names no directory.** The project record holds a `defaultEnvironmentId`, the id of the `environments` record the project owns; the directories are in that environment record, and `fs.realpath` is the one canon for every stored resource and every path lookup. The registry's code keeps the ownership one-to-one, without a shared key: it stores a new environment before every project record, deletes the environment after the project record, and has no operation that shares an environment or points a project at another one. Startup fails loud when a project names a missing environment or two projects name the same one, so `environments.require(project.defaultEnvironmentId)` always resolves.
- **Membership is the recorded account.** `sessionIds` lists the accounted ids whose Session header the registry has indexed; an id without one is filtered on read and pruned by the next mutation. `getSessionHeaders()` returns the indexed headers of `sessionIds` in the same order without persistence I/O. The history bootstrap groups stored Sessions by the physical directory of their header `cwd` and skips a `cwd` that does not resolve to a directory.
- **Header-only reads.** Bootstrap and attach read `SessionHeader` fields only; event bodies are never loaded.
- **Multi-write mutations with an explicit marker.** Create and delete persist a `pendingMutation` marker before the environment record, the project record, and the registry order can diverge, so startup resolves exactly the marked operation by removing the project record of the marked id and then every environment record that no project record names, and an unmarked mismatch between the order and the project records fails loud as corruption.
- **Serialized writes.** Registry operations and `environments.setResources` run on one operation chain, so a check and its write cannot interleave with another; entity mutations go through `table.update` on the domain write chain, stamping `updatedAt` and deciding membership, including ownership by another project, at their chain slot.

### API behavior

The API has two owners: `WorkspaceRegistry` creates, orders, and deletes projects with their environments, manages their Session accounting, and pins, unpins, archives, or restores Sessions; the `Workspace` entity exposes the display title, the id of the default environment, and the Session projection; `environments` reads an environment, replaces its resources, and reports unavailable resources. Pinning requires a known, unarchived Session; archiving clears its pin in the same durable write, and restoring does not restore that pin. Per-method contracts live in [src/index.ts](src/index.ts) and [src/entity.ts](src/entity.ts).

Archive admission is a capability seam over two Host events this package declares and dispatches: `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop that work and release what they hold for the Session. `archiveSession(sessionId)` asks the activity waterfall once and rejects a non-empty answer with `WorkspaceActiveSessionError`, whose `activity` lists each family with its items — the keys are the providers' own, merged into `SessionActivityKindMap`, which this package leaves empty; `archiveSession(sessionId, { stopActivity: true })` skips the activity check, writes the archive, and then dispatches the stop event, so the durable archive set already gates every wake the stops induce; a rejecting provider is logged and the archive stays. The call resolves after stop requests and archive follow-up admission; the stopped work settles independently. Both questions come after the existence check and never for an already archived id. The shipped providers are the Agent registry (the running turn), the job registry seam (owned jobs), the Subagent runtime (managed descendants, drained and disposed), and the Schedule plugin (active reminders); a composition without providers archives freely. `archiveAllSessions(workspaceId)` archives every unarchived Session a Workspace accounts in one write that also drops their pins; it asks the activity waterfall for each candidate, rejects with `WorkspaceActiveSessionsError` listing every active Session without writing when any is active, never stops work, and keeps the Workspace and every accounting slot.

`workspace/session-archived` admits optional follow-up work after the durable archive and stop requests. It dispatches inside the registry's write queue, so a listener registers its work and returns; the work itself, and any unbounded I/O it needs, runs afterwards. Providers own cancellation, failure reporting, and disposal of that work; an admission failure is logged without undoing archival. `workspace/session-unarchiving` lets those providers cancel or settle follow-up work before the archive flag is removed. The registry carries no Git cleanup policy.

`deleteSession(sessionId, options?)` permanently deletes a Session and returns the deleted ids, root first. The deletion set follows `parentSession` from the root only into children whose `origin` is `subagent` or `side` ([src/deletion.ts](src/deletion.ts)). Deletions run one at a time on their own chain; only the final registry update enters the registry write queue, so other archive and pin calls do not wait for a release. Before taking locks, the call rejects an unknown root with `WorkspaceUnknownSessionError`, a subagent root whose creator still exists with `WorkspaceSessionDeleteOriginError`, and a backend whose `capabilities().delete` is false with `WorkspaceSessionDeleteUnsupportedError`. It dispatches `workspace/session-stop` once for the whole set (parallel, awaited up to `deleteReleaseTimeoutMs`): listeners stop the members' work, release the live Agents they hold, and record any owner data they need for clean-up; a timeout throws `WorkspaceSessionReleaseTimeoutError`. The registry then takes every member's deletion reservation; a member still owned by another process throws `SessionAlreadyOwnedError`, and either failure releases any reservation already taken and ends the deletion without writing registry state. With every reservation held, an optional `precondition` runs first, so no process can append to a member while it is checked; when it resolves false the call removes nothing, releases the reservations, dispatches no `workspace/session-deleted`, and resolves with no ids, and its rejection rejects the call. After removal, the members that no longer exist leave the header index, their Workspace accounts, and the archive and pin sets in one queued update; members that still exist keep their registry state. The registry then dispatches `workspace/session-deleted` once with the gone members and does not await it; listeners remove their owner data for those members. A deletion that removes no member, including a refused or timed-out one, dispatches no `workspace/session-deleted`. Listener failures of either event are logged and do not fail the deletion. The deletion dispatches no `workspace/session-archived` and asks no activity provider. The registry writes no state while the deletion runs, so admission gates, which read the archive set, do not block its members; work started for a member after its release can make the deletion fail. Stored history is removed descendants first, so a failed child deletion leaves the root as the retry entry. A failure after the reservations are held rejects with `WorkspaceSessionDeleteFailedError`, whose `remainingSessionIds` lists the members that still exist. A deletion interrupted by a process exit is not recovered and dispatches no `workspace/session-deleted`, so owner clean-up for it does not run.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `WorkspaceRegistry` service, header index, version 2 record rewrite, bootstrap, operation serialization |
| [`src/entity.ts`](src/entity.ts) | Package-private `Workspace` implementation and its single `mutate` write path |
| [`src/environments.ts`](src/environments.ts) | Environment store behind `environments`: every read and write of the `environments` table, including the package-private record writes that the registry orders, and resource validation |
| [`src/spec.ts`](src/spec.ts) | Domain declaration: record schemas, registry state, `defineDomain` spec |
| [`src/types.ts`](src/types.ts) | Public `Workspace`, `Environment`, `EnvironmentResource`, `DirectoryResource`, and `EnvironmentStore` types and the id brands |
| [`src/paths.ts`](src/paths.ts) | The `realpath` canon |
| [`src/deletion.ts`](src/deletion.ts) | Deletion set of a Session deletion |

### Durable shape

The registry opens the `workspace` domain (version 3, which also opens version 2 data): a `workspaces` table keyed by `WorkspaceId` whose records hold `title`, `defaultEnvironmentId`, `sessionIds`, and timestamps; an `environments` table keyed by `EnvironmentId`, a generated uuid, whose records hold `resources` (a non-empty list of `{ kind: 'dir', path }`; `kind` names what a resource is, a directory is the only kind, and a record without a known kind is refused when the domain opens) and timestamps, one record for each workspace, named by that workspace's `defaultEnvironmentId`; plus one global state holding `workspaceIds` (the authoritative display order), `archivedSessionIds`, `pinnedSessionIds`, the optional `defaultWorkspaceId` first-use identity, and the optional `pendingMutation` marker. Archive and pin sets contain Session id strings, default to empty, and carry no per-entry objects or timestamps; the pin array keeps the most recently pinned id first. Archiving clears the pin in the same global-state write without changing Workspace membership. Unarchive runs no session-existence probe, because dropping an id from the set cannot introduce an unknown one, while archive verifies the session before adding it.

### Lifecycle

On start, the registry opens the domain, completes a marked mutation if one is pending, rewrites every version 2 record, deletes every environment record that no workspace record names, validates stored state — a workspace that names a missing environment, two workspaces that name the same environment, duplicate session accounts, and order drift all fail loud — and, when not yet initialized, bootstraps history from persisted headers before writing the initialized marker last, so an interrupted bootstrap resumes safely. A fresh empty registry is real once initialized; it never re-bootstraps.

### Failure and recovery

A version 2 record, which owned one directory, becomes a new environment with one resource, under a generated id, and a workspace record that holds that id as `defaultEnvironmentId` in place of the directory; a rewrite that stopped between the two writes repeats both at the next start, which then deletes the environment of the first attempt, and the first write stamps the medium as version 3, which an earlier release refuses ([upgrade guide](../../../docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.md)). A project creation writes its pending marker, then the environment record, the workspace record, and the registry order; a failed write rolls both records and the cache back. A deletion removes the workspace record, then its environment; a failed removal of the workspace record restores the cache and the prior order. When both an operation and its rollback fail, the durable marker still names the interrupted operation, and the next startup removes the workspace record of the marked id and then every environment record that no workspace record names. A committed delete whose environment removal or marker cleanup fails still reports success, and the next startup removes the environment and clears the marker idempotently. Only a creation, a deletion, the version 2 rewrite, or the history bootstrap that stopped halfway leaves an environment record that no workspace record names; pending-mutation recovery deletes every such record, and so does each startup after recovery and the version 2 rewrite.

A Session deletion stores no state of its own. After the stored history is removed, members that no longer exist leave the header index, their Workspace accounts, the archive set, and the pin set; members that still exist keep their registry state. When a process exit or a failed write interrupts this update, Workspace accounts of removed Sessions are filtered on read like other invalid candidates, while their archive and pin entries remain in the stored sets.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when this package's view is not enough: the subsystem reference is the authoritative feature contract, and the Agent Notes record why projects start from session history and why removal is non-destructive.

- [Workspace subsystem](../../../docs/subsystems/workspace.md) — the feature contract for projects and their sessions, and the generated API for the workspace service.
- [Workspace package map](../README.md) — the group's single package and its repository position.
- [domain KV storage Agent Note](../../../.agents/notes/implemented/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — why project records use the domain data form.
- [Session environment decision](../../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.md) — why projects group by id and each owns one saved environment.
- [Workspace UI product-flow Agent Note](../../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md) — how the first start builds projects from session history and how the GUI orders them.
- [permanent Session deletion Agent Note](../../../.agents/notes/implemented/feature/2026-12-03-permanent-session-deletion.md) — why deletion runs as one preparation event, reservation, removal, registry update, and settlement, and which alternatives were rejected.
- [historical Workspace registration deletion decision](../../../.agents/notes/archived/feature/2026-07-27-workspace-registration-deletion.md) — why removing a project never deletes its folder or sessions.

-----

<a id="model-experience"></a>
## Model Experience

### Workspace records and session accounts

#### What the model sees

Nothing. `ctx.workspaceRegistry` serves workspace records to host-side consumers only: the package registers no tools, injects no prompts, and writes no session events, so no request field ever carries this package's data.

#### Token effect

Zero direct tokens on every request.

#### KV Cache effect

Independent of live requests: the package never touches a request prefix, so it cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the project list is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Removal never deletes data** — removing a project leaves its folder, files, and session histories in place; those sessions become ungrouped. Session deletion is the separate `deleteSession` call, and folder removal is absent.
- **A failed deletion does not undo its effects** — when a deletion fails after its reservations are held, the surviving Sessions keep their archive state and pins, but their released Agents, stopped turns, and cancelled background work stay stopped, and owner clean-up already performed stays. When the release times out, the release keeps running in the background and the Session stays write-held until it ends.
- **Deletion does not block admission** — the registry writes no state while a deletion runs, so a fork, resume, or message that starts for a member after its release can make the deletion fail, and a side conversation forked in that window keeps the source's history after the source is deleted.
- **The deletion set is computed once** — a subagent that a running turn creates after the set was computed is not deleted; its log stays in session persistence and can be deleted on its own once the session that created it is gone.
- **Environments are local** — a resource is a directory on a host, but the record stores no host and every resource is on this machine; `EnvironmentResource` is a union by `kind` so that another kind can join it, and it has one member. The [Workspace Controller](../../api/workspace-controller/README.md#environments) replaces an environment's resources over Remote, and the Web application's Edit workspace dialog calls it; a project the Web application creates starts with an environment of one resource.
- **Moving a session between projects is two writes** — `detachSession` on one project and `attachSession` on another; a failure between them leaves the session ungrouped.
- **An environment belongs to one project** — two projects cannot share an environment, so a second project that works in the same directories lists them in its own; removing a project deletes its environment, and with it the list of resources.
- **Resources are not watched** — the registry never checks whether a stored directory still exists; the [session environment plugin](../../session/session-environment/README.md) leaves a missing directory out when it grants a Session its directories.
- **Archive and unarchive enforce different session checks** — a restore only drops an id from the archive set, so an entry whose session is gone still unarchives and leaves no unknown referent; a restore of an id that is not archived resolves without writing, while `archiveSession` rejects a session that is neither live nor persisted.
- **The activity check and the archive write are not one atomic step** — a turn that starts between the providers' answer and the durable write is hidden while running, and every model step whose `agent/pre-step` precedes the write still runs with its tool calls; the API Session Controller's gate ends the first step proposed after the write as `blocked`, so the exposure is bounded by that write's latency, in practice one model step.
- **Re-adding a directory starts fresh** — after removal, adding the same directory again creates a new project with an empty session list; the old sessions do not come back automatically.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Open: the `create(path, title?)` title parameter

The `title` parameter has no production caller since the gateway's create-by-name branch was removed; a code TODO proposes dropping the parameter and its `@param` clause together ([note](../../../.agents/notes/archived/simplification/2026-07-31-one-route-to-add-a-workspace.md)).

</details>
