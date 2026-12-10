---
description: "Keep a Session's other directories in step with the saved environment it follows, grant workspace-write under them, and list them in the model context, for maintainers composing Sessions that work in several directories."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-environment

English | [中文](README.zh.md)

## Summary

Apply the saved environment a Session follows. A Session's log records, in the `environment` of `workspace-root/change`, the environment it follows and the other directories copied from it. This plugin copies the environment's current directories into that record when a turn starts, lets `workspace-write` modify files under the recorded directories that can be used, and lists the same directories in the model context. The `dsh-base` bundle mounts it.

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

A profile built on `dsh-base` already has this plugin. Another composition mounts it beside `agents`, `fs`, `sandboxPolicy`, `systemPrompt`, and `workingDirectory` providers; it has no configuration.

```yaml
- name: '@deepseek-ai/dsh-session-environment'
```

The [workspace registry](../../workspace/workspace/README.md) is optional. Where it is mounted, the plugin follows its saved environments; elsewhere, such as a headless run that resumes a stored Session, the plugin applies the directories the log already records and copies nothing.

### Which directories a Session may use

The Session's log keeps the environment's other directories as the environment listed them. Before the plugin registers them, it leaves out:

- a directory that is not an existing directory under its own physical path. The sandbox refuses a write root that is missing, is no directory, or is reached through a symlink, and would then refuse every confined operation of the Session;
- the Session's main folder, which is the directory its header records, and any directory inside it. The workspace root already covers those files, and a Session that moved into a worktree of the main folder works on the copy there;
- a directory that another remaining directory contains.

A recorded directory that contains the main folder stays, so the whole outer directory is writable, including the main checkout while the Session works in a worktree of it.

Each remaining directory is granted through `ctx.sandboxPolicy.registerWritableRoot`, in recorded order, and the plugin's own runtime-context contribution names the same directories to the model. A grant follows that method's rules: it applies to that Session only, to operations that resolve their policy afterwards, and it is not stored with the Session. `read-only` grants no write, and the directories are still named. A directory that cannot be inspected counts as missing; the plugin logs one warning per Session and directory.

### When the directories are read

The plugin reads the recorded directories at two points:

- when an Agent is created, which includes resume, fork, clear, and compaction, before the Agent accepts input;
- before every model request, in the `agent/pre-step` waterfall, once per step. A directory that disappeared stops being granted and listed there, and one that returned or joined the record is granted and listed. Neither writes an event.

A `workspace-root/change` starts no read. A directory that left the record loses its grant in the step that commits the event; a directory that joined it is granted by the read before the next model request, which in the step that copies the environment is the read of that same step and uses the main folder the copy resolved.

An Agent that existed before the plugin was mounted is read at its next model request. Disposing the Agent or unloading the plugin removes the registrations; a read still in flight then registers nothing, and the unload waits for it. A read whose record was replaced while it inspected directories registers nothing either; the next read decides.

### When the environment is copied

The plugin writes the record at two points, each as one `workspace-root/change` through `ctx.workingDirectory.setEnvironment`.

When a live Session joins a workspace, on the registry's `workspace/session-attached`: a Session whose log names no environment records the default environment of that workspace, when the Session started in that environment's main directory. The registry awaits the write before `attachSession` resolves, so a Session created in a workspace carries the record before its first turn. From then on the Session follows that environment by id: a new main directory of the environment or the deletion of the workspace before the first turn does not end it. A Session without a live Agent at that moment, and one that started elsewhere, record nothing then.

At the first step of each turn, before the directories are read, the plugin compares the Session's record with the registry:

- A Session that follows an environment takes the environment's directories other than its own main folder, in the environment's order, when that set differs from the recorded one. A new order alone, and a new main directory of the environment, change nothing. A deleted environment leaves the record as it is.
- A Session whose log names no environment, such as one stored before this plugin existed or one that joined its workspace without a live Agent, adopts the default environment of the workspace that accounts it by the same rule. A Session that started elsewhere, or that no workspace accounts, follows none.

