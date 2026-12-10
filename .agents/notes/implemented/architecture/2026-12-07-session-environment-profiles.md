# Agent Note: Sessions follow a saved environment, and workspaces group by id

Status: implemented

English | [中文](2026-12-07-session-environment-profiles.zh.md)

## Problem

A workspace was one local directory: it owned the Sessions whose header `cwd` equaled its path, and that directory was the only `workspace-write` root. A project spread over several repositories could only use a common parent directory or full access (Issue #7397). Membership by path comparison meant a Session could not move between groups, and a combination of directories had no place to be saved.

## Decision

Three records replace the one, each with one owner.

- A **saved environment** (`Environment`, in the `environments` table of the `workspace` storage domain) is an ordered list of resources. A resource carries a `kind`, and the only kind is `dir`, a directory on a host; every resource is on this machine, and the record stores no host. The discriminant is stored from the first release of the table, so a later kind or a host on a directory needs no guess about what an earlier record is. The first resource is the main directory.
- A **workspace** is a title, an ordered account of Session ids, and a default environment that it owns and names by `defaultEnvironmentId`. It names no directory. A Session belongs to the workspace that accounts its id, so the account compares no directory and changes no permission or log.
- A **Session** records in its own log which environment it follows and the other directories copied from it, in the optional `environment { id, additionalRoots }` of `workspace-root/change`. Its header `cwd` stays the directory it started in.

### A workspace owns one environment

A Session does not choose an environment: it follows the default environment of the workspace it is created in. The environment has an id of its own, and the workspace record names it by `defaultEnvironmentId`. The registry creates the environment with the workspace, deletes it with the workspace, and exposes no operation that shares an environment, points a workspace at another one, or creates or deletes one on its own, so every workspace owns exactly one. The Session's log names the environment by id, not the workspace: membership stays a grouping, and a workspace with several environments, an environment that workspaces share, or a Session that chooses its environment later changes the registry, not the Session logs.

`@deepseek-ai/dsh-workspace` owns both tables behind one operation queue and writes the two records of a workspace under one recoverable marker, so every workspace names a stored environment; startup deletes an environment that no workspace names and refuses a state in which two workspaces name the same one. Its only environment write replaces the resource list. Domain version 3 opens version 2 data and rewrites each record at startup into a workspace plus a new environment with one resource.

### The Session log states facts; grants are registered each time

`workspace-root/change` is one event with one writer, `WorkingDirectoryService`, and every event states the complete state: directory, execution host, and followed environment. A write changes one part and repeats the others. The Session format version does not change: a reader that ignores `environment` sees a Session with one directory.

The log stores which directories the Session has, not a permission. `@deepseek-ai/dsh-session-environment` registers the recorded directories through `ctx.sandboxPolicy.registerWritableRoot` at every Agent creation and before every model request, as the [writable-directory decision](2026-10-26-session-writable-directory-effects.md) requires of every runtime grant, so removing the plugin removes the authority.

Before registering, the plugin leaves out a directory that does not exist under its own physical path, a directory inside the Session's main folder, and a directory inside another recorded one. The sandbox keeps rejecting an invalid write root at execution; the plugin never hands it one, so a deleted directory does not fail every confined operation of the Sessions that follow the environment. The model context lists exactly the registered directories.

### Environments reach Sessions at turn start

Replacing an environment's resources writes only the environment. At the first step of each turn the plugin compares the Session's record with the registry and writes one event when the set of other directories differs. A Session records the default environment of its workspace when it joins the workspace, if it started in that environment's main directory: the registry announces the join and awaits the plugin's write, so the record exists before the first turn. A Session whose log names no environment at the first step of a turn adopts one by the same rule; this is how Sessions stored before the model, and Sessions that joined a workspace without a live Agent, come to follow one. No operation removes a recorded environment. A child Agent copies its parent's record at creation.

## Alternatives considered

**Global environments that a Session chooses.** Environments that any workspace may use, and that a Session picks at creation, put a second choice on every creation screen and need an editor of their own. A workspace that owns its environment needs one editor, the workspace's. The price is that a second workspace cannot reuse a combination of directories.

**Resources on the workspace record.** The Session's log would then name a workspace, and accounting the Session in another workspace would change what it may write. Sharing an environment between workspaces later would need a new record and a change of every log.

**Store the environment under the workspace's id.** One-to-one ownership would then hold without a reference, but a workspace with several environments, or an environment that workspaces share, would need the reference added and every stored record rewritten. The explicit `defaultEnvironmentId` keeps both open; the registry's operations keep today's rule.

**A separate `environment/bind` event beside an `additionalRoots` field.** It changes one event schema and adds another type for one fact: the directory list is a copy of one environment, so its id belongs beside it.

**Put the followed environment into the existing `host` field.** Its `id` is an execution host handle and its presence means a remote host is selected, so a local Session that carried it would be read as remote. The field names where tool calls run; the followed environment is a second fact, recorded beside it.

**Derive a Session's directories from its workspace or from `header.cwd`.** A Session that another workspace accounts, or whose main folder is not the environment's first resource, could not be resolved, and a deleted environment would take the Session's directories with it.

**Decide a new Session's environment at its first turn.** The decision compares the environment's main directory with the directory the Session started in, and both the main directory and the workspace can change between creation and the first message. A Session created in a workspace whose environment then got another main directory never followed it, and gained no other directory. The join is the moment the choice is known, so the record is written there; the first-turn rule remains for logs that hold no record.

**Record an explicit "follows no environment" state.** Nothing removes a Session from its environment, so `setEnvironment` takes no empty value. With one, an absent record would have two meanings, never recorded and removed on purpose, and the first-turn rule would bind a Session that was meant to stay unbound.

**Freeze the directories at creation.** Every resource change would then need new Sessions to take effect, while the product rule is that a changed environment reaches the Sessions that follow it.

**Apply a changed environment to running turns at once.** A turn would then change its writable set between two tool calls. The turn start is the one point where no call is in flight.

**Check existence inside `ctx.sandboxPolicy.resolve`.** That service keeps execution-world spellings and performs no filesystem I/O, because a path may belong to another host. Relaxing the sandbox's own rejection would also change configured extra roots.

**Reject resources that contain each other.** A parent directory beside one of its repositories is a layout people choose on purpose, so the record keeps what was entered and the overlap is handled at registration.

## Consequences

Several workspaces may start in one directory and may hold one title, so a workspace is identified by its id alone. A caller that places work in a workspace stores that id: a scheduled task's creation target and a webhook Session request name `workspaceId`, and neither lets the registry order choose among workspaces that start in one directory. `resolveByPath` returns the first in registry order and remains for adding a workspace over a directory, which returns the workspace already there. The registry resolves no Session directory at startup after the one-time history bootstrap. Every Session that started in the main directory of its workspace's default environment gains one `workspace-root/change` at its next turn, even when that environment has one resource; the retained PTC runtime, which releases its environment after every such event, does so once more.

Adding a resource to an environment widens the write scope of every Session that follows it, whatever workspace accounts it. Deleting a workspace deletes its environment: a Session that followed it keeps the directories its log records and copies no further change. A recorded directory that contains the main folder keeps the main checkout writable from a worktree Session. Other directories are shared checkouts: worktrees isolate only the main folder's repository.

An earlier release refuses the version 3 domain. Not built: resources on another host, which turn `environment.additionalRoots` into `environment.resources: { host?, path }[]` and leave the rest of the event as it is; several environments per workspace or per Session, a choice of environment at Session creation, environment variables, the other directories' instruction files and skills, and file views over more than the current directory.
