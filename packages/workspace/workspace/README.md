---
description: "Workspace entity registry (ctx.workspaceRegistry) for hosts choosing, mounting, or debugging durable workspace records, their session membership, and the saved environments they start Sessions in."
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace

English | [中文](README.zh.md)

## Summary

Use this package to keep an ordered, persistent list of projects, the sessions grouped under each, and the saved environments projects start their sessions in. A project names a default environment, which is a host plus ordered folders on it, and holds no directory itself; a session stays in its project whatever directory it works in. Hosts can build project sidebars, hide sessions without deleting histories, and remove projects without deleting folders, files, or sessions. It adds no model-visible surface of its own (the optional [listing tools](../../session-query/tool-session-list/README.md) expose Workspace metadata to models), but requires session persistence and storage backends.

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

### Creating and ordering projects

Create a project from any fully qualified directory that exists: filesystem roots such as `C:\` and ordinary directories are valid. Relative paths, Windows drive-relative paths such as `C:work`, missing paths, and files are rejected without creating a project. The directory becomes the main folder of the project's default environment: the registry reuses the oldest environment whose only folder is that directory, or saves a new single-folder environment named like the project. Creating a project for a directory that a project already starts in returns the first such project in list order, unchanged. Rename a project at any time, and move it to any position in the list:

```text
// Host consumer code, after the composition above is loaded:
const project = await ctx.workspaceRegistry.create('/path/to/dir', 'My Project')
await project.setTitle('Renamed')
ctx.workspaceRegistry.list() // shows the project, newest first
project.defaultEnv.folders[0].path // the directory its new sessions start in
```

### Saved environments

`ctx.workspaceRegistry.envProfiles` reads and writes the saved environments. An environment has a name and at least one folder; the first folder is the main folder, where a new session that uses the environment starts. Folders are stored as physical paths (`fs.realpath`), because the sandbox refuses a write root reached through a symlink, and they may contain each other. Any number of projects may name the same environment.

```text
const stack = await ctx.workspaceRegistry.envProfiles.create({ name: 'Shop stack', folders: ['/code/shop-web', '/code/shop-api'] })
await ctx.workspaceRegistry.envProfiles.update(stack.id, { folders: ['/code/shop-web', '/code/shop-api', '/docs/wiki'] })
await project.setDefaultEnv(stack.id)
```

`update` takes the complete new folder list, the main folder first. A folder the record already stores is kept without a filesystem check, so a list that still names a deleted directory stays valid; a new entry must be an existing directory, and the same directory twice is refused. Changing an environment writes no Session: a Session that follows it copies the new folders when its next turn starts, through the [session environment plugin](../../session/session-env-profile/README.md). Changing the main folder or a project's default environment only moves where later sessions start.

`delete` refuses, with `EnvProfileInUseError` naming the projects, while a project uses the environment as its default. Deleting an environment touches no directory and no Session: a Session that followed it keeps the folders its log records. Removing a project leaves its default environment stored.

<a id="first-use-workspace"></a>
### First-use Workspace

`initializeDefault(resolveDirectory)` initializes the default Workspace without creating a Session. Initial creation requires an empty Workspace registry and no live, persisted, or archived Session, including Sessions without a working directory. The registry checks persistent history directly; an empty visible sidebar is insufficient.

The directory resolver runs inside the mutation queue only when creation is eligible. It returns an absolute path; the registry creates missing parent directories, canonicalizes the path, rechecks Session history, and commits the Workspace with its initialization marker, titled after the requested directory's final segment rather than the canonical one, so a symlink at that path does not retitle the Workspace after its target. An existing directory is reused; a file conflict or directory failure rejects initialization. The [Host controller](../../api/workspace-controller/README.md#first-use-workspace) supplies the Documents path policy.

The first successful registration records its identity durably. Repeated calls return it without resolving a directory again; renaming keeps that identity, and deleting its registration does not permit another automatic creation. Directory or registration failure leaves initialization unset for retry. Directories created before a later failure remain on disk. Once directory resolution succeeds, caller cancellation does not roll back directory creation or registration. The [historical first-use decision](../../../.agents/notes/archived/feature/2026-09-20-default-workspace.md) explains this lifetime.

### Grouping sessions under a project

A session belongs to the project that accounts its id: `attachSession` prepends it, and it appears under that project, newest first. The session's directory decides nothing, so a session keeps its project and order when its directory is missing or when it works in another folder. A session can only belong to one project: attaching one that another project accounts is refused with `WorkspaceSessionOwnedError`, and an id that names no stored or live session is refused too. An accounted id whose session no longer exists is left out of the list and removed from the account at the project's next write. `resolveBySession(sessionId)` returns the project that accounts a session, and `resolveByPath(path)` returns the first project in list order whose default environment has that directory as its main folder.

### Hiding and restoring sessions, and removing projects

Hide a session from the grouping when it should stop appearing there: it disappears from the visible list, while its session, history, and place in the project stay intact. A session with running work — its own turn, a running subagent, a background job, or an active reminder — is not hidden underneath that work: the registry refuses with the list of what runs, and a caller that asks to stop the work first has it stopped the way the user's own stop actions do, then hidden. Restore a hidden session when it should appear again: it returns to its recorded position under its project, or to the ungrouped sessions when it belongs to none, and continues the conversation from a regularly ended log. Remove a project when it is no longer needed: it leaves the list, and its folder, files, and session histories are never touched — those sessions become ungrouped. Adding the same directory again afterwards starts a fresh project without the old sessions.

Workspace registration does not establish ownership of its directory. A future destructive filesystem action must be separately named, explicitly confirmed, and enforce ownership and safety checks.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the feature and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **A project names an environment, never a directory.** The project record holds a `defaultEnvId`; the directory lives in the environment record, and `fs.realpath` is the one canon for every stored folder and every path lookup. The registry validates the reference at startup and refuses to delete a named environment, so `defaultEnv` always resolves.
- **Membership is the recorded account.** `sessionIds` lists the accounted ids whose Session header the registry has indexed; an id without one is filtered on read and pruned by the next mutation. `getSessionHeaders()` returns the indexed headers of `sessionIds` in the same order without persistence I/O. The history bootstrap groups stored Sessions by the physical directory of their header `cwd` and skips a `cwd` that does not resolve to a directory.
- **Header-only reads.** Bootstrap and attach read `SessionHeader` fields only; event bodies are never loaded.
- **Two-write mutations with an explicit marker.** Create and delete persist a `pendingMutation` marker before the record/order pair can diverge, so startup completes exactly the interrupted operation and unmarked divergence fails loud as corruption.
- **Serialized writes.** Registry operations, every environment write, and `setDefaultEnv` run on one operation chain, so a check and its write cannot interleave with another; other entity mutations go through `table.update` on the domain write chain, stamping `updatedAt` and deciding membership, including ownership by another project, at their chain slot.

### API behavior

The API has two owners: `WorkspaceRegistry` creates, orders, and deletes projects, manages their Session accounting, and pins, unpins, archives, or restores Sessions; the `Workspace` entity exposes the display title, the default environment, and the Session projection; `envProfiles` owns the saved environments. Pinning requires a known, unarchived Session; archiving clears its pin in the same durable write, and restoring does not restore that pin. Per-method contracts live in [src/index.ts](src/index.ts) and [src/entity.ts](src/entity.ts).

Archive admission is a capability seam over two Host events this package declares and dispatches: `workspace/session-activity` (waterfall) asks the composed providers what still runs for a Session, and `workspace/session-stop` (parallel) asks them to stop it. `archiveSession(sessionId)` asks the activity waterfall once and rejects a non-empty answer with `WorkspaceActiveSessionError`, whose `activity` lists each family with its items — the keys are the providers' own, merged into `SessionActivityKindMap`, which this package leaves empty; `archiveSession(sessionId, { stopActivity: true })` skips the activity check, writes the archive, and then dispatches the stop event, so the durable archive set already gates every wake the stops induce; a rejecting provider is logged and the archive stays. The call resolves after stop requests and archive follow-up admission; the stopped work settles independently. Both questions come after the existence check and never for an already archived id. The shipped providers are the Agent registry (the running turn), the job registry seam (owned jobs), the Subagent runtime (running descendants), and the Schedule plugin (active reminders); a composition without providers archives freely. `archiveAllSessions(workspaceId)` archives every unarchived Session a Workspace accounts in one write that also drops their pins; it asks the activity waterfall for each candidate, rejects with `WorkspaceActiveSessionsError` listing every active Session without writing when any is active, never stops work, and keeps the Workspace and every accounting slot.

`workspace/session-archived` admits optional follow-up work after the durable archive and stop requests. It dispatches inside the registry's write queue, so a listener registers its work and returns; the work itself, and any unbounded I/O it needs, runs afterwards. Providers own cancellation, failure reporting, and disposal of that work; an admission failure is logged without undoing archival. `workspace/session-unarchiving` lets those providers cancel or settle follow-up work before the archive flag is removed. The registry carries no Git cleanup policy.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `WorkspaceRegistry` service, header index, version 2 record rewrite, bootstrap, operation serialization |
| [`src/entity.ts`](src/entity.ts) | Package-private `Workspace` implementation and its single `mutate` write path |
| [`src/env-profiles.ts`](src/env-profiles.ts) | Package-private environment store behind `envProfiles`, and its folder validation |
| [`src/spec.ts`](src/spec.ts) | Domain declaration: record schemas, registry state, `defineDomain` spec |
| [`src/types.ts`](src/types.ts) | Public `Workspace`, `EnvProfile`, and `EnvProfileStore` interfaces and the id brands |
| [`src/paths.ts`](src/paths.ts) | The `realpath` canon |

### Durable shape

The registry opens the `workspace` domain (version 3, which also opens version 2 data): a `workspaces` table keyed by `WorkspaceId` whose records hold `title`, `defaultEnvId`, `sessionIds`, and timestamps; an `env_profiles` table keyed by `EnvProfileId` whose records hold `name`, `folders`, and timestamps; plus one global state holding `workspaceIds` (the authoritative display order), `archivedSessionIds`, `pinnedSessionIds`, the optional `defaultWorkspaceId` first-use identity, and the optional `pendingMutation` marker. Archive and pin sets contain Session id strings, default to empty, and carry no per-entry objects or timestamps; the pin array keeps the most recently pinned id first. Archiving clears the pin in the same global-state write without changing Workspace membership. Unarchive runs no session-existence probe, because dropping an id from the set cannot introduce an unknown one, while archive verifies the session before adding it.

### Lifecycle

On start, the registry opens the domain, completes a marked mutation if one is pending, rewrites every version 2 record, validates stored state — a missing default environment, duplicate session accounts, and order drift all fail loud — and, when not yet initialized, bootstraps history from persisted headers before writing the initialized marker last, so an interrupted bootstrap resumes safely. A fresh empty registry is real once initialized; it never re-bootstraps.

### Failure and recovery

A version 2 record, which owned one directory, becomes a single-folder environment stored under the workspace's own id and a workspace record that names it; both writes carry the same values when they repeat, so a rewrite that stopped between them finishes at the next start, and the first write stamps the medium as version 3, which an earlier release refuses ([upgrade guide](../../../docs/upgrade-guide/v0.2.3-alpha.4/workspace-default-environment/guide.md)). A project creation writes its new environment before its marker; when a later write of that creation fails, the environment stays stored and the next creation for the directory reuses it. A create or delete whose second write fails rolls the cache and the prior order back; when both the operation and its rollback fail, the durable marker still names the interrupted operation and the next startup completes or rolls it back. A committed delete whose marker cleanup fails still reports success, and the next startup clears the marker idempotently.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when this package's view is not enough: the subsystem reference is the authoritative feature contract, and the Agent Notes record why projects start from session history and why removal is non-destructive.

- [Workspace subsystem](../../../docs/subsystems/workspace.md) — the feature contract for projects and their sessions, and the generated API for the workspace service.
- [Workspace package map](../README.md) — the group's single package and its repository position.
- [domain KV storage Agent Note](../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — why project records use the domain data form.
- [Session environment decision](../../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.md) — why projects group by id and name a saved environment.
- [Workspace UI product-flow Agent Note](../../../.agents/notes/archived/feature/2026-07-25-workspace-ui-product-flow.md) — how the first start builds projects from session history and how the GUI orders them.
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

- **Removal never deletes data** — removing a project leaves its folder, files, and session histories in place; those sessions become ungrouped, and session deletion or folder removal are separate, absent capabilities.
- **Environments are local and have no Remote API** — an environment is a host plus folders on it, but its record stores no host and every environment is on this machine; no shipped client creates or edits one: every project the Web application creates has a single-folder default environment.
- **Moving a session between projects is two writes** — `detachSession` on one project and `attachSession` on another; a failure between them leaves the session ungrouped.
- **Removed projects leave their environment** — a project that was added and removed keeps its default environment stored; adding the same directory again reuses it.
- **Folders are not watched** — the registry never checks whether a stored folder still exists; the [session environment plugin](../../session/session-env-profile/README.md) leaves a missing folder out when it grants a Session its directories.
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
