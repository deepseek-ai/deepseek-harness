---
description: "Let the model switch the host that its tool calls run on among registered execution hosts."
kind: "package-reference"
---

# @deepseek-ai/dsh-exec-host-policy

English | [中文](README.zh.md)

## Summary

Run tools that support execution hosts, such as `read`, `write`, and `edit`, on another machine registered in the [execution-host registry](../exec-host/README.md). In the default `switch` style, the selected host and directory apply to later calls and survive resume and fork. A Host plugin records a Session's allowed hosts and current host through `ctx.execHostPolicy`; `allowHostSwitch` lets the model switch hosts. The `parameter` style adds an optional host argument to these tools instead; the `prefix` style adds per-host copies, such as `build_read`. Other tools fail on another host, except tools that touch no machine. This experimental package requires explicit composition.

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

Insert the execution-host registry, at least one execution-host provider, and this plugin. The [Execution Host bundle](../client-ui-exec-host/README.md) inserts all three, with one execution host for each concrete `Host` alias of the user's SSH configuration and a New Session option that selects the host, and keeps `allowHostSwitch` off. The plugin selects the execution-host registry of its scope with `ctx.tools.setHosts()`, which offers the entries of whichever root that scope or a descendant scope, such as a preset, selects; its row can sit anywhere in the scope. The root plugin may load later or reload independently: while no root is loaded, the scope's tool calls fail with `TOOL_REGISTRY_UNAVAILABLE`, and once it loads, its tools run on the selected host. This overlay, passed with `--patch`, adds an SSH host to the base bundle:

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

Over a PTC root, the plugin offers `run_code` on the selected host, and the calls of each program inherit the host and directory of their `run_code` call. With `allowHostSwitch`, a program can call `list_host` and `change_host`. A selection applies from the next `run_code` call. The `prefix` style over a PTC root fails at load, since a prefixed `run_code` would lose its program-entry role. Unloading the plugin removes the execution-host registry, and the root's entries run locally again.

| Field | Default | Meaning |
|---|---|---|
| `style` | `switch` | How the model chooses a host: `switch` (`change_host`), `parameter` (an optional parameter on supported tools), or `prefix` (prefixed copies of supported tools) |
| `parameter` | `host` | Parameter name of the `parameter` style |
| `separator` | `_` | Separator between host and tool name in the `prefix` style |
| `localAlias` | `local` | Host name of the machine dsh runs on |
| `allowHostSwitch` | `false` | In the `switch` style, offer `list_host` and `change_host`, show the selected host to the model, and name the host of instruction and skill paths |

Other plugins read `allowHostSwitch` and the local alias from `ctx.execHostPolicy`. Without `allowHostSwitch`, a host that a Host plugin selects is the model's only machine: the working-directory line and the `workspace-write` root in the model's context give that host's directory; workspace instructions keep this machine's user-global instructions and add the host's `~/.dsh/AGENTS.md` and `~/.agents/AGENTS.md`, named by absolute path, before that host's checkout; the skill catalog holds the host's project and home skills, and other skills whose resources are at a URL or that have no resource base, and none installed on this machine; connector CLI paths and the DeepSeek Harness checkout and Web GUI URL of this machine are left out. With `allowHostSwitch`, this machine's user-global instructions and skills stay available while another host is selected, and instruction and skill paths name their host.

If you restrict which tools the model can call, include `list_host` so it can discover host names before it switches.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-exec-host-policy) is the exhaustive field reference. `list_host` lists the local alias and registered host names without connecting to them or switching hosts. `change_host`, offered only with `allowHostSwitch`, accepts a registered execution host handle or `localAlias`. Its optional `cwd` selects the host's directory for relative paths; a relative `cwd` resolves against the host's last directory. Without `cwd`, the host's last directory in this Session is selected again, else the daemon's working directory. Each call targets a host and a directory: in the `switch` style, the selected ones; in the `parameter` and `prefix` styles, the named host and the directory last selected there, else the host's default directory. The local host always uses the Session's working directory. An execution host handle equal to `localAlias` fails every `change_host` call with `EXEC_HOST_ALIAS_CONFLICT`; `list_host` and the `prefix` style leave that host out. Once the Session's log records the worktree plugin creating or entering a checkout, every `change_host` call fails with `HOST_SWITCH_AFTER_WORKTREE` before it contacts a host or changes the selection, also after the Session leaves the checkout or resumes, and from a `run_code` program; installing the worktree plugin alone does not block switching.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ExecHostToolRegistry` is the execution-host registry: it has no tools of its own, and `ctx.tools` includes in it a view of the root each viewing scope selects, resolved at every query. It offers that view as an `ExecHostStyle` rewrites it. `SwitchStyle` copies each entry that declares neither `host: 'explicit'` nor `'independent'`, preserving its prototype and property descriptors, and adds `resolveHost`, which returns the target the calling Agent's Session selected: the host and its directory. Each copy names its source in `origin`, which the PTC root's prompt sections follow. A style keeps one copy per root definition, because a model step admits only the entry objects it declared. The tools pipeline calls `resolveHost` once while preparing a root call, refuses unsupported combinations before policy, and gives program calls the target of their `run_code` call.

