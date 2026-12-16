---
description: "Validate the Session's working directory and control when the model sees it in runtime context."
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory-context

English | [中文](README.zh.md)

## Summary

`dsh-working-directory-context` tells the model which directory it works in. By default, the directory remains visible even when an Agent suppresses optional runtime context. A preset can omit the line while the Host continues to validate the directory. Before each request the plugin validates the Session's directory through [`dsh-working-directory`](../../session/working-directory/README.md), so a directory that disappeared is replaced by the original project first. The `dsh-base` and `dsh-sdk-minimal` bundles mount it beside the directory service.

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

Mount this plugin in a composition with `@deepseek-ai/dsh-working-directory` and `@deepseek-ai/dsh-system-prompt`, the two services it injects. The [`required` setting](../../../docs/config-catalog.md#deepseek-aidsh-working-directory-context) defaults to `true`.

```yaml
- name: '@deepseek-ai/dsh-working-directory-context'
```

To omit the line in one preset, keep the Host row and mount this plugin in that preset with `required: false` and the persona’s `includeRuntimeContext: false`. The [Chat preset](../../bundle/web-app/presets/chat.patch.yml) uses both settings. With optional runtime context enabled, the line remains visible. Directory changes and recovery still queue separate notices.

The line names the directory `ctx.workingDirectory.get(session)` reports after validation. With the experimental [`dsh-exec-host-policy`](../../experimental/exec-host-policy/README.md) plugin, while `ctx.execHostPolicy.canSwitchHosts(session)` is false because the Session may use one machine, an execution host that the Session selected is the Agent's only machine, and the line names the directory on that host instead.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design of the plugin; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The Host registers the `working-directory:current` entry at the `WORKING_DIRECTORY` context order, 100, without variable interpolation, and a `system-prompt/assemble` listener with `prepend: true`, which makes it the outermost listener. For an assembly with an Agent, the listener awaits `ctx.workingDirectory.ensure(agent, signal)`, which may commit a recovery and queue its notice, runs the inner listeners, and then writes the entry with the current text: it adds the entry when an inner listener removed it and overwrites replaced text. Assemblies without an Agent carry no entry. Each assembly reads the optional `ctx.execHostPolicy` service through `ctx.get`, so the plugin has no runtime dependency on exec-host-policy.

A scoped row with `required: false` overrides the entry without installing another validation listener. The prompt registry applies the scoped setting after the assembly listeners run and again at request admission. Disposing the override restores the Host entry.

Disposing the Host row removes its entry and listener. An assembly in progress then rejects with `WorkingDirectoryError` `WORKING_DIRECTORY_UNAVAILABLE`.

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
- [`dsh-exec-host-policy`](../../experimental/exec-host-policy/README.md) — execution-host selection and `canSwitchHosts`.
- [Context group map](../README.md) — sibling request-context packages.

-----

<a id="model-experience"></a>
## Model Experience

### Working directory context

#### What the model sees

When included, the directory appears as one line of user context. `<path>` is the Session's directory, or the selected execution host's directory while `ctx.execHostPolicy` reports that the model cannot switch hosts. It is JSON-quoted and never interpolated, so `{{name}}` in a directory name stays literal, and a prompt-assembly transform cannot remove or replace the line.

##### Runtime-context line

```markdown
Current working directory: "<path>".
```

#### Token effect

A visible directory adds one line to the runtime-context snapshot. A changed directory, a recovery, or a host selection that changes the named directory appends one snapshot; an unchanged directory adds nothing.

#### KV Cache effect

The line stays out of the system prompt, so the cached prefix is the same in every directory; a change to the visible value appends one runtime-context snapshot after retained history.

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
