---
description: "Change one Session’s working directory while existing processes retain theirs. The selected directory survives replay, and each directory change queues a notice for the model. A missing directory restores the original project when it remains available."
kind: "package-reference"
---

# @deepseek-ai/dsh-working-directory

English | [中文](README.zh.md)

## Summary

Change one Session’s working directory while existing processes retain theirs. The selected directory survives replay, and each directory change queues a notice for the model. A missing directory restores the original project when it remains available.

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

Mount alongside `fs` and `sessionProjections`. `defaultDirectory` selects an absolute fallback for Sessions without an original directory; omission uses the launch directory. See the [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-working-directory). Mount [`dsh-working-directory-context`](../../context/working-directory-context/README.md) beside it to validate the directory and include it in model requests by default.

```yaml
- name: '@deepseek-ai/dsh-working-directory'
```

-----

Client programs that read the `workingDirectory` and `workingDirectoryHost` projections import their type declarations from `@deepseek-ai/dsh-working-directory/types`, which loads no runtime code. `workingDirectoryHost` is the execution host the last `workspace-root/change` selected, as `{ id, cwd }`, or null while tool calls run on the local host; an open Session's client view carries it, and a Session list summary does not.

`get(session)` reads the recorded directory; `host(session)` reads the execution host that the last `workspace-root/change` selected, or undefined while calls run on the local host. Consumers that must read the same files as the Agent's tool calls, such as project instruction and skill discovery, resolve their checkout from `host`.

Directory validation and publication delegate through `working-directory/access`, so the owner of a directory being removed can hold `ensure` and `set` into that directory until its operation settles. The request carries the execution host the access would select: `set` passes its `host`, `null` for the local machine, and an access that names none carries no host. A listener waits only for an operation on the requested or current path, honours the request's `signal` while waiting, and otherwise calls `next()` at once; a rejection fails that access and leaves the recorded directory and the selection unchanged, with no fallback. Existing subprocesses keep their own directories.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Session projection owns the effective directory and exposes it in Session observations, so cold readers can use it without activating an Agent; the header continues to identify the original project. Every change the service records is a `workspace-root/change`: `set` records `cwd` alone when the Host operation chose only the directory, and records `host` with it when that operation also chose the execution host the Session's following tool calls target. The service records that `host` as given: it checks neither that the host is registered nor that the Session may use it, so the caller decides both, and the value replaces a selection that another writer recorded while the `set` was pending. Another plugin may record a change that keeps `cwd` and names only `host`. The directory fold reads only `cwd`; a separate `workingDirectoryHost` projection folds `host`, the execution host and directory that later tool calls target, for `host(session)` and gives an open Session's client view the same value; a change without `host` selects the local host. The fold ignores the `working-directory/change` events earlier releases stored, which no writer records now, so a directory the model once chose never becomes the workspace. Changes serialize per Session, validate through the filesystem provider, check cancellation and Agent lifetime, commit an event, and queue a user-context notice; a change that records only `host`, and one whose commit leaves the Session's tool calls on an execution host, queues none, because the notice would report local directories those calls do not use. The recovery that `ensure` commits when the directory disappeared records the directory it restores in one event with the execution host the Session selected, so a Session that may not use the local machine is not returned to it and no second event follows. A request that names the directory the Session is in is no move, also when the recorded directory is spelled differently: both sides are resolved through the filesystem provider, so a symbolic link, a trailing separator, or a `..` segment that names the current directory records nothing. A recorded directory that cannot be resolved counts as another directory, so such a request moves the Session. If notice queuing fails after commit, the operation returns the committed directory and logs a warning; when directory context is visible, `dsh-working-directory-context` still reports it on the next request or resume. Existing processes and sandbox grants keep their independent ownership. The [service implementation](src/index.ts) defines the API. Failures are `WorkingDirectoryError` instances: `WORKING_DIRECTORY_INVALID` for an empty or malformed path, `WORKING_DIRECTORY_NOT_FOUND` when a requested change names no existing directory, and `WORKING_DIRECTORY_UNAVAILABLE` when neither the current directory nor the original project exists or the service has been disposed.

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

### Directory change notices

#### What the model sees

Each committed directory change, including automatic recovery, attempts to queue one user-context notice through the ordinary Agent inbox, unless the commit leaves the Session's tool calls on an execution host, whose directory they use: `The working directory changed from <previous> to <directory>.` for a Host move and `The working directory <previous> is unavailable. The working directory is now <directory>.` for a recovery, each directory JSON-quoted. Cancellation or disposal may discard unadmitted notices; the durable directory remains available to the next request. The `Current working directory` runtime-context line belongs to [`dsh-working-directory-context`](../../context/working-directory-context/README.md#model-experience).

#### Token effect

Each committed directory change adds one short notice to the conversation history; an unchanged directory, a change that records only `host`, and a change whose commit leaves the Session's tool calls on an execution host add nothing.

#### KV Cache effect

Append-only: a notice follows retained history and leaves the stable system-prompt prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Stored directory changes** — a Session stored by an earlier release resumes in its original project, even when it had entered a worktree or its model had changed directory. `enter_worktree` or another Host move returns it to the worktree.
- **Missing original project** — when the current directory and the original project are both unavailable, `ensure` rejects; `dsh-working-directory-context` calls it before every prompt assembly, so every model turn fails, including chat-only turns. The service does not choose or recreate a repository. Restore the original directory, or use SDK `setWorkingDirectory` (`set_working_directory` in Python) or `ctx.workingDirectory.set` to select an existing absolute directory before retrying. Existing shells retain their process-local directories.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
