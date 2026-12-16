---
description: "Run a Session's tool calls on the execution hosts it may use, and let its model switch among them."
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host-policy

English | [中文](README.zh.md)

## Summary

Run tools that support execution hosts, such as `read` and `edit`, on another machine registered in the [execution-host registry](../exec-host/README.md). A Host plugin records the machines a Session may use and the one its calls run on through `ctx.execHostPolicy`; a call that targets a machine runs on no other. In the default `switch` style, a model whose Session may use several machines calls `change_host`. The `parameter` style adds an optional host argument to these tools; the `prefix` style adds per-host copies, such as `build_read`. Other tools fail there, except tools that touch no machine. This experimental package requires explicit composition.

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

Insert the execution-host registry, at least one execution-host provider, and this plugin. The [Execution Host bundle](../client-ui-exec-host/README.md) inserts all three, with one execution host for each concrete `Host` alias of the user's SSH configuration and a New Session option that gives the Session one of them. The plugin selects the execution-host registry of its scope with `ctx.tools.setHosts()`, which offers the entries of whichever root that scope or a descendant scope, such as a preset, selects; its row can sit anywhere in the scope. The root plugin may load later or reload independently: while no root is loaded, the scope's tool calls fail with `TOOL_REGISTRY_UNAVAILABLE`, and once it loads, its tools run on the selected host. A registered host serves no Session until a Host plugin lists it in that Session's allowed hosts. This overlay, passed with `--patch`, adds an SSH host to the base bundle:

```yaml
- insert:
    - id: exec-host
      name: '@deepseek-ai/dsh-exec-host'
    - id: exec-host-ssh
      name: '@deepseek-ai/dsh-exec-host-ssh'
      config:
        handle: build
        displayName: Build machine
        host: build-box
    - id: exec-host-policy
      name: '@deepseek-ai/dsh-exec-host-policy'
```

Over a PTC root, the plugin offers `run_code` on the selected host, and the calls of each program inherit the host and directory of their `run_code` call. The program's own code runs in the PTC runtime on this machine, with this machine's files and processes in reach unless the runtime disables Node APIs, so a `run_code` call of a Session that may not use the local machine fails with `HOST_NOT_ALLOWED` before a program starts, whichever host the call targets. A program of a Session that may use several machines can call `list_host` and `change_host`. A selection applies from the next `run_code` call. The `prefix` style over a PTC root fails at load, since a prefixed `run_code` would lose its program-entry role. Unloading the plugin removes the execution-host registry, and the root's entries run locally again.

| Field | Default | Meaning |
|---|---|---|
| `style` | `switch` | How the model chooses a host: `switch` (`change_host`), `parameter` (an optional parameter on supported tools), or `prefix` (prefixed copies of supported tools) |
| `parameter` | `host` | Parameter name of the `parameter` style |
| `separator` | `_` | Separator between host and tool name in the `prefix` style |
| `localAlias` | `local` | Host name of the machine dsh runs on |

A Session's allowed hosts decide what its model can do. A Session without a recorded list may use the local machine alone. In the `switch` style, the model of a Session that may use more than one machine is offered `list_host` and `change_host`; the plugin hides both tools from every other Agent with a tool restriction on that Agent. Other plugins read `canSwitchHosts(session)`, which is true in every style once the list holds more than one machine, and the local alias from `ctx.execHostPolicy`. While the model cannot switch, a selected execution host is its only machine: the working-directory line and the `workspace-write` root in the model's context give that host's directory; workspace instructions keep this machine's user-global instructions and add the host's `~/.dsh/AGENTS.md` and `~/.agents/AGENTS.md`, named by absolute path, before that host's checkout; the skill catalog holds the host's project and home skills, and other skills whose resources are at a URL or that have no resource base, and none installed on this machine; connector CLI paths and the DeepSeek Harness checkout and Web GUI URL of this machine are left out. While the model can switch, this machine's user-global instructions and skills stay available while another host is selected, and instruction and skill paths name their host.

A call on a machine its Session may not use fails with `HOST_NOT_ALLOWED` before approval and policy run. In the `switch` style this is a selected machine the list lacks. In the `parameter` style, an omitted host argument runs on the local machine and fails when the list lacks it, and a named host outside the list is an unknown host. In the `prefix` style, an Agent sees prefixed copies only for its Session's execution hosts, and the unprefixed names fail when the list lacks the local machine. Both refusals tell the model how to name an allowed host only for a tool that supports execution hosts: a tool without that support has neither the host argument nor prefixed copies, and cannot run for such a Session. A call without an Agent may use the local machine alone.

