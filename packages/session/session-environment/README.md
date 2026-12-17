---
description: "Record the saved environment a Session follows, keep its other directories in step with it, grant workspace-write under them, and list them in the model context, for maintainers composing Sessions that work in several directories."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-environment

English | [中文](README.zh.md)

## Summary

Record and apply the saved environment a Session follows. A Session's log names the environment in `environment/change`, the Session event this package declares, and the workspace registry stores the environment's directories. When a turn starts, this plugin records the environment of a Session whose log names none and lists the environment's directories; it lets `workspace-write` modify files under the ones that can be used, and lists the same directories in the model context. The `dsh-base` bundle mounts it.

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

A profile built on `dsh-base` already has this plugin. Another composition mounts it beside `agents`, `fs`, `sandboxPolicy`, `sessionProjections`, and `systemPrompt` providers; it has no configuration.

```yaml
- name: '@deepseek-ai/dsh-session-environment'
```

The [workspace registry](../../workspace/workspace/README.md) is optional, and it stores the directories. Where it is mounted, the plugin follows its saved environments; elsewhere, such as a headless run that resumes a stored Session, a Session keeps the record in its log and has no other directory.

### Which directories a Session may use

A Session's other directories are the directories of the environment it follows, in the environment's order, besides the directory the Session started in. A Session whose log names no environment, or whose environment the registry no longer stores, has none. Before the plugin registers them, it leaves out:

- a directory that is not an existing directory under its own physical path. The sandbox refuses a write root that is missing, is no directory, or is reached through a symlink, and would then refuse every confined operation of the Session;
- the Session's main folder, which is the directory its header records, and any directory inside it. While the Session works in its main folder, the workspace root covers those files. A Session that a Host operation moved elsewhere, such as into a worktree, works in the directory it moved to and cannot write the main folder unless another listed directory contains it;
- a directory that another remaining directory contains.

A directory of the environment that contains the main folder stays, so the whole outer directory is writable, including the main checkout while the Session works in a worktree of it.

Each remaining directory is granted through `ctx.sandboxPolicy.registerWritableRoot`, in the environment's order, and the plugin's own runtime-context contribution names the same directories to the model. A grant follows that method's rules: it applies to that Session only, to operations that resolve their policy afterwards, and it is not stored with the Session. `read-only` grants no write, and the directories are still named. A directory that cannot be inspected counts as missing; the plugin logs one warning per Session and directory.

### When the directories are listed and inspected

The plugin lists the environment's directories from the registry when it first reads an Agent and at the first step of each turn. It first reads an Agent at its creation, which includes resume, fork, clear, and compaction, before the Agent accepts input. A turn that is already running keeps the list it started with, a Session that receives no further message never changes, and replacing an environment's resources writes no Session event.

Before every model request, in the `agent/pre-step` waterfall, once per step, the plugin inspects the listed directories: one that disappeared stops being granted and listed, and one that returned is granted and listed. The inspection writes no event either.

An Agent that existed before the plugin was mounted is read at its next model request. Disposing the Agent or unloading the plugin removes the registrations; a read still in flight then registers nothing, and the unload waits for it.

### When the environment is recorded

The record is one `environment/change` Session event that carries the environment's id. The last event answers which environment a Session follows, and a Session without the event follows none. The event names the environment only: its directories stay in the workspace registry, so the event grants nothing, and it never enters the model transcript. This package declares the event and folds it in the Host-only `environment` Session projection; a fork inherits the record with the copied events.

The plugin writes the record at the first step of a turn, before the directories are listed, and only for a Session whose log names no environment:

- a Session that a workspace accounts records the default environment of that workspace, wherever the Session started;
- the Session of a subagent records the environment that the log of its creator names, while the creator has a live Agent.

A Session that neither rule covers follows none, and its next turn asks again. Joining a workspace writes nothing: a Session created in a workspace carries the record from its first turn on, and a Session that was stored before this plugin existed, or imported, from its next turn on. From then on the Session follows that environment by id, so a new main directory of the environment does not end it. A Session that started in none of the environment's directories gains all of them. A record that cannot be written is logged; that turn runs without other directories, and the next turn writes it.

