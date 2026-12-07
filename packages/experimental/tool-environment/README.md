---
description: "Let the model switch the host that its tool calls run on among registered execution environments."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-environment

English | [中文](README.zh.md)

## Summary

Run tools that support execution environments, such as `read`, `write`, and `edit`, on another machine registered in the [environment registry](../environment/README.md). In the default `switch` style, the selected host and directory apply to later calls and survive resume and fork. By default a Host plugin selects the host through `ctx.toolEnvironments`; setting `allowHostSwitch` lets the model list and switch hosts. The `parameter` style adds an optional host argument to these tools instead; the `prefix` style adds per-host copies, such as `build_read`. Other tools fail on another host, except tools that touch no machine. This experimental package requires explicit composition.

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

Insert the environment registry, at least one environment provider, and this plugin. The [Environment bundle](../client-ui-environment/README.md) inserts all three, with one environment for each concrete `Host` alias of the user's SSH configuration and a New Session option that selects the host, and keeps `allowHostSwitch` off. The plugin selects the environment registry of its scope with `ctx.tools.setEnvironments()`, which offers the entries of whichever root that scope or a descendant scope, such as a preset, selects; its row can sit anywhere in the scope. The root plugin may load later or reload independently: while no root is loaded, the scope's tool calls fail with `TOOL_REGISTRY_UNAVAILABLE`, and once it loads, its tools run on the selected host. This overlay, passed with `--patch`, adds an SSH host to the base bundle:

```yaml
- insert:
    - id: environment
      name: '@deepseek-ai/dsh-environment'
    - id: environment-ssh
      name: '@deepseek-ai/dsh-environment-ssh'
      config:
        handle: build
        displayName: Build machine
        host: build-box
    - id: tool-environment
      name: '@deepseek-ai/dsh-tool-environment'
```

Over a PTC root, the plugin offers `run_code` on the selected host, and the calls of each program inherit the host and directory of their `run_code` call. With `allowHostSwitch`, a program can call `list_host` and `change_host`. A selection applies from the next `run_code` call. The `prefix` style over a PTC root fails at load, since a prefixed `run_code` would lose its program-entry role. Unloading the plugin removes the environment registry, and the root's entries run locally again.

| Field | Default | Meaning |
|---|---|---|
| `style` | `switch` | How the model chooses a host: `switch` (`change_host`), `parameter` (an optional parameter on supported tools), or `prefix` (prefixed copies of supported tools) |
| `parameter` | `host` | Parameter name of the `parameter` style |
| `separator` | `_` | Separator between host and tool name in the `prefix` style |
| `localAlias` | `local` | Host name of the machine dsh runs on |
| `allowHostSwitch` | `false` | In the `switch` style, offer `list_host` and `change_host` and show the selected host to the model |

If you restrict which tools the model can call, include `list_host` so it can discover host names before it switches.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-environment) is the exhaustive field reference. `list_host` lists the local alias and registered host names without connecting to them or switching hosts. `change_host`, offered only with `allowHostSwitch`, accepts a registered environment handle or `localAlias`. Its optional `cwd` selects the host's directory for relative paths; a relative `cwd` resolves against the host's last directory. Without `cwd`, the host's last directory in this Session is selected again, else the daemon's working directory. Each call targets a host and a directory: in the `switch` style, the selected ones; in the `parameter` and `prefix` styles, the named host and the directory last selected there, else the host's default directory. The local host always uses the Session's working directory. An environment handle equal to `localAlias` fails every `change_host` call with `ENVIRONMENT_ALIAS_CONFLICT`; `list_host` and the `prefix` style leave that environment out. Once the Session's log records the worktree plugin creating or entering a checkout, every `change_host` call fails with `HOST_SWITCH_AFTER_WORKTREE` before it contacts a host or changes the selection, also after the Session leaves the checkout or resumes, and from a `run_code` program; installing the worktree plugin alone does not block switching.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`EnvironmentToolRegistry` is the environment registry: it has no tools of its own, and `ctx.tools` includes in it a view of the root each viewing scope selects, resolved at every query. It offers that view as an `EnvironmentStyle` rewrites it. `SwitchStyle` copies each entry that declares neither `environment: 'explicit'` nor `'independent'`, preserving its prototype and property descriptors, and adds `resolveEnvironment`, which returns the target the calling Agent's Session selected: the host and its directory. Each copy names its source in `origin`, which the PTC root's prompt sections follow. A style keeps one copy per root definition, because a model step admits only the entry objects it declared. The tools pipeline calls `resolveEnvironment` once while preparing a root call, refuses unsupported combinations before policy, and gives program calls the target of their `run_code` call.

`ctx.toolEnvironments` is the Host service a Host plugin uses instead: `hosts()` lists the selectable hosts, `selectionOf(session)` reads the selection, and `set(session, { host, cwd } | undefined)` records one after checking the directory with one remote function run. Both paths record the selection through `ctx.workingDirectory.setEnvironment`, which appends one `workspace-root/change` whose `cwd` is the Session's current local directory and whose `environment` `{ id, cwd }` names the host and its directory; selecting the local host appends the event without `environment`. The event repeats the saved environment the Session follows, and a selection equal to the recorded one appends nothing. Directory readers read only `cwd`, so they never treat a path on another host as a local directory. The host-only `toolEnvironment` projection folds these events into the selected environment and the last directory of each environment.