A Session that may not use the local machine keeps its local directory: `ctx.workingDirectory.set()` to another directory fails with `HOST_NOT_ALLOWED`, which also refuses entering a worktree, because a local directory move selects the local machine. The plugin resolves the requested path through `ctx.fs` against the Session's directory, as the working-directory service does, so `.`, a relative path, or a trailing separator that names the same directory is not a move. When the working-directory service restores a directory that disappeared, the plugin selects the Session's host again, unless the list was replaced meanwhile and now holds the local machine or lacks that host. In the `parameter` and `prefix` styles, each call names its host, and the selection that `setCurrentHost` records decides only which host's project instructions and skills the model's context holds.

If you restrict which tools the model can call, include `list_host` so it can discover host names before it switches.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-exec-host-policy) is the exhaustive field reference. `list_host` lists the names of the registered machines the calling Session may use, without connecting to them or switching hosts. `change_host` accepts one of those names: an execution host handle, or `localAlias`. Its optional `cwd` selects the host's directory for relative paths; a relative `cwd` resolves against the host's last directory. Without `cwd`, the host's last directory in this Session is selected again, at first the directory its allowed-hosts entry names. Each call targets a host and a directory: in the `switch` style, the selected ones; in the `parameter` and `prefix` styles, the named host and the directory last selected there, at first the directory its allowed-hosts entry names. The local host always uses the Session's working directory. An execution host handle equal to `localAlias` fails every `change_host` call with `EXEC_HOST_ALIAS_CONFLICT`; `list_host` and the `prefix` style leave that host out. Once the Session's log records the worktree plugin creating or entering a checkout, every `change_host` call fails with `HOST_SWITCH_AFTER_WORKTREE` before it contacts a host or changes the selection, also after the Session leaves the checkout or resumes, and from a `run_code` program; installing the worktree plugin alone does not block switching.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ExecHostToolRegistry` is the execution-host registry: it has no tools of its own, and `ctx.tools` includes in it a view of the root each viewing scope selects, resolved at every query. It offers that view as an `ExecHostStyle` rewrites it. `SwitchStyle` copies each entry that declares neither `host: 'explicit'` nor `'independent'`, preserving its prototype and property descriptors, and adds `resolveHost`, which returns the target the calling Agent's Session selected, the host and its directory, or throws when the Session may not use that machine. Each copy names its source in `origin`, which the PTC root's prompt sections follow. A style keeps one copy per root definition, because a model step admits only the entry objects it declared. The tools pipeline calls `resolveHost` once while preparing a root call, refuses unsupported combinations before policy, and gives program calls the target of their `run_code` call. Every style's `resolveHost` first refuses a program entry, recognized by the reserved name `run_code`, for a Session whose list lacks the local machine; a program entry of a nested PTC registry declares no host support, so its call runs only on the local machine and is refused by the ordinary host check.

`ctx.execHostPolicy` is the Host service of every style. Its operations are synchronous and contact no host. `setAllowedHosts(session, hosts)` replaces the machines the Session's tool calls may run on and changes nothing else: the calls stay on the machine they run on, where they are refused once the list lacks it. An entry is the local machine, `{ kind: 'local' }`, or an execution host by handle with the directory relative paths resolve against there, `{ kind: 'exec-host', id, cwd }`. The call refuses an empty list, an execution host with an empty `id`, and a machine listed twice; it does not check that a host is registered or that a directory exists, so a caller that takes either from outside the process, such as the Remote of the [New Session option](../client-ui-exec-host/README.md), checks it on the host first. `allowedHosts(session)` reads the list, which is the local machine alone until one is recorded. `currentHost(session)` reads the machine the Session's calls run on, and `setCurrentHost(session, host)` runs the following calls on a machine the list holds, in the given directory of an execution host; it refuses a machine outside the list, and a move of a Session that has used the worktree plugin. An `id` of at least one character is required because `workspace-root/change` records it and the working-directory reader rejects an empty one. The [subagent runtime](../../subagent/subagent/README.md) copies a parent's list to a local child through `setAllowedHosts` when the child starts and records the parent's current host in the child's starting directory change when that list holds it. `canSwitchHosts(session)` reports whether the list holds more than one machine, and `localAlias` the name of the local one; both decide how model context describes hosts.