A recorded environment is replaced and never removed. A turn that is already running keeps its directories, a Session that receives no further message never changes, and the Session's own main folder and current directory never move.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin listens to `agent/created`, `agent/pre-step`, `agent/disposed`, the registry's `workspace/session-attached`, and a prepended `session/event`. In `agent/pre-step` it copies the environment at step 1, then reads the directories, then calls `next()`, so the loop's context refresh for that request already renders what the step recorded and registered. Reads of one Session run one after another; a read whose record changed while it inspected directories registers nothing, leaving the next step's read to apply the new record. The `session/event` listener starts no read: it only ends the grant of a directory that left the record. The plugin keeps, per Session, the registered directories and the Agent they belong to; its `session-environment:other-directories` context renders that list at each request and contributes nothing while it is empty. Its context owns every registration, so unloading the plugin removes them all; the unload first cancels and waits for the work a step or a join has started, including the first step's read of the main folder.

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | Listeners, the registrations of each Session, and the turn-start copy |
| [`src/directories.ts`](src/directories.ts) | The three filters over the recorded directories |
| [`src/follow.ts`](src/follow.ts) | The record a Session should hold, decided from the registry's environments |

No runtime invariant companion is published: the sandbox policy owns the grants, the working-directory service owns the record, and the workspace registry owns the environments; this package stores none of them and renders its context sentence from the directories it granted.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Working directory](../working-directory/README.md) — the `environment` record, its single writer, and the context sentence.
- [Sandbox policy](../../sandbox/sandbox-policy/README.md) — registration rules and the model-visible policy text.
- [Workspace registry](../../workspace/workspace/README.md) — workspaces and the default environment each owns.
- [Model decision](../../../.agents/notes/implemented/architecture/2026-12-07-session-environment-profiles.md) — why a Session records its directories and why grants are registered again on every creation.

-----

<a id="model-experience"></a>
## Model Experience

### Other directories of a Session

#### What the model sees

One `session-environment:other-directories` contribution in the runtime-context snapshot, between the working directory and the file policy, while the Session has at least one registered directory: `Other directories of this session: <JSON array of absolute paths>.`, in recorded order. It stays when optional runtime context is disabled, and a Session without other directories receives no contribution. The sandbox policy's `sandbox:policy` context lists the same directories under `Additional writable directories` while the Session's mode is `workspace-write`.

#### Token effect

One sentence whose length follows the registered paths, carried in the context message of the first request and of each request after the list changed; zero for a Session without other directories.

#### KV Cache effect

The stable system prompt is unaffected. A registration that is added or removed changes this contribution and the policy contribution, which appends one full context snapshot after retained history; earlier messages keep their cached prefix, and a Session without other directories receives no additional message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Between reads** — a directory that is removed during a step stays registered until the next model request, and the Session's confined operations in that step fail with `SANDBOX_INVALID_ROOT` until then.
- **Persistent processes** — a persistent shell, terminal, or PTC runtime keeps the permissions it started with, so it can write a directory that left the record until it exits.
- **Windows** — process confinement ignores additional writable directories there; file tools honor them, sandboxed shell commands cannot write them.
- **Linked worktrees among the other directories** — the [Git directory grant](../../experimental/sandbox-policy-git/README.md) reads only the Session's current directory, so `git add` and `git commit` in another directory that is itself a linked worktree are denied under `workspace-write`.
- **Instructions and skills** — `AGENTS.md` files and skills of the other directories are not read; file views, `@` references, change summaries, and language servers cover the current directory only.
- **Remote execution hosts** — the recorded directories are local paths and apply to calls that run on this machine.
- **Out-of-process children** — a child Agent that runs in another DSH process through the SDK receives only its working directory, not the parent's environment record.
- **Sessions without an Agent** — only Sessions of live Agents receive registrations.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
