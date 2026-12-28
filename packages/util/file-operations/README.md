---
description: "The ctx.fs file rules shared by filesystem providers: realpath resolution, version guards, atomic publication, UTF-8 text checks, literal edits, patches, deletes, and moves over a machine's node:fs/promises."
kind: "package-library"
---

# @deepseek-ai/dsh-util-file-operations

English | [中文](README.zh.md)

## Summary

Use `dsh-util-file-operations` to give a `ctx.fs` provider the file rules of `dsh-fs-local`: realpath identity, version guards, atomic publication, UTF-8 text checks, literal edits, patches, deletes, and moves. `fileOperation` performs one request with a machine's `node:fs/promises` and `node:path`. It references only its parameters and JavaScript globals, so an execution host can also run it from its source text on the machine where the files are. `fileOperations` builds the `FileSystem` methods on any runner of that function. Locking, watching, home-directory expansion, and native publication steps stay with the provider.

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

Import this library when a `FileSystem` provider must follow the same resolution, version, publication, edit, and error rules as the host backend instead of reimplementing them. It registers nothing; a provider imports it directly.

### When to use it

[`dsh-fs-local`](../../fs/fs-local/README.md) and [`dsh-fs-exec-host`](../../fs/fs-exec-host/README.md) are the current consumers. `dsh-fs-local` runs `fileOperation` in its own process, passes Windows publication hooks and its staging names, and holds a per-target lock around each mutation. `dsh-fs-exec-host` hands `fileOperation` to `ctx.execHosts.define()`, so each request runs in a registered execution host, and passes `maxTextUnits` to `fileOperations`. The library supplies only the rules for one machine; the provider decides where the function runs and how concurrent mutations are ordered.

### Entry point

A runner calls `fileOperation` with the machine's modules and converts failures with `fileOperationError`; `fileOperations` turns the runner into `FileSystem` methods.

```ts
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import {
  fileOperation, fileOperationError, fileOperations,
  type FileOperationRequest, type FileOperationResults,
} from '@deepseek-ai/dsh-util-file-operations'

async function run<R extends FileOperationRequest>(request: R, signal?: AbortSignal): Promise<FileOperationResults[R['op']]> {
  try {
    const env = { fs, path, platform: process.platform, cwd: process.cwd(), ...signal === undefined ? {} : { signal } }
    return await fileOperation(request, env)
  } catch (error) {
    throw fileOperationError(error)
  }
}

const files = fileOperations(run, {
  keyOf: real => real, pathOf: target => target.targetKey, cwd: undefined, basisMaxBytes: 10 * 1024 * 1024,
})
const target = await files.resolve('notes.txt')
await files.writeText(target, 'hello\n', { createMode: 0o644, expected: { kind: 'createIfAbsent' } })
```

The `write` request carries the caller's [`FsWriteOptions`](../../fs/fs/README.md#use-this-package) in `options`. Put the guard in `options.expected`. A top-level guard causes `FS_INVALID_ARGUMENT` before publication even when `options.createMode` is valid. The same error covers missing options, invalid modes, malformed guards, and unknown option keys. On POSIX, the host's umask applies to `options.createMode` when writing text or bytes to a new file. Replacements preserve the target's read, write, and execute bits. Moves preserve the source's bits.

Each method returns the `FileSystem` outcome of [`dsh-fs`](../../fs/fs/README.md). Every filesystem failure rejects as an `FsError` with a stable `FS_*` code; a thrown value without such a code is a defect and propagates unchanged. `FileOperationHooks` in `env.hooks` add native publication steps, such as the Windows DACL copy and security-preserving replacement, override the staging names and the no-replace link, and expose checkpoints for tests; an omitted hook uses portable `node:fs/promises` behavior.

Two `env` fields serve a run in an execution host, and a provider in the serving process omits both. `env.limits.maxMessageBytes` bounds the text that a list, read, edit, or load returns, counted at two bytes per UTF-16 unit plus a 4096-byte margin; a larger result fails with `FS_TOO_LARGE`. `env.sandbox` carries the run's mode and `canWrite(path)`: before a move publishes its destination, it asks whether the source may be removed and fails with `FS_SANDBOX_DENIED` otherwise, so a denied source leaves no copy. A publication or removal that the execution host's file guard refuses with code `SANDBOX_DENIED` also fails with `FS_SANDBOX_DENIED` and keeps the guard's message. The `maxTextUnits` option of `fileOperations` bounds, in UTF-16 units, the loaded text plus the patched text of a patch or of a move with hunks; a larger pair fails with `FS_TOO_LARGE`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The rules live in one function so that every provider, wherever the function runs, applies the same checks in the same order.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `fileOperation`, its request, result, and hook types, `fileOperationError`, and `fileOperations` |

### One function per machine

`fileOperation` switches on `request.op`: resolution, metadata, listing, text and byte reads, one decoded step of a streamed read, writes, literal edits, the `load` and `store` pair of a patch, deletes, and moves. It reads its machine only through the `env` parameter and keeps no module state, so every call depends on its arguments alone. Failures leave the function as plain errors carrying an `FS_*` `code`; `fileOperationError` turns them into `FsError`s on the caller's side. An execution host evaluates the function's source text in another process, where the errors its `fs` throws come from another realm and fail `instanceof Error`, so the function reads an error's `code`, `message`, and `name` as fields.

### Methods on a runner

Most methods of `fileOperations` send one request. A patch and a move first `load` the source text; their hunks apply with `applyHunks` from [`dsh-fs-patch`](../../fs/fs-patch/README.md) in the calling process, and the following `store` or `move` request is guarded by the loaded version, so a file that changes in between fails with `FS_STALE_VERSION`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages for the contract the rules implement and the provider that runs them.

- [dsh-fs](../../fs/fs/README.md) — the `ctx.fs` contract, outcomes, and error codes.
- [dsh-fs-local](../../fs/fs-local/README.md) — the host backend that runs these rules under per-target locks.
- [dsh-fs-exec-host](../../fs/fs-exec-host/README.md) — the provider that runs these rules in a registered execution host.
- [Filesystem subsystem](../../../docs/subsystems/filesystem.md) — the provider contract, policy events, and error taxonomy.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-fs`, which renders the results and `FsError` messages of the providers that run these rules.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what a provider still owns. They are current package constraints, not a task backlog.

- **No locking** — the methods of `fileOperations` hold no locks; a provider that needs ordered concurrent mutations of one target serializes them itself.
- **Whole-file text** — `read`, `edit`, and `load` hold the whole file in memory; only the `text` step decodes a stream, and its caller owns reading the chunks.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