The plugin never replaces or removes a recorded environment, and no operation makes a Session follow another one. Deleting a workspace deletes its environment: a Session that followed it keeps the record and its own directory, and has no other directory from its next turn on. The Session's own main folder and current directory never move.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers the `environment` projection before it installs its listeners, and listens to `agent/created`, `agent/pre-step`, and `agent/disposed`. In `agent/pre-step` it records an environment that is not recorded yet and lists the environment's directories at step 1, then inspects the listed directories, then calls `next()`, so the loop's context refresh for that request already renders what the step recorded and registered. Reads of one Session run one after another, and a read that fails is logged and leaves the record and the registrations as they are. The plugin keeps, per Session, the listed directories, the registered ones, and the Agent they belong to; its `session-environment:other-directories` context renders the registered ones at each request and contributes nothing while there are none. Its context owns every registration, so unloading the plugin removes them all; the unload first cancels and waits for the reads a step has started.

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | The `environment/change` event and its projection, listeners, the registrations of each Session, and the record of an environment that is not recorded yet |
| [`src/directories.ts`](src/directories.ts) | The three filters over an environment's directories |
| [`src/follow.ts`](src/follow.ts) | Which of an environment's directories are a Session's other directories |

No runtime invariant companion is published: the sandbox policy owns the grants, and the workspace registry owns the environments and their directories. This package stores only the environment's id, in the Session log, and renders its context sentence from the directories it granted.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Sandbox policy](../../sandbox/sandbox-policy/README.md) — registration rules and the model-visible policy text.
- [Workspace registry](../../workspace/workspace/README.md) — workspaces and the default environment each owns.
- [Model decision](../../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.md) — why a Session's log names its environment by id and why grants are registered again on every creation.

-----

<a id="model-experience"></a>
## Model Experience

### Other directories of a Session

#### What the model sees

One `session-environment:other-directories` contribution in the runtime-context snapshot, between the working directory and the file policy, while the Session has at least one registered directory: `Other directories of this session: <JSON array of absolute paths>.`, in the environment's order. It stays when optional runtime context is disabled, and a Session without other directories receives no contribution. It is required for the reason the working directory's contribution is: both state where the Session works. The sandbox policy's `sandbox:policy` context, which is optional, lists the same directories under `Additional writable directories` while the Session's mode is `workspace-write`; under `read-only` and `danger-full-access` it names no directory, so this sentence is the one that names them in every mode.

#### Token effect

One sentence whose length follows the registered paths, carried in the context message of the first request and of each request after the list changed; zero for a Session without other directories.

#### KV Cache effect

The stable system prompt is unaffected. A registration that is added or removed changes this contribution and the policy contribution, which appends one full context snapshot after retained history; earlier messages keep their cached prefix, and a Session without other directories receives no additional message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Between reads** — a directory that is removed during a step stays registered until the next model request, and the Session's confined operations in that step fail with `SANDBOX_INVALID_ROOT` until then.
- **Persistent processes** — a persistent shell, terminal, or PTC runtime keeps the permissions it started with, so it can write a directory that left the environment until it exits.
- **Windows** — process confinement ignores additional writable directories there; file tools honor them, sandboxed shell commands cannot write them.
- **Linked worktrees among the other directories** — the [Git directory grant](../../experimental/sandbox-policy-git/README.md) reads only the Session's current directory, so `git add` and `git commit` in another directory that is itself a linked worktree are denied under `workspace-write`.
- **Instructions and skills** — `AGENTS.md` files and skills of the other directories are not read; file views, `@` references, change summaries, and language servers cover the current directory only.
- **Deleted environments and compositions without a workspace registry** — the log stores the environment's id, not its directories. A Session whose workspace was deleted, and a Session opened by a profile that mounts no registry, have no other directory.
- **Remote execution hosts** — an environment's directories are local paths and apply to calls that run on this machine.
- **One environment per Session** — nothing makes a Session follow another environment once its log names one.
- **Out-of-process children** — a child Agent that runs in another DSH process through the SDK receives only its working directory, not the parent's environment record.
- **Subagents whose creator is not live** — a subagent whose first turn starts while its creator has no live Agent records nothing then and has no other directory.
- **Sessions without an Agent** — only Sessions of live Agents receive registrations.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