Tools that support environments read the target from `exec.environment` and run through the environment registry themselves.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, configuration, prompt context, and style selection |
| [`src/style.ts`](src/style.ts) | `EnvironmentToolRegistry`, `EnvironmentStyle`, the shared style base, and definition copying |
| [`src/switch-style.ts`](src/switch-style.ts) | Switch style |
| [`src/parameter-style.ts`](src/parameter-style.ts), [`src/prefix-style.ts`](src/prefix-style.ts) | Parameter and prefix styles |
| [`src/aliases.ts`](src/aliases.ts) | Host names of the local and registered environments |
| [`src/selection.ts`](src/selection.ts) | Selection projection over `workspace-root/change` |
| [`src/list-host.ts`](src/list-host.ts), [`src/change-host.ts`](src/change-host.ts) | Host discovery, selection, and the remote directory check |
| [`src/service.ts`](src/service.ts) | `ctx.toolEnvironments`: hosts, selection, and recording one |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Environment registry](../environment/README.md) — handles, remote functions, and connection lifecycle.
- [Environment subsystem](../../../docs/subsystems/environment.md) — public service reference.
- [File tools](../../fs/tool-fs/README.md) — `read`, `write`, and `edit` on another host.

-----

<a id="model-experience"></a>
## Model Experience

### Host discovery and selection schemas

#### What the model sees

In the switch style with `allowHostSwitch`, the plugin registers the [`list_host` and `change_host` tool schemas](../../../docs/tool-catalog.md#deepseek-aidsh-tool-environment). `list_host` takes no arguments and returns the host names and their display names, local first. `change_host` takes a `host` and an optional `cwd`, then reports the selected host and directory. Without the setting, the plugin registers neither tool.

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

In the switch style with `allowHostSwitch` enabled, the runtime context directly after the working directory names the selected host. It names the local host when selected, so the model can see when execution returns to it, such as after a change to the local working directory. With `allowHostSwitch` disabled, this entry is absent even if a Host plugin selects a remote host. The separate working-directory entry still shows the Session's local directory.

##### Verbatim text while the local host is selected

```markdown
Tool calls run on the local machine, host "<local alias>".
```

##### Verbatim text while another host is selected

```markdown
Tool calls run on host "<host>" (<display name>) in directory "<cwd>"; relative paths resolve against that directory. The working directory applies to host "<local alias>". Tools that do not support this host fail.
```

#### Token effect

About 12 tokens per request while the local host is selected, and about 60 while another host is selected.

#### KV Cache effect

The runtime context follows the cached system prompt; selecting another host or directory replaces this entry and invalidates reuse from the runtime context onward.

### Host parameter in the `parameter` style

#### What the model sees

Tools that support environments receive an optional string parameter named by `parameter`, described as `Host to run this call on. Omit it, or pass "<local alias>", to run on the local machine.` Other tool schemas are unchanged; this style registers neither host tool nor selected-host context.

#### Token effect

About 25 tokens per supporting tool schema, in every request.

#### KV Cache effect

Prefix-stable; the parameter text does not change with registrations.

### Prefixed tools in the `prefix` style

#### What the model sees

For each registered environment, each supporting tool appears again as `<host><separator><tool>`, with its handle reduced to `[a-zA-Z0-9_-]`, and its description starts with `Runs on host "<handle>". `. Unprefixed tools run locally; this style registers neither host tool nor selected-host context.

#### Token effect

One full copy of each supporting tool schema per registered environment, in every request.

#### KV Cache effect

Prefix-stable while the set of registered environments stays the same; registering or removing an environment changes the tool schemas and invalidates reuse from them onward.

### Tool calls on another host

#### What the model sees

Calls of tools that do not support the selected host fail with `ENVIRONMENT_UNSUPPORTED`.

#### Token effect

Ordinary tool-result tokens; the plugin adds no fixed text.

#### KV Cache effect

Append-only: results join the transcript like any tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only tools that support environments run on another host** — every other tool fails with `ENVIRONMENT_UNSUPPORTED` while another host is selected, except tools whose calls take no target machine, which declare `environment: 'independent'`.
- **The model switches hosts only where a deployment allows it** — no profile or bundle sets `allowHostSwitch`; the Environment bundle's New Session option selects the host through `ctx.toolEnvironments.set()`, and a composition that wants model-driven switching sets the flag.
- **A Session that used the worktree plugin stays on this machine** — checkout records describe local directories, so `change_host` refuses to switch hosts in such a Session; start a new Session to use another host. The `parameter` and `prefix` styles do not check this, since their calls record no selection.
- **A local directory move returns tool calls to this machine** — the working-directory service records Host moves, such as entering a worktree, as `workspace-root/change` without `environment`, which selects the local host; call `change_host` again afterwards.
- **Unloading the plugin or resuming without it returns tool calls to this machine** — without the plugin, no style binds calls, so they run locally even when the Session's last `workspace-root/change` names another host; an older dsh or a composition without the plugin reads only its `cwd`. The selected-host context disappears with the plugin.
- **Child Agents start on this machine** — subagent and workflow children have Sessions of their own, whose selection starts at the local host.
- **Selecting a host notifies directory observers** — readers of `workspace-root/change`, such as the change-request panel, receive each selection as an event with an unchanged `cwd` and may re-inspect the local checkout.
- **Result paths carry no host** — `path` values in results are paths on the selected host, with no marker naming it.
- **Remote confinement needs a runner for commands only** — a call on another host runs under the mode it resolved, or the wider mode a person approved on this host. The daemon's file guard fences the writes of `write`, `edit`, and `apply_patch` there on any platform, while a `bash` command under `read-only` or `workspace-write` needs a usable sandbox runner on that host (`bwrap` on Linux) and otherwise fails with `SANDBOX_UNAVAILABLE` instead of running unconfined. No additional writable roots are sent.
- **This plugin requests no approval** — a call on another host runs without an approval prompt; policy is the only gate.
- **Windows is not covered** — the composition test starts POSIX-tested environment daemons.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The prompt context uses the working-directory order plus one, since the system-prompt order table has no tool-environment entry.

</details>
