---
description: "Required runtime context that names the Session's working directory in every model request, for users and maintainers composing the directory service."
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory-context

English | [中文](README.zh.md)

## Summary

`dsh-working-directory-context` tells the model which directory it works in. Every request of an Agent carries the required runtime-context line `Current working directory: "<path>".`, which stays when optional runtime context is off and never enters the system prompt. Before each request the plugin validates the Session's directory through [`dsh-working-directory`](../../session/working-directory/README.md), so a directory that disappeared is replaced by the original project first. The `dsh-base` and `dsh-sdk-minimal` bundles mount it beside the directory service.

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

Mount this plugin in a composition with `@deepseek-ai/dsh-working-directory` and `@deepseek-ai/dsh-system-prompt`, the two services it injects. It takes no configuration.

```yaml
- name: '@deepseek-ai/dsh-working-directory-context'
```

The line names the directory `ctx.workingDirectory.get(session)` reports after validation. With the experimental [`dsh-tool-exec-host`](../../experimental/tool-exec-host/README.md) plugin and `allowHostSwitch: false`, an execution host that the Session selected is the Agent's only machine, and the line names the directory on that host instead.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design of the plugin; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The plugin registers the required `working-directory:current` entry at the `WORKING_DIRECTORY` context order, 100, without variable interpolation, and a `system-prompt/assemble` listener with `prepend: true`, which makes it the outermost listener. For an assembly with an Agent, the listener awaits `ctx.workingDirectory.ensure(agent, signal)`, which may commit a recovery and queue its notice, runs the inner listeners, and then writes the entry with the current text: it adds the entry when an inner listener removed it and overwrites replaced text. Assemblies without an Agent carry no entry. Each assembly reads the optional `ctx.toolExecHosts` service through `ctx.get`, so the plugin has no runtime dependency on tool-exec-host.

Disposing the plugin removes the entry and the listener. An assembly that is in progress when the plugin is disposed rejects with `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: the context entry and the assembly listener |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough.

- [Working directories](../../../docs/subsystems/working-directory.md) — directory selection, recovery, and model context.
- [`dsh-working-directory`](../../session/working-directory/README.md) — the directory service this plugin validates through and reads.
- [`dsh-tool-exec-host`](../../experimental/tool-exec-host/README.md) — execution-host selection and `allowHostSwitch`.
- [Context group map](../README.md) — sibling request-context packages.

-----

<a id="model-experience"></a>
## Model Experience

### Working directory context

#### What the model sees

One required runtime-context line for every request of an Agent, also when optional runtime context is off. `<path>` is the Session's directory, or the selected execution host's directory while `ctx.toolExecHosts` reports that the model cannot switch hosts. It is JSON-quoted and never interpolated, so `{{name}}` in a directory name stays literal, and a prompt-assembly transform cannot remove or replace the line.

##### Runtime-context line

```markdown
Current working directory: "<path>".
```

#### Token effect

One short line in each runtime-context snapshot. A changed directory, a recovery, or a host selection that changes the named directory appends one snapshot; an unchanged directory adds nothing.

#### KV Cache effect

The line stays out of the system prompt, so the cached prefix is the same in every directory; a changed value appends one runtime-context snapshot after retained history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Missing original project** — when the Session's directory and the original project are both unavailable, `ensure` rejects and every model turn fails until a directory is [restored or selected](../../session/working-directory/README.md#known-limitations-and-deferred-work).
- **Local directory validated while an execution host is named** — the plugin calls `ensure` for the Session's local directory even while the line names an execution host's directory. A recovery records a `workspace-root/change` without `host`, which selects the local host, so the line and the following tool calls return to this machine.
- **Host directory not revalidated** — the line names the execution host's directory as the selection recorded it; nothing checks before a request that the directory still exists on that host.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
