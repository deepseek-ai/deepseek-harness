---
description: "The execution-environment filesystem for ctx.fs, for deployments and maintainers running file tools where a session's files live rather than on the host."
kind: "package-reference"
---

# @deepseek-ai/dsh-fs-env

English | [中文](README.zh.md)

## Summary

Use `dsh-fs-env` to read, list, write, edit, patch, delete, and move files in a registered execution environment. An environment may be the host itself or another machine, so callers name a handle rather than a local path. The operations apply the file rules of `dsh-util-file-operations`, which `dsh-fs-local` also runs, on the machine where the files are; this keeps the two providers from diverging.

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

Construct `EnvironmentFiles` over the environment registry, then ask it for the operations of one environment. The constructor defines each environment function once; it contacts no environment.

```ts ignore-check
import { EnvironmentFiles } from '@deepseek-ai/dsh-fs-env'

const files = new EnvironmentFiles(ctx.environments).files(handle)
const target = await files.resolve('src/index.ts', { cwd: '/srv/app' })
const text = await files.readText(target)
// The policy names paths on the environment's machine.
await files.writeText(target, `${text}\n`, undefined, signal, { mode: 'workspace-write', workspaceRoot: '/srv/app' })
```

`files(handle)` returns operations whose targets belong to that environment. A target's `targetKey` is the handle and the environment's realpath separated by NUL, so targets of different environments, and of the local filesystem, never share a key; `processPath` is that realpath. Relative paths resolve against `cwd`, then against the daemon's working directory; `~` is not expanded.

### When to choose it

Choose this package when a tool call names an execution environment that is not the process serving it, which is what `dsh-tool-fs`, `dsh-tool-fs-search`, `dsh-tool-bash`, and `dsh-skill-filesystem` do for a session that selected one. Choose [`fs-local`](../fs-local/README.md) for the host filesystem in the serving process, and [`fs-sandbox`](../fs-sandbox/README.md) when the session's writes must be confined.

### Sandbox policy

A mutation takes its sandbox policy per call, through the same `sandboxPolicy` argument every `FileSystem` mutation has, and each of its runs carries it to the environment, which enforces it against its own paths: the daemon's file guard refuses a denied write before it touches the file, and the denial arrives here as `FS_SANDBOX_DENIED`. The policy's paths are that machine's, so a caller maps its workspace root onto the environment first, as `remoteSandboxPolicy` from `@deepseek-ai/dsh-sandbox` does; an omitted policy runs the mutation unconfined. Reads carry no policy, because no mode restricts reading.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The operations are the same function the local provider runs. This package hands `fileOperation` from `@deepseek-ai/dsh-util-file-operations` to `ctx.environments.define()`, so an environment's files and the local provider's cannot diverge: a rule fixed for one is fixed for both. What this package owns is the environment half — one runner per operation, the sandbox policy each mutation's runs carry, the result-size bound it passes as `maxTextUnits`, and turning a run's failure into an `FsError`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `EnvironmentFiles`: one runner per operation, `files(handle)`, the per-mutation sandbox policy, target keys and `processPath`, result-size bound |
| [`../../util/file-operations/src/index.ts`](../../util/file-operations/src/index.ts) | The portable rules this package runs: `fileOperation`, its request and result types |

### How one operation runs

Each operation is one run against the environment, except that a patch or move loads its source, applies the hunks in the caller's process, and stores under the loaded version. No lock spans two runs, so another writer in the environment between a version check and publication is not detected. A result larger than half the connection's message limit fails `FS_TOO_LARGE`, because a string costs at most two bytes per UTF-16 code unit; `streamText` yields the whole text as one chunk.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Filesystem subsystem](../../../docs/subsystems/filesystem.md) — the `ctx.fs` contract, provider rules, and error taxonomy.
- [util-file-operations](../../util/file-operations/README.md) — the `fileOperation` this package runs, which the local provider [fs-local](../fs-local/README.md) also runs.
- [environment](../../experimental/environment/README.md) — the registry, its runners, and the daemon that serves them.
- [tool-environment](../../experimental/tool-environment/README.md) — how a session selects an environment.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-fs`, which renders this provider's line-windowed UTF-8 content, mutation acknowledgements, and exact provider messages in capped retained results while versions, atomic-write attempts, and environment handles remain internal.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this provider is a poor fit or needs special operational care. They are current package constraints, not a general filesystem comparison or a task backlog.

- **No lock spans two runs** — a patch or move loads, applies, and stores across separate runs, so a concurrent writer in the environment between the version check and publication is not detected. Version tokens still catch a change that happened before the load.
- **Large results fail instead of streaming** — a single result above half the connection's message limit fails `FS_TOO_LARGE`, and `streamText` yields the whole text as one chunk; a caller reading a very large file must window its own reads.
- **Both providers change together** — the rules live in `dsh-util-file-operations`, so a change made for the local filesystem changes what runs in every environment, including the daemon shipped to another machine.
- **`~` is not expanded** — relative paths resolve against `cwd` and then the daemon's working directory; the local provider's home-directory handling does not apply here.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
