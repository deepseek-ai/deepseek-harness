---
description: "Add a folder on a registered execution host as a workspace whose Sessions run their tool calls there."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-exec-host

English | [中文](README.zh.md)

## Summary

Enable **Host** to add a folder on a registered execution host as a workspace. The sidebar header gains **Add a folder on another machine** beside **Add workspace**, which is unchanged. A connection that takes more than a moment shows its stage, a progress bar and a diagnostic log before the folders. Every Session of such a workspace runs its tool calls in that folder on that host, which a new Session's workspace control names. It registers each concrete `Host` alias of the SSH configuration. The file tree, terminals, and diffs show an empty local folder. Shipped profiles leave it disabled.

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

The bundle inserts four plugin rows. Only the last carries configuration:

| Row id | Package | Role |
|---|---|---|
| `exec-host` | [`@deepseek-ai/dsh-exec-host`](../exec-host/README.md) | Execution-host registry and remote execution |
| `exec-host-ssh-config` | [`@deepseek-ai/dsh-exec-host-ssh-config`](../exec-host-ssh-config/README.md) | One execution host for each concrete `Host` alias in `~/.ssh/config`, named after the alias |
| `exec-host-policy` | [`@deepseek-ai/dsh-exec-host-policy`](../exec-host-policy/README.md) | The Session's recorded selection, and routing of the tool calls that support execution hosts, in the default switch style |
| `client-ui-exec-host` | This package | The **Add a folder on another machine** button of the sidebar header, the workspaces of folders on execution hosts, the host's mark in the workspace control above the composer, and the Session panel row. Its `workspaces` field names the directory that holds those workspaces on this machine, `data/client-ui-exec-host/workspaces` of the Harness home. |

