# Agent Note: The worktree plugin refuses an execution host for a Session in a checkout

Status: proposed

English | [中文](2026-12-16-worktree-owns-execution-host-refusal.zh.md)

## Problem

A checkout that the [worktree plugin](../../../../packages/experimental/worktree/README.md) creates or enters is a local directory, so the tool calls of a Session that works in one belong on the local machine. [exec-host-policy](../../../../packages/experimental/exec-host-policy/README.md) enforces a wider rule in its place: once a Session's log records a checkout, it refuses every change of the Session's selected host. That rule has the wrong owner:

- **It matches another plugin's records by name.** Its projection compares record types with the literals `plugin:worktree/created` and `plugin:worktree/entered`, so that the package does not depend on the worktree plugin at run time. Only its tests fail when a record is renamed, and nothing notices a record type that the worktree plugin adds.
- **It cannot tell whether the Session is still in the checkout.** Leaving a checkout writes no record, so exec-host-policy knows only that a record exists and refuses for the rest of the Session. A Session that returned to its source checkout still cannot select a host.
- **It applies to two of the three writers.** `workspace-root/change` names the execution host a Session's tool calls run on. `change_host` and `ctx.execHostPolicy.setCurrentHost()` write it through exec-host-policy and refuse. `ctx.workingDirectory.set(agent, path, signal, host)` records the host as given, so a Host operation that uses it is not refused.
- **The writers have no common order.** exec-host-policy appends the event synchronously, while `set` commits at the end of a queued asynchronous operation. A `set` that moves the directory or names a host, and was pending when exec-host-policy selected a host, replaces that selection when it commits.

## Proposal

The plugin that owns checkouts refuses the selection, in the one operation that every selection passes through.

- **One writer.** The [working-directory service](../../../../packages/session/working-directory/README.md) records every `workspace-root/change`. A new `ctx.workingDirectory.setHost(agent, host)` selects a host and keeps the directory: it runs in the same per-Session queue as `set` and `ensure`, passes through `working-directory/access`, reads no file, and queues no notice. `change_host` and `setCurrentHost` call it and no longer append the event, so `setCurrentHost` takes the Session's Agent and returns a promise.
- **The access request names the host (shipped).** The request of `working-directory/access` already carries `host`: the execution host the access would select, `null` for the local machine, and undefined when the access names none. What remains is a listener of the worktree plugin that reads `request.host`.
- **The worktree plugin refuses.** Its `working-directory/access` listener rejects a request that selects an execution host while the directory the Session would work in lies inside a worktree that the Session's log records as created or entered. A rejection leaves the recorded directory and selection unchanged, as for every listener of that event. A Session that left its worktree can select a host again.
- **exec-host-policy drops the rule.** `WorktreeSessionError`, the `worktreeUsed` state of its projection, and the two record names are deleted.
- **Readers of the refusal follow.** `change_host` reports the worktree plugin's error to the model, and the New Session option of the Execution Host bundle maps that error to its `sessionLocked` refusal. Both tell the reader to leave the worktree, where the current message tells them to start a new Session.

Creating or entering a worktree while tool calls run on an execution host is refused by the worktree plugin with `WORKTREE_HOST_UNSUPPORTED`, before request validation, any Git command, or any directory allocation, because a checkout is a directory on the local machine. The refusal lives there because the plugin that owns checkouts decides what its directories require. The list of machines a Session may use, which [A Session's allowed execution hosts](../../implemented/architecture/2026-12-10-session-allowed-execution-hosts.md) records, is unchanged.

## Alternatives considered

**Documenting the unchecked writer and keeping the rule in exec-host-policy.** This is the current state. The record names stay matched as literals, the refusal continues after the Session leaves the checkout, and each new writer of the event has to repeat the check.

**A check inside `ctx.workingDirectory.set()`.** The working-directory service is a release package and depends on neither experimental plugin. A rule about checkouts there would also give the service that records directories a decision about one plugin's directories.

**Giving exec-host-policy the worktree plugin's state.** exec-host-policy would read the `worktree` projection instead of matching names. It would then depend on the worktree plugin, and each further plugin whose directories are local would add another such dependency.

**Selecting a host with `set(agent, current, signal, host)`.** `set` already records a selection without a move. It resolves and reads the directory first, so a selection would fail while the local directory is missing, and a recorded directory in a spelling that is not canonical would be recorded again with a directory notice.

**Refusing for the rest of the Session.** It needs no directory comparison. The worktree plugin knows which directories are its checkouts, and a Session outside them has nothing that requires the local machine.

## Acceptance criteria

- While a Session's directory is inside a worktree its log records, `change_host`, `setCurrentHost`, `setHost`, and a `set` that names an execution host fail with a worktree error and record nothing.
- The same Session selects an execution host after it left the worktree.
- `change_host` and the New Session option report the refusal with the worktree plugin's error, which tells the reader to leave the worktree.
- The source and tests of exec-host-policy name no worktree record.
- The working-directory service is the only writer of `workspace-root/change`, and a `set` and a selection issued together commit in the order of their calls.

## Risks

- `setCurrentHost` changes its signature, which every Host plugin that calls it follows. The exec-host-policy README and the [upgrade guide of its rename](../../../../docs/upgrade-guide/v0.3.0-rc.3/exec-host-policy-rename/guide.md) describe the operation as synchronous and change with it.
- The refusal is raised when the selection commits, so a refused `change_host` has already checked the directory on the host.
- Without the worktree plugin nothing refuses. A composition that reads a log with worktree records but does not load the plugin selects a host for it.
