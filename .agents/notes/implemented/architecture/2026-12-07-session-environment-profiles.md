# Agent Note: Sessions follow a saved environment, and workspaces group by id

Status: implemented

English | [中文](2026-12-07-session-environment-profiles.zh.md)

## Problem

A workspace was one local directory ([registry decision](2026-07-24-domain-kv-storage-and-workspace.md)): it owned the Sessions whose header `cwd` equaled its path, and that directory was the only `workspace-write` root. A project spread over several repositories could only use a common parent directory or full access (Issue #7397). Membership by path comparison meant a Session could not move between groups, and a combination of directories had no place to be saved.

## Decision

Three records replace the one, each with one owner.

- A **saved environment** (`Environment`, in the `environments` table of the `workspace` storage domain) is an ordered list of resources. A resource carries a `kind`, and the only kind is `dir`, a directory on a host; every resource is on this machine, and the record stores no host. The discriminant is stored from the first release of the table, so a later kind or a host on a directory needs no guess about what an earlier record is. The first resource is the main directory.
- A **workspace** is a title, an ordered account of Session ids, and a default environment that it owns and names by `defaultEnvironmentId`. It names no directory. A Session belongs to the workspace that accounts its id, so the account compares no directory and changes no permission or log.
- A **Session** names in its own log the environment it follows, by id, in the `environment/change` event. The environment's directories stay in the environment record. The Session's header `cwd` stays the directory it started in.

### A workspace owns one environment

A Session does not choose an environment: it follows the default environment of the workspace it is created in. The environment has an id of its own, and the workspace record names it by `defaultEnvironmentId`. The registry creates the environment with the workspace, deletes it with the workspace, and exposes no operation that shares an environment, points a workspace at another one, or creates or deletes one on its own, so every workspace owns exactly one. The Session's log names the environment by id, not the workspace: membership stays a grouping, and a workspace with several environments, an environment that workspaces share, or a Session that chooses its environment later changes the registry, not the Session logs.

`@deepseek-ai/dsh-workspace` owns both tables behind one operation queue and writes the two records of a workspace under one recoverable marker, so every workspace names a stored environment; startup deletes an environment that no workspace names and refuses a state in which two workspaces name the same one. The public `EnvironmentStore` has one write, which replaces the resource list; the registry creates, deletes, and migrates environment records together with their workspace records. Domain version 3 opens version 2 data and rewrites each record at startup into a workspace plus a new environment with one resource.

### The Session log names the environment; grants are registered each time

`environment/change` is an event of its own whose only member is the environment id. `@deepseek-ai/dsh-session-environment` declares it, folds it into a host-only projection, and is its only writer. `workspace-root/change` keeps the fields and the writers it had, so a directory move or an execution host selection neither carries nor drops the record. The Session format version does not change: the event is required on read, and a release that does not know the type refuses the log.

The log stores which environment the Session follows, neither its directories nor a permission. `@deepseek-ai/dsh-session-environment` lists the environment's directories from the registry when an Agent is created and when a turn starts, and registers them through `ctx.sandboxPolicy.registerWritableRoot` at every Agent creation and before every model request, as the [writable-directory decision](2026-10-26-session-writable-directory-effects.md) requires of every runtime grant, so removing the plugin removes the authority.

Before registering, the plugin leaves out a directory that does not exist under its own physical path, a directory inside the Session's main folder, and a directory inside another listed one. The sandbox keeps rejecting an invalid write root at execution; the plugin never hands it one, so a deleted directory does not fail every confined operation of the Sessions that follow the environment. The model context lists exactly the registered directories. That decision rejects an invalid root because skipping it would run with permissions other than those requested; here the request itself, the registration and the sentence the model reads, names only the directories that pass, so nothing requested is skipped.

### Environments reach Sessions at turn start

Replacing an environment's resources writes only the environment. A Session that follows it takes the new list at the first step of its next turn and writes no event; the plugin keeps the list of the running turn in memory. A Session whose log names no environment records one at the first step of a turn: the default environment of the workspace that accounts it, wherever the Session started, or, because no workspace accounts a child Agent's Session, the environment that the log of the child's creator names. Sessions created in a workspace, Sessions stored before the model, and imported Sessions all come to follow an environment this way; joining a workspace writes nothing. No operation removes or replaces a recorded environment, so the plugin handles no second record; an operation that lets a Session change its environment adds that handling with its writer.

### Clients read environments as a collection of their own

The workspace follow stream delivers environments beside the workspace rows, not inside them: a `WorkspaceView` names its environment by `defaultEnvironmentId`, the baseline and the `environment` and `environmentRemoved` increments carry the environment records, and the Client holds them in `ctx.workspaces.environments`. The Remote write, `workspace/updateEnvironment`, names an environment and no workspace. The stream and the write carry the registry's `EnvironmentResource` values, so a read, a write, and the stored record name a resource's `kind` in one type, and a further kind reaches Clients without another wire value. The Edit workspace dialog edits a workspace's folders through that write, so the workspace's editor is also the environment's editor. `remoteAccess` has no environment resource: a caller of the stream receives the environments of the workspaces delivered to it, and the write is decided on the `global` resource.

## Alternatives considered

**Global environments that a Session chooses.** Environments that any workspace may use, and that a Session picks at creation, put a second choice on every creation screen and need an editor of their own. A workspace that owns its environment needs one editor, the workspace's. The price is that a second workspace cannot reuse a combination of directories.

**Resources on the workspace record.** The Session's log would then name a workspace, and accounting the Session in another workspace would change what it may write. Sharing an environment between workspaces later would need a new record and a change of every log.

**Store the environment under the workspace's id.** One-to-one ownership would then hold without a reference, but a workspace with several environments, or an environment that workspaces share, would need the reference added and every stored record rewritten. The explicit `defaultEnvironmentId` keeps both open; the registry's operations keep today's rule.

**Embed the resources in the Client's workspace row.** One-to-one ownership allows it, and a Client would read one value where it now joins two. An environment that workspaces share, or that a Session chooses, would then need a new wire value and a change of every Client consumer. The separate collection carries the reference the registry stores, so those changes add operations and keep the wire values.

**Record the environment in `workspace-root/change`.** That event states the directory and the execution host, so every writer of it would have to repeat the environment or drop it; the service would become its only writer, and the execution-host plugin would write through it. Release 0.2.3-alpha.4 also stored the execution host under a member named `environment`, so readers would tell two values apart by their members. An event of its own leaves `workspace-root/change` and its writers as they are.

**Copy the environment's directories into the Session log.** A Session would then keep its other directories after its environment is deleted and where no registry is mounted. The copy has to be compared with the registry and rewritten at every turn, and a deleted workspace would leave its Sessions with a writable list that no screen shows or edits. The id keeps one stored copy of the list; the price is that a Session loses its other directories with its environment.

**Put the followed environment into the existing `host` field.** Its `id` is an execution host handle and its presence means a remote host is selected, so a local Session that carried it would be read as remote. The field names where tool calls run; the followed environment is a second fact.

**Derive the environment from the Session's workspace, without a record.** No workspace accounts a child Agent's Session, so it could not be resolved, and a log would not state which environment a past turn used. The recorded id is decided once.

**Follow an environment only when the Session started in its main directory.** A Session stored before the model, or imported, would stop qualifying once its workspace got another main directory, while a Session created afterwards in the same workspace would qualify, and no screen shows the difference. Membership alone decides; the price is that a member that started in none of the environment's directories gains all of them.

**Record the environment when the Session joins its workspace.** The registry would announce every join and await the plugin's write, and the plugin would keep two write paths that race when a turn starts during a join. The join mattered only under the main-directory condition, which a change between creation and the first message could defeat. Membership is the same at the first step of the first turn, so one write path remains.

**Declare the event in the working-directory service.** The service would gain a read and a write method that only this plugin calls, and the subagent manager would copy the record at delegation. The plugin is the only reader and writer, so it owns the event, its projection, and the copy for a child; removing the plugin removes every use of the record.

**Record an explicit "follows no environment" state.** Nothing removes a Session from its environment, so the event has no empty value. With one, an absent record would have two meanings, never recorded and removed on purpose, and the first-turn rule would bind a Session that was meant to stay unbound.

**Freeze the directories at creation.** Every resource change would then need new Sessions to take effect, while the product rule is that a changed environment reaches the Sessions that follow it.

**Apply a changed environment to running turns at once.** A turn would then change its writable set between two tool calls. The turn start is the one point where no call is in flight.

**Check existence inside `ctx.sandboxPolicy.resolve`.** That service keeps execution-world spellings and performs no filesystem I/O, because a path may belong to another host. Relaxing the sandbox's own rejection would also change configured extra roots.

**Reject resources that contain each other.** A parent directory beside one of its repositories is a layout people choose on purpose, so the record keeps what was entered and the overlap is handled at registration.

## Consequences

Several workspaces may start in one directory and may hold one title, so a workspace is identified by its id alone. A caller that places work in a workspace stores that id: a scheduled task's creation target ([schedule storage](2026-09-16-host-schedule-storage.md), now domain version 3) and a webhook Session request name `workspaceId`, and neither lets the registry order choose among workspaces that start in one directory. `resolveByPath` returns the first in registry order and remains for adding a workspace over a directory, which returns the workspace already there; `findByMainDirectory` returns all of them for callers that must not choose. A scheduled task stores its destination by kind, so a directory that version 3 stores names no workspace, while a directory from an earlier version keeps its form and is given its workspace's id task by task, whenever a Host start finds exactly one workspace that starts there. A delivery to a target that names a workspace requires the Session to be a member first, because membership decides which environment the Session follows. The registry resolves no Session directory at startup after the one-time history bootstrap. Every Session that a workspace accounts gains one `environment/change` at the first step of its next turn, even when that environment has one resource.

Adding a resource to an environment widens the write scope of every Session that follows it, whatever workspace accounts it. Deleting a workspace deletes its environment: a Session that followed it keeps the record and its own directory, and has no other directory. A composition that mounts no workspace registry gives a Session no other directory either. A directory of the environment that contains the main folder keeps the main checkout writable from a worktree Session. Other directories are shared checkouts: worktrees isolate only the main folder's repository.

A Peer that may follow a workspace reads the directory paths of its environment. A Peer other than the owner that may rename a workspace needs a `global` role as well to change its folders.

An earlier release refuses the version 3 domain and a Session log that holds `environment/change`. Not built: resources on another host, which add a kind or a host to the environment's resources and leave the Session's record as it is; a Session that switches its environment, which writes another `environment/change`; several environments per workspace, a choice of environment at Session creation, environment variables, the other directories' instruction files and skills, and file views over more than the current directory.
