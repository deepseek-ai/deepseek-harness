# Agent Note: Sessions follow a saved environment, and workspaces group by id

Status: implemented

English | [中文](2026-12-07-session-environment-profiles.zh.md)

## Problem

A workspace was one local directory: it owned the Sessions whose header `cwd` equaled its path, and that directory was the only `workspace-write` root. A project spread over several repositories could only use a common parent directory or full access (Issue #7397). Membership by path comparison meant a Session could not move between groups, and a combination of directories had no place to be saved and reused.

## Decision

Three records replace the one, each with one owner.

- A **saved environment** (`EnvProfile`, in the `env_profiles` table of the `workspace` storage domain) is one host and an ordered list of folders on it, under a name; the first folder is the main folder. Every environment is on this machine, and the record stores no host. Environments are global: any workspace may use one.
- A **workspace** is a title, an ordered account of Session ids, and a default environment. It names no directory. A Session belongs to the workspace that accounts its id, so moving a Session between workspaces changes no directory, permission, or log.
- A **Session** records in its own log which environment it follows and the other directories copied from it, in the optional `envProfile { id, additionalRoots }` of `workspace-root/change`. Its header `cwd` stays the directory it started in.

`@deepseek-ai/dsh-workspace` owns both tables behind one operation queue, so a workspace always names a stored environment and the registry refuses to delete one a workspace names. Domain version 3 opens version 2 data and rewrites each record at startup into a workspace plus a single-folder environment stored under the workspace's id.

### The Session log states facts; grants are registered each time

`workspace-root/change` is one event with one writer, `WorkingDirectoryService`, and every event states the complete state: directory, tool environment, and followed environment. A write changes one part and repeats the others. The Session format version does not change: a reader that ignores `envProfile` sees a Session with one directory.

The log stores which directories the Session has, not a permission. `@deepseek-ai/dsh-session-env-profile` registers the recorded directories through `ctx.sandboxPolicy.registerWritableRoot` at every Agent creation and before every model request, as the [writable-directory decision](2026-10-26-session-writable-directory-effects.md) requires of every runtime grant, so removing the plugin removes the authority.

Before registering, the plugin leaves out a directory that does not exist under its own physical path, a directory inside the Session's main folder, and a directory inside another recorded one. The sandbox keeps rejecting an invalid write root at execution; the plugin never hands it one, so a deleted folder does not fail every confined operation of the Sessions that follow the environment. The model context lists exactly the registered directories.

### Environments reach Sessions at turn start

Saving an environment writes only the environment. At the first step of each turn the plugin compares the Session's record with the registry and writes one event when the set of other folders differs. A Session whose log names no environment adopts the default environment of its workspace when it started in that environment's main folder; this is how Sessions created before the model, and Sessions created by path through the SDK, schedules, or webhooks, come to follow one. A child Agent copies its parent's record at creation.

## Alternatives considered

**Folders on the workspace record.** One workspace could then not hold Sessions that work in different folder sets, and dragging a Session to another workspace would change what it may write. A Session bound to several environments later would have no record to extend.

**A separate `env-profile/bind` event beside an `additionalRoots` field.** It changes one event schema and adds another type for one fact: the folder list is a copy of one environment, so its id belongs beside it.

**Reuse the existing `environment` field.** Its `id` is a host handle and its presence means a remote host is selected, so a local Session that carried it would be read as remote by releases that have the field. One `environment { profileId?, host?, additionalRoots }` object is the target of a later format migration together with remote environments; the host handle that the field holds today becomes that object's `host`.

**Derive a Session's folders from its workspace or from `header.cwd`.** A Session that moved to another workspace, or whose main folder is not the environment's first folder, could not be resolved, and a deleted environment would take the Session's folders with it.

**Freeze the folders at creation.** Every folder change would then need new Sessions to take effect, while the product rule is that a changed environment reaches the Sessions that follow it.

**Apply a saved environment to running turns at once.** A turn would then change its writable set between two tool calls. The turn start is the one point where no call is in flight.

**Check existence inside `ctx.sandboxPolicy.resolve`.** That service keeps execution-world spellings and performs no filesystem I/O, because a path may belong to another host. Relaxing the sandbox's own rejection would also change configured extra roots.

**Reject folders that contain each other.** A parent directory beside one of its repositories is a layout people choose on purpose, so the record keeps what was entered and the overlap is handled at registration.

## Consequences

Several workspaces may start in one directory, so `resolveByPath` returns the first in registry order, and the registry no longer resolves any Session directory at startup after the one-time history bootstrap. Every Session that started in the main folder of its workspace's default environment gains one `workspace-root/change` at its next turn, even when that environment has a single folder; listeners that react to every such event, the retained PTC runtime and the change-request panel, run once more.

Adding a folder to an environment widens the write scope of every Session that follows it, whatever workspace accounts it. A recorded directory that contains the main folder keeps the main checkout writable from a worktree Session. Other directories are shared checkouts: worktrees isolate only the main folder's repository.

An earlier release refuses the version 3 domain. Not built: remote environments, several environments per Session, environment variables, the other directories' instruction files and skills, and file views over more than the current directory.