`ctx.execHostPolicy` is the Host service a Host plugin uses instead. Its operations are synchronous and contact no host. `setAllowedHosts(session, hosts)` replaces the machines the Session's tool calls may run on and changes nothing else: the calls stay on the machine they run on. An entry is the local machine, `{ kind: 'local' }`, or an execution host by handle with the directory relative paths resolve against there, `{ kind: 'exec-host', id, cwd }`. The call refuses an empty list, an execution host with an empty `id`, and a machine listed twice; it does not check that a host is registered or that a directory exists, so a caller that takes either from outside the process, such as the Remote of the [New Session option](../client-ui-exec-host/README.md), checks it on the host first. `allowedHosts(session)` reads the list, which is the local machine alone until one is recorded. `currentHost(session)` reads the machine the Session's calls run on, and `setCurrentHost(session, host)` runs the following calls on one machine, in the given directory of an execution host, without consulting the list; it refuses an execution host with an empty `id`, and a move of a Session that has used the worktree plugin. An `id` of at least one character is required because `workspace-root/change` records it and the working-directory reader rejects an empty one. The [subagent runtime](../../subagent/subagent/README.md) copies a parent's list to a local child through `setAllowedHosts` when the child starts and records the parent's current host in the child's starting directory change. `allowHostSwitch` and `localAlias` report the configuration that decides how model context describes hosts.

The list is the plugin record `plugin:exec-host-policy/allowed-hosts`, whose payload is the complete list; the last record of a log decides. A record whose payload fails validation is skipped, so the list before it remains the Session's list. The current host is recorded separately: `setCurrentHost` and `change_host` append `workspace-root/change` `{ cwd, host: { id, cwd } }`, whose `cwd` is the Session's current local directory and whose `host` names the execution host and its directory; selecting the local host appends `{ cwd }` alone. The plugin appends the event directly, reading the local directory in the same synchronous step: the working-directory service records a selection only in its asynchronous `set`, which needs the Session's Agent. Directory readers read only `cwd`, so they never treat a path on another host as a local directory. The host-only `execHostPolicy` projection folds both into the allowed hosts, the last directory of each execution host, and whether the Session used the worktree plugin.

Tools that support execution hosts read the target from `exec.host` and run through the execution-host registry themselves.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, configuration, prompt context, and style selection |
| [`src/style.ts`](src/style.ts) | `ExecHostToolRegistry`, `ExecHostStyle`, the shared style base, and definition copying |
| [`src/switch-style.ts`](src/switch-style.ts) | Switch style |
| [`src/parameter-style.ts`](src/parameter-style.ts), [`src/prefix-style.ts`](src/prefix-style.ts) | Parameter and prefix styles |
| [`src/aliases.ts`](src/aliases.ts) | Host names of the local and registered execution hosts |
| [`src/selection.ts`](src/selection.ts) | Allowed-hosts record, and the projection over it and `workspace-root/change` |
| [`src/list-host.ts`](src/list-host.ts), [`src/change-host.ts`](src/change-host.ts) | Host discovery, selection, and the remote directory check |
| [`src/service.ts`](src/service.ts) | `ctx.execHostPolicy`: the allowed hosts and current host of a Session, and whether the model can switch hosts |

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

