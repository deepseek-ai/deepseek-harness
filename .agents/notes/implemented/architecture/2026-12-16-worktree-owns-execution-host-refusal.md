# Agent Note: The worktree plugin refuses an execution host for a Session in a checkout

Status: implemented

English | [中文](2026-12-16-worktree-owns-execution-host-refusal.zh.md)

## Problem

A checkout that the [worktree plugin](../../../../packages/experimental/worktree/README.md) creates or enters is a local directory, so the tool calls of a Session that works in one belong on the local machine. A rule in [exec-host-policy](../../../../packages/experimental/exec-host-policy/README.md) that refuses every change of a Session's selected host once its log records a checkout is wider than that, and it has the wrong owner:

- **It matches another plugin's records by name.** Its projection compares record types with the literals `plugin:worktree/created` and `plugin:worktree/entered`, so that the package does not depend on the worktree plugin at run time. Only its tests fail when a record is renamed, and nothing notices a record type that the worktree plugin adds.
- **It cannot tell whether the Session is still in the checkout.** Leaving a checkout writes no record, so exec-host-policy knows only that a record exists and refuses for the rest of the Session. A Session that returned to its source checkout still cannot select a host.
- **It applies to two of the three writers.** `workspace-root/change` names the execution host a Session's tool calls run on. `change_host` and `ctx.execHostPolicy.setCurrentHost()` write it through exec-host-policy and refuse. `ctx.workingDirectory.set(agent, path, signal, host)` records the host as given, so a Host operation that uses it is not refused.
- **The writers have no common order.** A plugin that appends the event synchronously and a `set` that commits at the end of a queued asynchronous operation are unordered: a `set` that moves the directory or names a host, and was pending when the plugin selected a host, replaces that selection when it commits.

## Decision

The plugin that owns checkouts refuses the selection, in the one operation that every selection passes through.

- **One writer.** The [working-directory service](../../../../packages/session/working-directory/README.md) records every `workspace-root/change`. `ctx.workingDirectory.setHost(agent, host)` selects a host and keeps the directory: it runs in the same per-Session queue as `set` and `ensure`, passes through `working-directory/access`, reads no file, and queues no notice. `change_host` and `ctx.execHostPolicy.setCurrentHost()` call it and append nothing themselves, so `setCurrentHost(agent, host)` takes the Session's Agent and returns a promise.
- **The access request names the host.** The request of `working-directory/access` carries `host`: the execution host the access would select, `null` for the local machine, and absent when the access names none. A selection is a request with a `host` and no path.
- **The worktree plugin refuses.** Its `working-directory/access` listener rejects, with `WorktreeError` `WORKTREE_HOST_UNSUPPORTED`, a request that selects an execution host while the directory the Session would work in lies inside a worktree that the Session's log records as created or entered. That directory is the current one for a selection and the requested one for a move. A rejection leaves the recorded directory and selection unchanged, as for every listener of that event. A Session that left its worktree selects a host again.
- **exec-host-policy holds no rule about worktrees.** Its projection folds the allowed hosts and the last directory of each execution host. It reads no worktree record and defines no error for one.
- **The model reads the worktree plugin's error.** `change_host` reports it. The message names the host and the worktree's directory, and tells the model to leave the worktree first.

Creating or entering a worktree while tool calls run on an execution host is refused by the worktree plugin with the same code, before request validation, any Git command, or any directory allocation, because a checkout is a directory on the local machine. Both refusals live there because the plugin that owns checkouts decides what its directories require; together they keep a Session's worktree and its tool calls on one machine. The list of machines a Session may use is a separate decision, which [A Session's allowed execution hosts](2026-12-10-session-allowed-execution-hosts.md) records.

## Alternatives considered

**Documenting the unchecked writer and keeping the rule in exec-host-policy.** The record names stay matched as literals, the refusal continues after the Session leaves the checkout, and each new writer of the event has to repeat the check.

**A check inside `ctx.workingDirectory.set()`.** The working-directory service is a release package and depends on neither experimental plugin. A rule about checkouts there would also give the service that records directories a decision about one plugin's directories.

**Giving exec-host-policy the worktree plugin's state.** exec-host-policy would read the `worktree` projection instead of matching names. It would then depend on the worktree plugin, and each further plugin whose directories are local would add another such dependency.

**Selecting a host with `set(agent, current, signal, host)`.** `set` already records a selection without a move. It resolves and reads the directory first, so a selection would fail while the local directory is missing.

**Refusing for the rest of the Session.** It needs no directory comparison. The worktree plugin knows which directories are its checkouts, and a Session outside them has nothing that requires the local machine.

## Consequences

While a Session's directory is inside a worktree its log records, a selection of an execution host through `change_host`, `setCurrentHost`, or `setHost` fails with `WORKTREE_HOST_UNSUPPORTED` and records nothing, and the same Session selects an execution host after it left the worktree. From any directory, a `set` that names an execution host and a directory inside a recorded worktree fails the same way. The [worktree tests](../../../../packages/experimental/worktree/tests/worktree.spec.ts) pin `setHost` and `set` with the real working-directory service, after a creation, after an entry, and in a fork that inherits the record, for a path that reaches the worktree through a symbolic link or a `..` segment, with the text of the error and with the withdrawal of the refusal when the plugin unloads. The [exec-host-policy tests](../../../../packages/experimental/exec-host-policy/tests/plugin.spec.ts) compose the worktree plugin and pin the error that `change_host` reports to the model and to a `run_code` program, and that `setCurrentHost` rejects with. The recorded scenario [`worktree-change-host`](../../../../snapshots/session/worktree-change-host/session.v4.jsonl) replays the refusal the model reads and the selection after the Session left the worktree.

The source and tests of exec-host-policy name no worktree record, and its source does not import the worktree plugin. Its tests also pin that `setCurrentHost` and `change_host` fail with the error any `working-directory/access` listener throws and record nothing. The `execHostPolicy` projection carries state version 3, so a stored row of an earlier version is folded from the log again.

The working-directory service is the only writer of `workspace-root/change`, and a `set` and a selection issued together commit in the order of their calls; the [working-directory tests](../../../../packages/session/working-directory/tests/working-directory.spec.ts) pin the order. A selection is an access: every `working-directory/access` listener runs for it, and a caller must not select from a listener of the same Session, where the call would wait for the access it runs in.

`setCurrentHost(agent, host)` takes the Session's Agent and returns a promise, so a Host plugin that calls it holds the Agent and awaits the call. The [upgrade guide of the package's rename](../../../../docs/upgrade-guide/v0.3.0-rc.3/exec-host-policy-rename/guide.md) records the signature.

The refusal is raised in the access that would record the selection, so a refused `change_host` has already checked the directory on the host.

Without the worktree plugin nothing refuses: a composition that reads a log with worktree records but does not load the plugin selects a host for it. With the plugin, a Session whose directory is in a worktree that its log does not record selects an execution host. In the `parameter` and `prefix` styles a call names its host and records no selection, so no access carries that host.
