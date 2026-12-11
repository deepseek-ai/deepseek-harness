---
description: "Run a Session's tool calls on one registered execution host, in a directory chosen while starting the Session."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-exec-host

English | [中文](README.zh.md)

## Summary

Enable **Host** to add an option to the New Session row that runs the Session's tool calls on a registered execution host, in a directory chosen there. It registers each concrete `Host` alias in the user's SSH configuration, so `Host dev` is enough to run tools on `dev`. Opening a host shows the connection stage, a progress bar and a diagnostic log before the directory browser. The rest of the window keeps showing the local project: the file tree, terminals, and diffs do not move. Shipped profiles leave the bundle disabled.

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

Add `@deepseek-ai/dsh-client-ui-exec-host` to `dsh.profile.bundles` in the target [profile](../../boot/app-boot/README.md#profiles)'s `package.json`. **Plugins** has no card for it, also while it is enabled, so the configuration is the only switch.

The bundle inserts four plugin rows, each without configuration:

| Row id | Package | Role |
|---|---|---|
| `exec-host` | [`@deepseek-ai/dsh-exec-host`](../exec-host/README.md) | Execution-host registry and remote execution |
| `exec-host-ssh-config` | [`@deepseek-ai/dsh-exec-host-ssh-config`](../exec-host-ssh-config/README.md) | One execution host for each concrete `Host` alias in `~/.ssh/config`, named after the alias |
| `exec-host-policy` | [`@deepseek-ai/dsh-exec-host-policy`](../exec-host-policy/README.md) | The Session's recorded selection, and routing of the tool calls that support execution hosts, in the default switch style |
| `client-ui-exec-host` | This package | The New Session option and the Session panel row |

With `Host dev` in `~/.ssh/config`, adding the bundle is the whole setup: start a **New Session**, choose `dev`, choose a directory, and the Session's tool calls run there. Choosing a host opens the SSH connection before the directory browser. Each destination needs an SSH server and a login shell supported by the [SSH provider](../exec-host-ssh/README.md#node-runtime), which uses a compatible Node on the destination's `PATH` and installs Node for recognized targets when there is none. The host key must already be in `known_hosts` or pinned in `ssh.hostKeys`; see the [SSH configuration provider](../exec-host-ssh-config/README.md#use-this-package). A profile patch changes discovery on the `exec-host-ssh-config` row, for example to name a Node executable outside the remote `PATH` or to list only some aliases:

```yaml
- id: exec-host-ssh-config
  config:
    hosts: [dev]
    ssh:
      node: /opt/node/bin/node
```

With an execution host registered, start a **New Session** and open the option at the right of the composer row, which shows **Local machine** until a host is chosen. The menu first states where tool calls run now, then lists the local machine and the registered execution hosts. Choosing a host closes the menu and starts opening its connection. A connection that does not settle promptly shows a dialog with the current stage over a progress bar and the diagnostic log, which can be copied and scrolls with its newest line in view; **Cancel** aborts it, and a failure keeps the dialog with a localized reason, the log, and **Retry**. A connection already open passes straight to the browser, and a fast failure still opens the failure dialog. The first connection installs the execution service on the destination, and Node when its `PATH` has no compatible one, so it can take a while. After the connection opens, the app shows this app's directory browser on that host, starting at that host's home directory; **Open** records the directory the browser shows, and **Cancel** leaves the previous selection alone.

The browser is the one that picks a local workspace directory, so the selection navigates the same way: breadcrumbs, the parent level, typing a path, a hidden-file toggle, and a child list that scrolls. A directory this execution host does not have opens nothing, and the browser reports it in its own error surface, where editing the path is the way to a directory the host does have. The browser's **New folder** action is absent here, because an execution host has no way to create one.

To return, open the option and choose **Local machine**. The Session's local directory and its worktree are never touched by this option, and a profile that registers no execution host shows the option only while a selection remains to be undone.

Tool calls then execute on the chosen execution host. Files, shell commands, and searches run there through the host's own filesystem and permissions; the Session log, the Web UI, and the model stay on the Host.

The **Environment** section of the Session panel names where the open Session's tool calls run now: the execution host and its directory, or **Local machine**, in a row under the working folder. It follows the Session's log, so a selection made by the option or by the model's `change_host` shows there as it commits, and a host the Host no longer lists keeps its handle. Like the option, the row shows nothing while no execution host is registered and nothing is selected.

The bundle leaves `allowHostSwitch` of the `exec-host-policy` row at its default, `false`, so the model has no `change_host` tool and a person chooses the execution host in this option. A deployment that also lets the model switch hosts sets `allowHostSwitch: true` on that row in its profile patch; `change_host` then commits the same recorded selection.

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host half registers a Typert Remote service named `execHostOption` with five methods:

| Method | Behavior |
|---|---|
| `state(session, signal)` | Lists the execution hosts `ctx.execHosts` registers and the selection `ctx.workingDirectory.host(session)` reads from the Session's log. A Host without the exec-host-policy service lists no hosts and no selection, which leaves the option hidden. |
| `connect(handle, signal)` | A stream method that opens or reuses the execution host's connection without reading a directory, so the connection can finish before the browser opens. It yields each stage the open enters and each line of its diagnostic log, starting with the stage an open already in flight is in, and ends once the connection is open, at once when it already is. An unavailable host or setup failure ends the stream with `execHostOption/unavailable`, and an unknown handle with `execHostOption/unknown-host`. |
| `listDirectories(handle, path, signal)` | Lists one directory of an execution host through `ExecHostFiles` over `ctx.execHosts` (or that host's home directory when `path` is omitted): the canonical path, the host's home anchor, its breadcrumb ancestry from the host's own root, and the direct subdirectories in name order. A failed directory read reports the directory above the requested path, read in the syntax that path shows; a failure before a path is resolved reports `execHostOption/unavailable`. |
| `setSelection(session, handle, cwd, signal)` | Reads the directory on the execution host as `listDirectories` does, which gives its canonical path and refuses a missing path or a file. It then makes that host the Session's only allowed host with `ctx.execHostPolicy.setAllowedHosts()` and selects it with `setCurrentHost()`, which appends the Session's `workspace-root/change` with the Session's unchanged local `cwd`. When the service refuses the selection, the Remote records the earlier allowed hosts again. |
| `clearSelection(session, signal)` | Makes the local machine the Session's only allowed host and selects it through the same two calls, which appends a `workspace-root/change` without a `host`. |

This package writes neither the allowed hosts nor `workspace-root/change` itself: the exec-host-policy service owns both, so the model's `change_host` and this option commit the same selection, and the Session's `workingDirectory.host(session)` projection answers both.

Failures use the Remote error codes `execHostOption/unknown-host`, `execHostOption/not-a-directory` for a missing directory, `execHostOption/unavailable` for an unavailable execution host or required Host service, and `execHostOption/refused` for a selection the exec-host-policy service refuses. Every `refused` error carries the refusal type, such as a Session that has used the worktree plugin, and a recognized setup failure on `unavailable`, such as a missing remote Node, also carries its reason. The option and its directory browser turn each reason into localized recovery instructions; the original Host diagnostic stays on the Remote error and is not rendered in this UI.
Failures use the Remote error codes `execHostOption/unknown-host`, `execHostOption/not-a-directory` for a missing directory, `execHostOption/unavailable` for an unavailable execution host or required Host service, and `execHostOption/refused` for a selection the tool-exec-host service refuses. Every `refused` error carries the refusal type, such as a Session that has used the worktree plugin, and a recognized setup failure on `unavailable`, such as a missing remote Node, also carries its reason. The option and its directory browser turn each reason into localized recovery instructions; the connection dialog also shows the raw diagnostic in its log and keeps the failed attempt's log until retry or cancel.

The browser half contributes one entry to `conversation.hero.options` with the id `remote-exec-host` and one row to `conversation.session.panel.environment.row` with the id `exec-host.execution` at order 10, between the working folder row and the checkout rows. It keeps one controller for each Session they show, shared by the option and the row, and hides the option until the Host describes that Session and while no execution host is registered and nothing is selected. The option keeps one connection attempt at a time as its own state: the stage the `connect` stream reported last and at most 200 log lines. The connection dialog renders that attempt after a short delay so a connection that is already open does not flash a modal; a failure reports its localized reason, and cancel, another choice in the menu, or unmounting aborts the Remote call. Its copy lives in `locale/*.json` for the plugin card and in a typed dictionary for the option itself. The directory dialog is not bundled here: the option renders the reusable `directory.browser.dialog` Factory of [`ui-directory-picker-browse`](../../client/ui-directory-picker-browse/README.md) through the slot renderer and supplies its own host listing call, so the dialog's labels come from that package's locale namespace and the option loads whichever directory picker the Host mounts.

<a id="further-exploration"></a>
## Further Exploration

- [Tool execution hosts](../exec-host-policy/README.md) own the recorded selection, the `change_host` tool, and the execution-host registry the tools run on.
- [SSH configuration discovery](../exec-host-ssh-config/README.md) decides which aliases become execution hosts and how they connect.
- [Execution hosts](../exec-host/README.md) provide the daemons behind the execution hosts they register, and their providers decide which machines are registered.
- [Conversation slots](../../client/ui-conversation/README.md) declare the New Session row this option joins.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [`exec-host-policy` plugin](../exec-host-policy/README.md#model-experience), which runs supported tool calls on the chosen execution host and, under this bundle's default settings, makes that host the model's only machine: the model's working directory is the chosen directory, its context names no host, and the skills whose resources are on this machine give way to the host's own.

#### KV Cache effect

The option itself sends no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One execution host per Session** — a Session runs on one execution host at a time. Selecting another host, or the local machine, replaces the Session's allowed hosts with that one machine; running each tool call on its own host is the `parameter` style of the exec-host-policy plugin, which this option does not present.
- **No selection after a worktree** — the exec-host-policy service refuses a host change for a Session that has used the worktree plugin. The option keeps that reason pinned under the rows, and starting a new Session is the way to choose an execution host.
- **No folder creation on an execution host** — the browser's **New folder** action needs an execution host that can create a directory, which this release does not provide, so the action is absent.
- **A failed read hides the option** — when the Host cannot describe the Session, the option shows nothing. An operation the person starts reports its failure inside the menu; the initial read has no surface to report in.
- **No host-key confirmation** — nothing in this composition asks a person to trust an unknown host key, so reading the directories of a host whose key is in neither `known_hosts` nor `ssh.hostKeys` fails with a localized notice that the key is untrusted. Connecting once with `ssh` records the key.
- **Shell commands need a sandbox runner on the host** — under **Workspace Write** or **Read Only**, a `bash` command on an execution host without a usable sandbox runner, such as `bwrap` on Linux, fails instead of running unconfined; **Full access** runs it. File tools run under the host's own file guard. The [exec-host-policy limitations](../exec-host-policy/README.md#known-limitations-and-deferred-work) state the rule.
- **Every concrete alias is listed** — discovery registers each concrete `Host` alias of `~/.ssh/config`, including hosts that cannot run the daemon; such a host fails when the option reads its directories. The `hosts` allowlist of the `exec-host-ssh-config` row narrows the list.
- **No host-key confirmation** — nothing in this composition asks a person to trust an unknown host key, so connecting to a host whose key is in neither `known_hosts` nor `ssh.hostKeys` fails with a localized notice that the key is untrusted. Connecting once with `ssh` records the key.
- **Every concrete alias is listed** — discovery registers each concrete `Host` alias of `~/.ssh/config`, including hosts that cannot run the daemon; such a host fails when the option connects to it. The `hosts` allowlist of the `exec-host-ssh-config` row narrows the list.
- **Only stages reach the progress bar** — a stage's work has no byte-level progress, so the bar advances when the connection enters the next stage. A long download keeps the bar where it is while the log reports what the stage does.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