The switch style registers `list_host` and `change_host` once and hides them per Agent: it holds a `ctx.tools.restrict({ deny })` on each Agent whose Session may use one machine, set when the Agent is created and updated when the Session records a list. A hidden tool is absent from the Agent's schemas and its call is refused as an unknown tool. The prefix style reads the Session of the viewing Agent to choose the prefixed copies and emits `tools/change` when a Session records a list.

The list is the plugin record `plugin:exec-host-policy/allowed-hosts`, whose payload is the complete list; the last record of a log decides. A record whose payload fails validation is skipped, so the list before it remains the Session's list. The current host is recorded separately: `setCurrentHost` and `change_host` append `workspace-root/change` `{ cwd, host: { id, cwd } }`, whose `cwd` is the Session's current local directory and whose `host` names the execution host and its directory; selecting the local host appends `{ cwd }` alone. The plugin appends the event directly, reading the local directory in the same synchronous step: the working-directory service records a selection only in its asynchronous `set`, which needs the Session's Agent. Directory readers read only `cwd`, so they never treat a path on another host as a local directory. The host-only `execHostPolicy` projection folds both into the allowed hosts, the last directory of each execution host, and whether the Session used the worktree plugin.

Tools that support execution hosts read the target from `exec.host` and run through the execution-host registry themselves.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, configuration, and style selection |
| [`src/switching.ts`](src/switching.ts) | The host tools and prompt context of the switch style per Agent, and the local directory rule of every style |
| [`src/style.ts`](src/style.ts) | `ExecHostToolRegistry`, `ExecHostStyle`, the shared style base with its refusal of a program entry, and definition copying |
| [`src/switch-style.ts`](src/switch-style.ts) | Switch style |
| [`src/parameter-style.ts`](src/parameter-style.ts), [`src/prefix-style.ts`](src/prefix-style.ts) | Parameter and prefix styles |
| [`src/aliases.ts`](src/aliases.ts) | Host names of the local and registered execution hosts |
| [`src/selection.ts`](src/selection.ts) | Allowed-hosts record, and the projection over it and `workspace-root/change` |
| [`src/list-host.ts`](src/list-host.ts), [`src/change-host.ts`](src/change-host.ts) | Host discovery, selection, and the remote directory check |
| [`src/service.ts`](src/service.ts) | `ctx.execHostPolicy`: the allowed hosts and current host of a Session, and whether its model can reach more than one |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Execution-host registry](../exec-host/README.md) — handles, remote functions, and connection lifecycle.
- [Execution-host subsystem](../../../docs/subsystems/exec-host.md) — public service reference.
- [File tools](../../fs/tool-fs/README.md) — `read`, `write`, and `edit` on another host.

-----

<a id="model-experience"></a>
## Model Experience

### Host discovery and selection schemas

#### What the model sees