In the switch style with `allowHostSwitch`, the plugin registers the [`list_host` and `change_host` tool schemas](../../../docs/tool-catalog.md#deepseek-aidsh-exec-host-policy). `list_host` takes no arguments and returns the host names and their display names, local first. `change_host` takes a `host` and an optional `cwd`, then reports the selected host and directory. Without the setting, the plugin registers neither tool.

##### Verbatim text for the `change_host` description

```markdown
Select the host that your following tool calls run on; tool names and parameters stay the same. Tools that do not support the selected host fail; select the local host to use them again. Called from a run_code program, the selection applies from the next run_code call, and the program keeps running on its current host.
```

#### Token effect

The two schemas have a fixed token cost. The host list adds result tokens only when the model calls `list_host`.

#### KV Cache effect

Registering or removing a host does not change the tool schemas. `list_host` adds its result to the conversation like any tool result.

### Selected host context

#### What the model sees

In the switch style with `allowHostSwitch` enabled, the runtime context directly after the working directory names the selected host. It names the local host when selected, so the model can see when execution returns to it, such as after a change to the local working directory. With `allowHostSwitch` disabled, this entry is absent even if a Host plugin selects a remote host; the separate working-directory entry then shows the selected host's directory. With `allowHostSwitch` enabled, the working-directory entry still shows the Session's local directory, and [workspace instruction](../../context/agent-instructions/README.md#model-experience) paths and the [base directory of a loaded skill](../../skill/tool-skill/README.md#model-experience) end with `on host "<host>"`, which names the local alias or the execution host that holds the file, as in `Instructions from: AGENTS.md on host "build"`.

##### Verbatim text while the local host is selected

```markdown
Tool calls run on the local machine, host "<local alias>".
```

##### Verbatim text while another host is selected

```markdown
Tool calls run on host "<host>" (<display name>) in directory "<cwd>"; relative paths resolve against that directory. The working directory applies to host "<local alias>". Tools that do not support this host fail.
```

#### Token effect

About 12 tokens per request while the local host is selected, and about 60 while another host is selected. Each instruction or skill path that names its host adds about 5 tokens. A host switch sends the workspace instructions whose files differ in the selected checkout, and the complete chain only when the working directory lies at another depth under its project root.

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

For each registered execution host, each supporting tool appears again as `<host><separator><tool>`, with its handle reduced to `[a-zA-Z0-9_-]`, and its description starts with `Runs on host "<handle>". `. Unprefixed tools run locally; this style registers neither host tool nor selected-host context.

#### Token effect

One full copy of each supporting tool schema per registered execution host, in every request.

#### KV Cache effect

Prefix-stable while the set of registered execution hosts stays the same; registering or removing an execution host changes the tool schemas and invalidates reuse from them onward.

### Tool calls on another host

#### What the model sees

Calls of tools that do not support the selected host fail with `HOST_UNSUPPORTED`.

#### Token effect

Ordinary tool-result tokens; the plugin adds no fixed text.

#### KV Cache effect

Append-only: results join the transcript like any tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only tools that support execution hosts run on another host** — every other tool fails with `HOST_UNSUPPORTED` while another host is selected, except tools whose calls take no target machine, which declare `host: 'independent'`. The error names the selected host and suggests switching back to the local host, also when the model cannot switch hosts.
- **The model switches hosts only where a deployment allows it** — no profile or bundle sets `allowHostSwitch`; the Execution Host bundle's New Session option records the host through `ctx.execHostPolicy`, and a composition that wants model-driven switching sets the flag.
- **The allowed hosts do not limit where calls run yet** — a Host plugin records the list and a child copies it, but `setCurrentHost`, `change_host`, the `parameter` style, and the `prefix` style accept every execution host and the local machine whatever the list holds. A local directory move, such as entering a worktree, also selects the local machine when the list does not hold it.
- **A list is recorded unchecked** — it can name a host that is not registered or a directory that does not exist, and a call there fails when it runs. An empty execution host `id` is refused, because `workspace-root/change` carries it. A list that drops the machine the Session's calls run on leaves the calls there until `setCurrentHost` or `change_host` selects another.
- **A Session that used the worktree plugin stays on this machine** — checkout records describe local directories, so `change_host` and `setCurrentHost` refuse to switch hosts in such a Session; start a new Session to use another host. The `parameter` and `prefix` styles do not check this, since their calls record no selection, and neither does a Host operation that passes `host` to `ctx.workingDirectory.set()`, which records the host as given.
- **A local directory move returns tool calls to this machine** — the working-directory service records Host moves, such as entering a worktree, as `workspace-root/change` without `host`, which selects the local host; call `change_host` again afterwards.
- **Unloading the plugin or resuming without it returns tool calls to this machine** — without the plugin, no style binds calls, so they run locally even when the Session's last `workspace-root/change` names another host; an older dsh or a composition without the plugin reads only its `cwd`. The selected-host context disappears with the plugin.
- **Only local child Agents inherit the hosts** — a child that the subagent runtime starts in this process copies its parent's allowed hosts and current host when the delegation starts, and later changes of the parent do not reach it. An external subagent backend runs its own process on this machine, and a Session that a schedule or another Session tool creates starts with the local machine alone.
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
