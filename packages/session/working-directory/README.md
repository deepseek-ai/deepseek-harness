---
description: "Change one Session’s working directory while existing processes retain theirs. The selected directory survives replay and appears in user context. A missing directory restores the original project when it remains available."
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory

English | [中文](README.zh.md)

## Summary

Change one Session’s working directory while existing processes retain theirs. The selected directory survives replay and appears in user context. A missing directory restores the original project when it remains available.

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

Mount alongside `fs`, `sessionProjections`, and `systemPrompt`. `defaultDirectory` selects an absolute fallback for Sessions without an original directory; omission uses the launch directory. See the [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-working-directory).

```yaml
- name: '@deepseek-ai/dsh-working-directory'
```

-----

Client programs that read the `workingDirectory` and `workingDirectoryEnvironment` projections import their type declarations from `@deepseek-ai/dsh-working-directory/types`, which loads no runtime code. `workingDirectoryEnvironment` is the tool environment the last `workspace-root/change` selected, as `{ id, cwd }`, or null while tool calls run on the host; an open Session's client view carries it, and a Session list summary does not.

`get(session)` reads the recorded directory; `environment(session)` reads the tool environment that the last `workspace-root/change` selected, or undefined while calls run on the host. Consumers that must read the same files as the Agent's tool calls, such as project instruction and skill discovery, resolve their checkout from `environment`. `envProfile(session)` reads the saved environment the Session follows and the other directories copied from it, or undefined while it follows none.

The service is the only writer of `workspace-root/change`, and each event states the directory, the tool environment, and the followed environment together. `set(agent, path)` moves the directory, selects the local tool environment, and keeps the followed environment. `setEnvironment(session, selection)` records a tool-environment selection and `setEnvProfile(session, envProfile)` records the followed environment with its complete list of other directories; each keeps the other two parts, and a call that names what is already recorded records nothing. A plugin that appends the event itself drops the parts it does not write ([upgrade guide](../../../docs/upgrade-guide/v0.2.3-alpha.4/workspace-root-change-writer/guide.md)).

`registerOtherDirectory(session, directory)` lists one more directory of a Session in its model context. The registration is an effect of the calling context, applies to that Session only, and is never stored: the plugin that decides which recorded directories are in effect registers them again for every Agent. The [session environment plugin](../session-env-profile/README.md) is that plugin for the directories of `envProfile`.

Directory validation and publication delegate through `working-directory/access`, so the owner of a directory being removed can hold `ensure` and `set` into that directory until its operation settles. A listener waits only for an operation on the requested or current path, honours the request's `signal` while waiting, and otherwise calls `next()` at once; a rejection fails that access and leaves the recorded directory unchanged, with no fallback. Existing subprocesses keep their own directories.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Session projection owns the effective directory and exposes it in Session observations, so cold readers can use it without activating an Agent; the header continues to identify the original project. Every change is a `workspace-root/change` that the service writes through one private entry, which states the complete state: `cwd`, the optional `environment` naming the tool environment and directory that later tool calls target, and the optional `envProfile` naming the followed saved environment and its other directories. The directory fold reads only `cwd`; a separate `workingDirectoryEnvironment` projection folds the selection for `environment(session)` and gives an open Session's client view the same value; a host-only `envProfile` projection folds the followed environment for `envProfile(session)`. A move writes no `environment`, so it selects the local environment, and repeats the recorded `envProfile`. The directories other plugins registered for the model context live in a per-Session map of the service, outside the log. The fold ignores the `working-directory/change` events earlier releases stored, which no writer records now, so a directory the model once chose never becomes the workspace. Changes serialize per Session, validate through the filesystem provider, check cancellation and Agent lifetime, commit an event, and queue a user-context notice. If notice queuing fails after commit, the operation returns the committed directory and logs a warning; the next request or resume still receives the required directory context. Prompt assembly validates the current directory before publishing its required context contribution. Existing processes and sandbox grants keep their independent ownership. The [service implementation](src/index.ts) defines the API. Failures are `WorkingDirectoryError` instances: `WORKING_DIRECTORY_INVALID` for an empty or malformed path, `WORKING_DIRECTORY_NOT_FOUND` when a requested change names no existing directory, and `WORKING_DIRECTORY_UNAVAILABLE` when neither the current directory nor the original project exists or the service has been disposed.

No runtime invariant companion is published because the service reads its only directory state from the Session projection and checks filesystem validity at use.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Working directories](../../../docs/subsystems/working-directory.md) — shared runtime behavior.
- [Session group](../README.md) — durable Session services.
- [Testing](../../../docs/testing.md) — composition and replay verification.

-----

<a id="model-experience"></a>
## Model Experience

### Working directory context

#### What the model sees

The current value is `Current working directory: <JSON-quoted absolute path>.` While other directories are registered for the Session, the same line continues with `Other directories of this session: <JSON array of absolute paths>.`, in registration order and without repeats. Each committed change of the directory, including automatic recovery, attempts to queue a user-context notice through the ordinary Agent inbox; a change of the other directories queues none. Cancellation or disposal may discard unadmitted notices; the durable directory remains available to the next request. Directory context stays outside the system prompt and remains enabled when optional runtime context is disabled.

#### Token effect

The initial snapshot and changed values add user-context tokens; unchanged snapshots are not repeated.

#### KV Cache effect

Directory transitions append context without replacing the stable system-prompt prefix. A changed directory, a recovery, or a changed set of other directories creates new context after retained history; a Session without other directories renders the same text as before.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Stored directory changes** — a Session stored by an earlier release resumes in its original project, even when it had entered a worktree or its model had changed directory. `enter_worktree` or another Host move returns it to the worktree.
- **Missing original project** — when the current directory and the original project are both unavailable, prompt assembly rejects every model turn, including chat-only turns. The service does not choose or recreate a repository. Restore the original directory, or use SDK `setWorkingDirectory` (`set_working_directory` in Python) or `ctx.workingDirectory.set` to select an existing absolute directory before retrying. Existing shells retain their process-local directories.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
