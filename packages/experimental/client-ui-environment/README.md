---
description: "Run a Session's tool calls in one registered execution environment, in a directory chosen while starting the Session."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-environment

English | [中文](README.zh.md)

## Summary

Enable **Environment** to add an option to the New Session row that runs the Session's tool calls in one registered execution environment, in a directory chosen in that environment. The bundle registers one environment for each concrete `Host` alias in the user's SSH configuration, so `Host dev` there is enough to run a Session's tools on `dev`. The rest of the window keeps showing the project on the local machine: the file tree, terminals, and diffs do not move. Shipped profiles leave the bundle disabled.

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

Add `@deepseek-ai/dsh-client-ui-environment` to `dsh.profile.bundles` in the target [profile](../../boot/app-boot/README.md#profiles)'s `package.json`. **Plugins** has no card for it, also while it is enabled, so the configuration is the only switch.

The bundle inserts four plugin rows, each without configuration:

| Row id | Package | Role |
|---|---|---|
| `environment` | [`@deepseek-ai/dsh-environment`](../environment/README.md) | Execution-environment registry and remote execution |
| `environment-ssh-config` | [`@deepseek-ai/dsh-environment-ssh-config`](../environment-ssh-config/README.md) | One environment for each concrete `Host` alias in `~/.ssh/config`, named after the alias |
| `tool-environment` | [`@deepseek-ai/dsh-tool-environment`](../tool-environment/README.md) | The Session's recorded selection, and routing of the tool calls that support environments, in the default switch style |
| `client-ui-environment` | This package | The New Session option and the Session panel row |

With `Host dev` in `~/.ssh/config`, adding the bundle is the whole setup: start a **New Session**, choose `dev`, choose a directory, and the Session's tool calls run there. The SSH connection starts at the first directory read. Each destination needs an SSH server, a POSIX shell, and a supported Node, and its host key must already be in `known_hosts` or pinned in `ssh.hostKeys`; the [SSH configuration provider](../environment-ssh-config/README.md#use-this-package) and the [single SSH provider](../environment-ssh/README.md) describe these requirements. A profile patch changes discovery on the `environment-ssh-config` row, for example to name a Node executable outside the remote `PATH` or to list only some aliases:

```yaml
- id: environment-ssh-config
  config:
    hosts: [dev]
    ssh:
      node: /opt/node/bin/node
```

With an environment registered, start a **New Session** and open the option at the right of the composer row, which shows **Local machine** until an environment is chosen. The menu first states where tool calls run now, then lists the local machine and the registered environments. Choosing an environment closes the menu and opens this app's directory browser in that environment, starting at the Session's local directory, so an environment that holds the same project at the same path needs one more click; **Open** records the directory the browser shows, and **Cancel** leaves the previous selection alone.

The browser is the one that picks a local workspace directory, so the selection navigates the same way: breadcrumbs, the parent level, typing a path, a hidden-file toggle, and a child list that scrolls. A directory this environment does not have opens nothing, and the browser reports it in its own error surface, where editing the path is the way to a directory the environment does have. The browser's **New folder** action is absent here, because an environment has no way to create one.

To return, open the option and choose **Local machine**. The Session's local directory and its worktree are never touched by this option, and a profile that registers no environment shows the option only while a selection remains to be undone.

Tool calls then execute in the chosen environment. Files, shell commands, and searches run there through the environment's own filesystem and permissions; the Session log, the Web UI, and the model stay on the Host.

The **Environment** section of the Session panel names where the open Session's tool calls run now: the environment and its directory, or **Local machine**, in a row under the working folder. It follows the Session's log, so a selection made by the option or by the model's `change_host` shows there as it commits, and an environment the Host no longer lists keeps its handle. Like the option, the row shows nothing while no environment is registered and nothing is selected.

The bundle leaves `allowHostSwitch` of the `tool-environment` row at its default, `false`, so the model has no `change_host` tool and a person chooses the environment in this option. A deployment that also lets the model switch hosts sets `allowHostSwitch: true` on that row in its profile patch; `change_host` then commits the same recorded selection.

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host half registers a Typert Remote service named `environmentOption` with four methods:

| Method | Behavior |
|---|---|
| `state(session, signal)` | Lists the registered environments, the Session's selection, and the Session's local directory, which is where the directory menu starts. A Host without the tool-environment service lists no environments, which leaves the option hidden. |
| `listDirectories(handle, path, signal)` | Lists one directory of an environment through `EnvironmentFiles` over `ctx.environments`: the canonical path, its breadcrumb ancestry from the environment's own root, and the direct subdirectories in name order. A read that fails reports the directory above the requested path, read in the syntax that path shows, so the menu can still climb. |
| `setSelection(session, handle, cwd, signal)` | Records the environment and directory through `ctx.toolEnvironments.set()`, which validates the environment, checks the directory in it, and appends the Session's `workspace-root/change` with the Session's unchanged local `cwd`. |
| `clearSelection(session, signal)` | Records the local machine the same way, which appends a `workspace-root/change` without an `environment`. |

This package never writes `workspace-root/change` itself: the tool-environment service owns that event, so the model's `change_host` and this option commit the same record, and the Session's `workingDirectory.environment(session)` projection answers both.

Failures use the Remote error codes `environmentOption/unknown-host`, `environmentOption/not-a-directory` for a missing directory, `environmentOption/unavailable` for an unavailable environment or required Host service, and `environmentOption/refused` for a selection the tool-environment service refuses. Every `refused` error carries the refusal type, such as a Session that has used the worktree plugin, and a recognized setup failure on `unavailable`, such as a missing remote Node, also carries its reason. The option and its directory browser turn each reason into localized recovery instructions; the original Host diagnostic stays on the Remote error and is not rendered in this UI.

The browser half contributes one entry to `conversation.hero.options` with the id `remote-environment` and one row to `conversation.session.panel.environment.row` with the id `environment.execution` at order 10, between the working folder row and the checkout rows. It keeps one controller for each Session they show, shared by the option and the row, and hides the option until the Host describes that Session and while no environment is registered and nothing is selected. Its copy lives in `locale/*.json` for the plugin card and in a typed dictionary for the option itself. The directory dialog is not bundled here: the option renders the reusable `directory.browser.dialog` Factory of [`ui-directory-picker-browse`](../../client/ui-directory-picker-browse/README.md) through the slot renderer and supplies its own environment listing call, so the dialog's labels come from that package's locale namespace and the option loads whichever directory picker the Host mounts.

<a id="further-exploration"></a>
## Further Exploration

- [Tool environments](../tool-environment/README.md) own the recorded selection, the `change_host` tool, and the execution-environment registry the tools run in.
- [SSH configuration discovery](../environment-ssh-config/README.md) decides which aliases become environments and how they connect.
- [Execution environments](../environment/README.md) provide the daemons behind the environments they register, and their providers decide which machines are registered.
- [Conversation slots](../../client/ui-conversation/README.md) declare the New Session row this option joins.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [`tool-environment` plugin](../tool-environment/README.md#model-experience) that this bundle mounts, which adds a line naming the selected host to the runtime context of every request, also while the local machine is selected, and runs the tool calls that support environments on that host.

#### KV Cache effect

Each selection the option records, of an environment, a directory, or the local machine, replaces that runtime-context line, which follows the cached system prompt, so reuse ends there; the option itself sends no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One environment per Session** — a Session runs in one environment at a time. Selecting another environment, or the local machine, replaces the recorded selection; running each tool call in its own environment is the `parameter` style of the tool-environment plugin, which this option does not present.
- **No selection after a worktree** — the tool-environment service refuses an environment change for a Session that has used the worktree plugin. The option keeps that reason pinned under the rows, and starting a new Session is the way to choose an environment.
- **No folder creation in an environment** — the browser's **New folder** action needs an environment that can create a directory, which this release does not provide, so the action is absent.
- **A failed read hides the option** — when the Host cannot describe the Session, the option shows nothing. An operation the person starts reports its failure inside the menu; the initial read has no surface to report in.
- **No host-key confirmation** — nothing in this composition asks a person to trust an unknown host key, so reading the directories of a host whose key is in neither `known_hosts` nor `ssh.hostKeys` fails with a localized notice that the key is untrusted. Connecting once with `ssh` records the key.
- **Shell commands need a sandbox runner on the host** — under **Workspace Write** or **Read Only**, a `bash` command in an environment without a usable sandbox runner, such as `bwrap` on Linux, fails instead of running unconfined; **Full access** runs it. File tools run under the environment's own file guard. The [tool-environment limitations](../tool-environment/README.md#known-limitations-and-deferred-work) state the rule.
- **Every concrete alias is listed** — discovery registers each concrete `Host` alias of `~/.ssh/config`, including hosts that cannot run the daemon; such a host fails when the option reads its directories. The `hosts` allowlist of the `environment-ssh-config` row narrows the list.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