With `Host dev` in `~/.ssh/config`, adding the bundle is the whole setup: choose **Add a folder on another machine** in the sidebar header, the button after **Add workspace**, choose a folder on `dev`, and every Session started in that workspace runs its tool calls there. Choosing a host opens the SSH connection before the directory browser. Each destination needs an SSH server and a login shell supported by the [SSH provider](../exec-host-ssh/README.md#node-runtime), which installs Node for recognized targets by default. The host key must already be in `known_hosts` or pinned in `ssh.hostKeys`; see the [SSH configuration provider](../exec-host-ssh-config/README.md#use-this-package). A profile patch changes discovery on the `exec-host-ssh-config` row, for example to name a Node executable outside the remote `PATH` or to list only some aliases:

```yaml
- id: exec-host-ssh-config
  config:
    hosts: [dev]
    ssh:
      node: /opt/node/bin/node
```

**Add workspace** is unchanged by this bundle: with or without a registered execution host, it opens the folder picker of this machine, and that picker and the workspace menus are the ones they are without the bundle. While at least one execution host is registered, the header of the sidebar's **Workspaces** section shows one more button immediately after **Add workspace**: **Add a folder on another machine**, which its tooltip and its accessible name say. The button does not depend on how this machine picks folders, so it is there with the operating system's chooser as well. It lists each registered execution host by its display name; hosts that share a display name also show their handles, in the list and in the title of their folder dialog. With exactly one host registered the list is skipped. Choosing a host starts opening its connection. A connection that does not settle promptly shows a dialog with the current stage over a progress bar and the diagnostic log, which can be copied and scrolls with its newest line in view; **Cancel** aborts it, and a failure keeps the dialog with a localized reason, the log, and **Retry**. A connection already open passes straight to the browser, and a fast failure still opens the failure dialog. The first connection installs the execution service on the destination, and Node when its `PATH` has no compatible one, so it can take a while. **Cancel** in the connection dialog returns to the list of hosts, and ends the action when the list was skipped. After the connection opens, the app shows this app's directory browser on that host, titled with the host's name and starting at that host's home directory; **Open** adds the directory the browser shows as a workspace and opens a Session in it. **Cancel** in that browser returns to the list of hosts, with the focus on the host that was left; when the list was skipped, **Cancel** ends the action. A folder can fail to be added in two ways. When the Host cannot create the workspace's folder on this machine, or can no longer use the host or the folder, the browser closes and the list of hosts shows the reason above it, with the focus on that host; choosing the host again opens its browser on the folder that failed, where **Open** tries again. When the app refuses the workspace's folder while it adds the workspace, the app's own folder-error dialog says so and the action ends. A host whose home directory cannot be read after it connected also returns to the list of hosts with the reason. While the list shows a reason it says that choosing the host tries again, and a list that was skipped shows then, with its one host. While the app is adding another workspace, the browser stays up, frozen, and the folder is added afterwards. Closing the list adds nothing, and the focus returns to the button. The button is disabled while the app adds a workspace by another route. While no execution host is registered the button is absent.

The browser is the one that picks a local workspace directory, so a host's folders navigate the same way: breadcrumbs, the parent level, typing a path, a hidden-file toggle, and a child list that scrolls. A directory this execution host does not have opens nothing, and the browser reports it in its own error surface, where editing the path is the way to a directory the host does have. The browser's **New folder** action is absent here, because an execution host has no way to create one.

A workspace of a folder on an execution host is titled with the folder's name, like a workspace of a local folder, and can be renamed like any workspace; the root directory of a host, which has no name, is titled with the host's display name. Every Session created in it may use that host alone and runs its tool calls in that folder; its forks and subagents keep both. Adding the same folder of the same host again opens the workspace that already exists, under the title it has.

Tool calls then execute on the workspace's execution host. Files, shell commands, and searches run there through the host's own filesystem and permissions; the Session log, the Web UI, and the model stay on the Host.

A new Session of such a workspace names its host in the workspace control above the composer, the control that shows the workspace's title and opens the workspace menu: the host's icon and display name stand before the folder icon and the title, as in **dev │ app**. It is still one control, whose click opens the workspace menu. A host name wider than 12em is cut to that width. In a row short of room the host's name shortens to an ellipsis first, down to its first letter, and then goes, which leaves the host's icon; the workspace title shortens after that, and the mode control beside it last. A pointer that rests on the control, or keyboard focus on it, shows a tooltip with the host's whole name and the folder's path on the host, and the control's accessible name starts with **Runs on** and the host's whole name. Once the Session has a message, the **Environment** section of the Session panel names the host and the folder. A Session that runs on this machine leaves the control as it is.

On this machine such a workspace is an empty directory, `<id>/<title>` inside the `workspaces` directory of this package's row, and a file `<id>.json` in the same `workspaces` directory names the host and the folder. The app treats the empty directory as the workspace's folder: it is the path the workspace shows, and it stays empty because no tool call runs in it. Deleting `<id>.json` leaves the workspace unable to start Sessions until the folder is added again.

The **Environment** section of the Session panel names where the open Session's tool calls run now: the execution host and its directory, or **This machine**, in a row under the working folder. Hovering, focusing, or tapping the row explains it. It follows the Session's log, so a change shows there as it commits, and a host the Host no longer lists keeps its handle. The row shows nothing while no execution host is registered and nothing is selected.

A Session of such a workspace may use one machine, so its model has no `change_host` tool and a person chooses the execution host by choosing the workspace. A Host plugin that also lets the model switch hosts records several machines with `ctx.execHostPolicy.setAllowedHosts()`; `change_host` then commits the same recorded selection.

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host half registers a Typert Remote service named `execHostOption` with four methods:

| Method | Behavior |
|---|---|
| `watchHosts(signal)` | A stream of the listed execution hosts, which are the ones `ctx.execHosts` registers without one that carries the local host's name: the list now, then the list after each `exec-hosts/change` and after the exec-host-policy service or the execution-host registry loads or unloads. A Host without the exec-host-policy service lists none. The stream ends with its signal and when the plugin unloads. |
| `connect(handle, signal)` | A stream method that opens or reuses the execution host's connection without reading a directory, so the connection can finish before the browser opens. It yields each stage the open enters and each line of its diagnostic log, starting with the stage an open already in flight is in, and ends once the connection is open, at once when it already is. An unavailable host or setup failure ends the stream with `execHostOption/unavailable`, and a handle that names no listed host with `execHostOption/unknown-host`. |
| `listDirectories(handle, path, signal)` | Lists one directory of a listed execution host through `ExecHostFiles` over `ctx.execHosts` (or that host's home directory when `path` is omitted): the canonical path, the host's home anchor, its breadcrumb ancestry from the host's own root, and the direct subdirectories in name order. A failed directory read reports the directory above the requested path, read in the syntax that path shows; a failure before a path is resolved reports `execHostOption/unavailable`. |
| `createWorkspace(handle, cwd, signal)` | Checks the handle as `listDirectories` does, so one handle fails the same way in both, and checks the directory on the execution host with one resolve and one stat, which gives its canonical path and refuses a missing path or a file. It does not list the directory, so a directory whose entries cannot be read, or are too many to report, can still be added. It then creates the workspace's local directory and its `<id>.json`, or finds the ones an earlier call created for the same host and canonical directory, and returns the canonical local path. Calls for one host and directory run one at a time under a file lock. It registers no workspace: the browser half hands the path to the sidebar header, whose workspace registry answers with the existing workspace for a path it already holds. |

The directory the required `workspaces` field names is the store; the generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-client-ui-exec-host) lists the field. The local directory of a workspace is `<id>/<title>` inside the store. `<id>` is the first 16 hexadecimal digits of the SHA-256 of the host handle and the canonical directory, so one host and directory always give one workspace. `<title>` is the directory's name, or the host's display name for the host's root, without the characters a file name cannot hold; the workspace registry titles a workspace after this name. The file `<id>.json` in the store holds `{ host, cwd, directory }` and is the only record of what the local directory stands for. It lies outside `<id>`, so no title can take its name. `directory` keeps the title of the first call.

The Host half listens to `agent/created`. For every Session lifecycle that does not load a stored log, whatever its start source, a Session that has no `parentSession`, is not seeded from another Session, and whose header `cwd` is such a local directory gets the workspace's host: the Host half calls `ctx.execHostPolicy.setAllowedHosts()` with the workspace's host and directory as the only entry, then awaits `setCurrentHost()` with the Session's Agent, the same entry, and the cancellation signal of the Agent's creation. Neither call contacts the host. A fork and a child Session are left alone, because their logs already hold their hosts, and so is a resumed Session whose log selects an execution host, while the Host runs the exec-host-policy service. A resumed Session whose log selects none is placed, or refused, like one that starts; a start that this listener refused leaves such a log. A Session whose `cwd` is inside the store without being the local directory of a readable `<id>.json` fails to start with `ExecHostWorkspaceError` and the code `EXEC_HOST_WORKSPACE_UNKNOWN`, and one whose Host runs no exec-host-policy service with `EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE`; neither runs on this machine in the empty directory. The store itself is no workspace, so a Session created in it runs on this machine.

This package writes neither the allowed hosts nor `workspace-root/change` itself: the exec-host-policy service records the list and selects the host through the working-directory service, so the model's `change_host` and a workspace commit the same selection, and the Session's `workingDirectory.host(session)` projection answers both.

Failures use the Remote error codes `execHostOption/unknown-host` for a handle that names no listed execution host, `execHostOption/not-a-directory` for a missing directory, `execHostOption/unavailable` for an unavailable execution host or required Host service, and `execHostOption/workspace-failed` when the local directory cannot be created. A recognized setup failure on `unavailable`, such as a missing remote Node, also carries its reason. The connection dialog, the list of hosts and the directory browser turn each failure into localized recovery instructions. The connection dialog also shows the log of the open; the message of the Remote error itself is not rendered in this UI.

The browser half follows `watchHosts` through one stream that reconnects after a lost connection. While the list holds a host, it registers one entry under the id `exec-host.add` in [`sidebar.workspaces.header.action`](../../client/ui-workspace/README.md#header-actions), the action list of the sidebar header; with no host listed it registers none, so the header is what it is without this bundle. It never occupies a directory-flow hole, so the page's own picker serves **Add workspace** either way. The entry renders the plain icon button that list asks for, in the shared `Tooltip`, disabled while the header reports `busy`, and the header gives the button its form. Its icon is a folder with a cloud at its lower right, which this package draws because the shared icon set holds no glyph for a folder on another machine; the header's own **Add workspace** button shows a folder with a plus. A press starts the flow, whose dialogs are body-portaled: the list of hosts, skipped when the flow starts with exactly one host listed, then the chosen host's connection, then the reusable `directory.browser.dialog` Factory of [`ui-directory-picker-browse`](../../client/ui-directory-picker-browse/README.md), rendered through the slot renderer with this package's listing call and a title that names the host, so the dialog's other labels come from that package's locale namespace. The flow reads the header's callback when it calls it and keeps its listing call for as long as the chosen host stays, so the dialog keeps its folder while the header behind it renders again. The flow keeps one connection attempt at a time as its own state: the stage the `connect` stream reported last and at most 200 log lines. The connection dialog renders that attempt after a short delay so a connection that is already open does not flash a modal, and the list of hosts stays up meanwhile; a failure reports its localized reason, and cancel, another choice in the list, or unmounting aborts the Remote call. On a page that does not define the folder dialog's Factory the flow shows a notice instead. The confirmed directory goes to `createWorkspace`, and the returned local path to the header's `addWorkspace`, which adds the workspace like one of a picked local directory; the dialog stays busy until the header answers, and the flow then ends. The header shows a directory the Host refuses in its own folder-error dialog, so the flow does not report it. A header that reports `busy` when the directory is ready would refuse the request, so the flow waits with its dialog and calls `addWorkspace` once the header is free. A failed home read and a failed `createWorkspace` are the flow's to report: it returns to the list of hosts with the localized reason, whose description then says that choosing the host tries again, and shows the list for that when the flow had skipped it. `execHostOption/workspace-failed` has a message of its own, which names this machine instead of advising to check the host. After a failed `createWorkspace` the flow keeps the folder and answers that host's next dialog with it when the dialog asks for its starting level, until a person leaves that dialog, chooses another host, or the folder cannot be read. Each dialog returns the focus to the element that had it, which at the flow's end is the header's button.

The browser half also contributes the host's mark to [`conversation.hero.workspace.mark`](../../client/ui-conversation/README.md#shell-and-standard-props), the list inside the New Session workspace control, with the id `exec-host.host`, and one row to `conversation.session.panel.environment.row` with the id `exec-host.execution` at order 10, between the working folder row and the checkout rows. Both read the Session's `workingDirectoryHost` projection. The mark takes the host's display name from the list `watchHosts` keeps, so it asks the Host nothing for a Session and follows a host that registers or is renamed. Until the Host has sent the first list the mark is the icon alone; a host the list does not hold is named by its handle, and so is every host once the stream has failed. The visible name is hidden from assistive technology, and a line of text that is not drawn states the host in the control's accessible name. The mark's tooltip is the shared `Tooltip` attached to the control: the mark's root gives the Tooltip its closest `button` to measure and passes that button's pointer, press, and focus events to it, because the mark is content of the button and neither a pointer over the title nor keyboard focus reaches the mark itself. The bubble opens above the control and under `document.body`, and a pointer that enters the control while its menu is open raises none. The mark's root is a flex item of the control with a large shrink factor and a minimum of its icon and separator, so the name gives way before the workspace title. The row takes the host's name from the same list, shows nothing until the Host has sent it, and names a host by its handle like the mark. The copy of the dialogs, the mark, and the row lives in a typed dictionary, and the plugin card's in `locale/*.json`.

<a id="further-exploration"></a>
## Further Exploration

- [Tool execution hosts](../exec-host-policy/README.md) own the recorded selection, the `change_host` tool, and the execution-host registry the tools run on.
- [SSH configuration discovery](../exec-host-ssh-config/README.md) decides which aliases become execution hosts and how they connect.
- [Execution hosts](../exec-host/README.md) provide the daemons behind the execution hosts they register, and their providers decide which machines are registered.
- [Workspace UI](../../client/ui-workspace/README.md#header-actions) declares the sidebar header's action list this bundle registers its button in, and adds the workspace of the directory the button hands over.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [`exec-host-policy` plugin](../exec-host-policy/README.md#model-experience), which runs supported tool calls on the workspace's execution host and, because a Session of the workspace may use that one machine, makes that host the model's only machine: the model's working directory is the workspace's folder on the host, its context names no host, and the skills whose resources are on this machine give way to the host's own.

#### KV Cache effect

This package itself sends no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Features that read the local folder show an empty one** — the file tree, terminals, the changes panel, opening the folder in another application, the `/` skill menu, and `@` file references read the workspace's directory on this machine, which is the empty stand-in for a folder on an execution host. Tool calls are not affected.
- **A workspace on a host looks like a local one in the lists** — in the sidebar, in the workspace's hover card, and in the workspace menu it has the same icon and the folder's name as its title. The hover card, the copy action, and the path that tells two workspaces of equally named folders apart in the menu show the directory inside `workspaces`, not the host and the folder. The host is named in the workspace control above a new Session's composer and in the Session panel row; renaming the workspace is the way to tell it apart in the lists.
- **A Session's host is fixed when it is created** — the host and folder are recorded as the Session starts, and this bundle offers no control that changes them afterwards. Start a Session in another workspace to work elsewhere.
- **A workspace whose host is gone still starts Sessions** — when the execution host is no longer registered, a new Session of its workspace starts and each of its tool calls fails; nothing reports the missing host earlier.
- **The local directories are never removed** — removing a workspace in the app leaves its directory and `<id>.json` inside `workspaces`; adding the folder again reuses them.
- **The host list needs its stream** — when the stream of execution hosts fails or ends, for example because the Peer may not call it, the browser half lists no host until the page reloads: the **Add a folder on another machine** button is absent, and the workspace control and the Session panel row name a Session's host by its handle.
- **The collapsed sidebar has no button** — the sidebar header shows **Add a folder on another machine** only while the sidebar is wide; the collapsed sidebar keeps **Add workspace** alone.
- **The sidebar header has room for one such button** — each further action a plugin registers in the header takes its room from the **Workspaces** label, which shortens to an ellipsis; the [Workspace UI limitations](../../client/ui-workspace/README.md#known-limitations-and-deferred-work) state the room.
- **A folder that cannot be added is not retried in place** — when the Host cannot create the workspace's folder, the folder dialog closes and the list of hosts shows the reason; choosing the host again opens its dialog on that folder, where **Open** tries again. When the app refuses the folder while it adds the workspace, its folder-error dialog reports that, the action ends, and nothing offers to try again.
- **A touch screen shows no tooltip on a new Session** — a tap on the workspace control opens the workspace menu, so the tooltip with the host's whole name and the folder's path needs a pointer that can rest or a keyboard. On a touch screen a host name that the row shortens or reduces to the icon is whole in the control's accessible name and, once the Session holds a message, in the Session panel row, which also shows the path.
- **A long list of hosts has no filter** — the list of hosts scrolls, and Tab moves through it; it offers neither a search field nor arrow-key navigation.
- **One execution host per Session** — a Session of such a workspace may use that workspace's host alone. Running each tool call on its own host is the `parameter` style of the exec-host-policy plugin, which this bundle does not present.
- **No folder creation on an execution host** — the browser's **New folder** action needs an execution host that can create a directory, which this release does not provide, so the action is absent.
- **No host-key confirmation** — nothing in this composition asks a person to trust an unknown host key, so connecting to a host whose key is in neither `known_hosts` nor `ssh.hostKeys` fails with a localized notice that the key is untrusted. Connecting once with `ssh` records the key.
- **Shell commands need a sandbox runner on the host** — under **Workspace Write** or **Read Only**, a `bash` command on an execution host without a usable sandbox runner, such as `bwrap` on Linux, fails instead of running unconfined; **Full access** runs it. File tools run under the host's own file guard. The [exec-host-policy limitations](../exec-host-policy/README.md#known-limitations-and-deferred-work) state the rule.
- **Every concrete alias is listed** — discovery registers each concrete `Host` alias of `~/.ssh/config`, including hosts that cannot run the daemon; such a host fails when the action connects to it. The `hosts` allowlist of the `exec-host-ssh-config` row narrows the list.
- **Only stages reach the progress bar** — a stage's work has no byte-level progress, so the bar advances when the connection enters the next stage. A long download keeps the bar where it is while the log reports what the stage does.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