In the switch style, the model of a Session that may use more than one machine sees the [`list_host` and `change_host` tool schemas](../../../docs/tool-catalog.md#deepseek-aidsh-exec-host-policy). `list_host` takes no arguments and returns the names and display names of the registered machines the Session may use, local first when allowed. `change_host` takes a `host` and an optional `cwd`, then reports the selected host and directory. The model of any other Session sees neither tool.

##### Verbatim text for the `change_host` description

```markdown
Select the host that your following tool calls run on; tool names and parameters stay the same. Tools that do not support the selected host fail; select the local host to use them again. Called from a run_code program, the selection applies from the next run_code call, and the program keeps running on its current host.
```

#### Token effect

The two schemas have a fixed token cost for a Session that may use more than one machine, and none otherwise. The host list adds result tokens only when the model calls `list_host`.

#### KV Cache effect

Registering or removing a host does not change the tool schemas. A list that takes a Session from one machine to several, or back, adds or removes both schemas and invalidates reuse from the tool schemas onward. `list_host` adds its result to the conversation like any tool result.

### Selected host context

#### What the model sees

In the switch style, for a Session that may use more than one machine, the runtime context directly after the working directory names the selected host. It names the local host when selected, so the model can see when execution returns to it, such as after a change to the local working directory. For a Session that may use one machine, this entry is absent even when that machine is an execution host; the separate working-directory entry then shows the selected host's directory. For a Session that may use several, the working-directory entry still shows the Session's local directory, and [workspace instruction](../../context/agent-instructions/README.md#model-experience) paths and the [base directory of a loaded skill](../../skill/tool-skill/README.md#model-experience) end with `on host "<host>"`, which names the local alias or the execution host that holds the file, as in `Instructions from: AGENTS.md on host "build"`.

##### Verbatim text while the local host is selected

```markdown
Tool calls run on the local machine, host "<local alias>".
```

##### Verbatim text while another host is selected

```markdown
Tool calls run on host "<host>" (<display name>) in directory "<cwd>"; relative paths resolve against that directory. The working directory applies to host "<local alias>". Tools that do not support this host fail.
```

#### Token effect

For a Session that may use more than one machine, about 12 tokens per request while the local host is selected, and about 60 while another host is selected. Each instruction or skill path that names its host adds about 5 tokens. A host switch sends the workspace instructions whose files differ in the selected checkout, and the complete chain only when the working directory lies at another depth under its project root.

#### KV Cache effect

The runtime context follows the cached system prompt; selecting another host or directory replaces this entry and invalidates reuse from the runtime context onward.

### Host parameter in the `parameter` style

#### What the model sees

Tools that support execution hosts receive an optional string parameter named by `parameter`, described as `Host to run this call on. Omit it, or pass "<local alias>", to run on the local machine.` Other tool schemas are unchanged; this style registers neither host tool nor selected-host context.

#### Token effect

About 25 tokens per supporting tool schema, in every request.

#### KV Cache effect

Prefix-stable; the parameter text does not change with registrations.

### Prefixed tools in the `prefix` style

#### What the model sees

For each execution host the Session may use, each supporting tool appears again as `<host><separator><tool>`, with its handle reduced to `[a-zA-Z0-9_-]`, and its description starts with `Runs on host "<handle>". `. Unprefixed tools run locally; this style registers neither host tool nor selected-host context.

#### Token effect

One full copy of each supporting tool schema per execution host the Session may use, in every request.

#### KV Cache effect

Prefix-stable while the Session's execution hosts stay the same; registering or removing one of them, or recording another list, changes the tool schemas and invalidates reuse from them onward.

### Tool calls on another host

#### What the model sees

Calls of tools that do not support the selected host fail with `HOST_UNSUPPORTED`. A call on a machine the Session may not use fails with `HOST_NOT_ALLOWED` and one of the first three texts below. The last sentence of the first text is left out for a Session that may use one machine, and its `host "<host>"` reads `the local machine, host "<local alias>"` for the local machine. The last sentence of the second and of the third text is left out for a tool without host support, which has neither the host parameter nor a prefixed copy. A host name outside the list, passed to `change_host` or to the host argument, fails as invalid arguments with the fourth text. A `run_code` call of a Session that may not use the local machine fails with `HOST_NOT_ALLOWED` and the fifth text. In each text, `<quoted names>` holds the registered machines the Session may use, and reads `none` when none of its hosts is registered.

##### Verbatim text for a selected execution host outside the list, in the switch style

```markdown
Tool calls of this session cannot run on host "<host>". Allowed hosts: <quoted names>. Select one with change_host.
```

##### Verbatim text for an omitted host argument, in the parameter style

```markdown
Tool calls of this session cannot run on the local machine, host "<local alias>". Allowed hosts: <quoted names>. Name one in the "<parameter>" parameter.
```

##### Verbatim text for an unprefixed tool, in the prefix style

```markdown
Tool calls of this session cannot run on the local machine, host "<local alias>". Allowed hosts: <quoted names>. Call the tool under the name that starts with an allowed host.
```

##### Verbatim text for a host name outside the list

```markdown
unknown host "<name>"; available hosts: <quoted names>
```

##### Verbatim text for a program of a Session that may not use the local machine

```markdown
Programs run on the local machine, host "<local alias>", which this session cannot use. Allowed hosts: <quoted names>.
```

#### Token effect

Ordinary tool-result tokens; the refusals above are about 30 tokens each.

#### KV Cache effect

Append-only: results join the transcript like any tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only tools that support execution hosts run on another host** — every other tool fails with `HOST_UNSUPPORTED` while another host is selected, except tools whose calls take no target machine, which declare `host: 'independent'`. The error names the selected host and suggests switching back to the local host, also when the model cannot switch hosts.
- **`list_host` and `change_host` are hidden only from registered Agents** — the tools are registered for the whole scope and a restriction hides them from each Agent whose Session may use one machine. A tool view without an Agent lists both; `change_host` then fails for lack of an Agent, and `list_host` names the local machine alone.
- **No shipped surface gives a Session several machines** — the Execution Host bundle's New Session option records one machine through `ctx.execHostPolicy`, so its model never sees `change_host`; a Host plugin that wants model-driven switching records a longer list.
- **The list limits tool calls, not Host plugins** — a plugin in the Host process reaches every registered execution host through `ctx.execHosts`, and reads project instructions and skills from the host a Session's log selects without consulting the list.
- **A list is recorded unchecked** — it can name a host that is not registered or a directory that does not exist, and a call there fails when it runs. An empty execution host `id` is refused, because `workspace-root/change` carries it. A list that drops the machine the Session's calls run on leaves the selection there, and calls are refused until `setCurrentHost` or `change_host` selects a listed machine.
- **A Session that may not use the local machine cannot run programs** — a program's code runs in the PTC runtime on this machine, so every `run_code` call of such a Session is refused. Over a PTC root, `run_code` is the model's only tool, so the `ptc` preset does not work in such a Session; use a native root there.
- **Tools that take no target machine run in the Host process** — the list does not limit a tool that declares `host: 'independent'`, such as `web_fetch`, `todo_write`, or `skill`. The `workflow` tool is one of them: its script, which the model writes, runs in a Node process on this machine without filesystem, network, timer, or Node APIs, also for a Session that may not use the local machine, so the list does not reach the code of a script; the agents a workflow starts are child Sessions and inherit the list.
- **A Session that may not use the local machine cannot enter a worktree** — its local directory cannot move, in every style. The worktree plugin creates the checkout and its branch before the move is refused, and leaves both behind.
- **A list change does not stop a call that already resolved its host** — a call that waits for approval, and the calls of a running `run_code` program, keep the machine they resolved before the list changed.
- **A Session that used the worktree plugin stays on this machine** — checkout records describe local directories, so `change_host` and `setCurrentHost` refuse to switch hosts in such a Session; start a new Session to use another host. The `parameter` and `prefix` styles do not check this, since their calls record no selection, and neither does a Host operation that passes `host` to `ctx.workingDirectory.set()`, which records the host as given.
- **A local directory move returns tool calls to this machine** — for a Session that may use the local machine, the working-directory service records Host moves, such as entering a worktree, as `workspace-root/change` without `host`, which selects the local host; call `change_host` again afterwards.
- **Unloading the plugin or resuming without it returns tool calls to this machine** — without the plugin, no style binds calls, so they run locally even when the Session's last `workspace-root/change` names another host; an older dsh or a composition without the plugin reads only its `cwd`. The selected-host context disappears with the plugin.
- **Only local child Agents inherit the hosts** — a child that the subagent runtime starts in this process copies its parent's allowed hosts when the delegation starts, and its parent's current host when that list holds it, and later changes of the parent do not reach it. An external subagent backend runs its own process on this machine, and a Session that a schedule or another Session tool creates starts with the local machine alone.
- **A child of a Session on another host starts where its parent is** — the `cwd` of a `SubagentActivationSpec`, which a Host plugin passes to the subagent service, names a directory on this machine, so it cannot place the child in another directory of that host. A local child that starts on its parent's execution host fails to start with `EXEC_HOST_CWD_UNSUPPORTED` when its `cwd` names another directory than its parent's, which is why creating a page from a [creation recommendation](../../extensions/creation-recommendations/README.md) fails in such a Session. The `subagent` tool takes no directory.
- **Selecting a host notifies directory observers** — readers of `workspace-root/change`, such as the change-request panel, receive each selection as an event with an unchanged `cwd` and may re-inspect the local checkout.
- **Result paths carry no host** — `path` values in results are paths on the selected host, with no marker naming it.
- **Remote confinement needs a runner for commands only** — a call on another host runs under the mode it resolved, or the wider mode a person approved on this host. The daemon's file guard fences the writes of `write`, `edit`, and `apply_patch` there on any platform, while a `bash` command under `read-only` or `workspace-write` needs a usable sandbox runner on that host (`bwrap` on Linux) and otherwise fails with `SANDBOX_UNAVAILABLE` instead of running unconfined. No additional writable roots are sent.
- **This plugin requests no approval** — a call on another host runs without an approval prompt; policy is the only gate.
- **The skill menu lists this machine's skills** — the Web UI's `/` menu reads the Session's local directory on this machine, so while another host is selected it can offer a skill that the agent's catalog lacks, and choosing one sends its name as plain text.
- **Windows is not covered** — the composition test starts POSIX-tested execution-host daemons.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The prompt context uses the working-directory order plus one, since the system-prompt order table has no exec-host-policy entry.

</details>
