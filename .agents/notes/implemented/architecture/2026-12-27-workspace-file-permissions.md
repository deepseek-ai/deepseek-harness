# Agent Note: Workspace file permissions follow the writing host's umask

Status: implemented

English | [中文](2026-12-27-workspace-file-permissions.zh.md)

## Problem

A build or service account with access to a project directory cannot read source files that only their creator can open. Applying one shared default to all output would also expose downloaded attachments to other accounts.

## Decision

`writeText` and `writeBytes` require the caller to set [`options.createMode`](../../../../packages/fs/fs/README.md#use-this-package) even when it expects to replace a file. The target can disappear before an unguarded write reaches the host. The writer uses the nine permission bits (`0o000` through `0o777`) only on creation. The optional guard in `options.expected` determines whether the write may proceed.

On POSIX, `write` and `apply_patch` request `0644` for new files. The machine that creates the file applies its own umask. Incoming IM attachments request `0600`. Replacements retain the target's read, write, and execute bits. Moves retain the source's bits.

The [shared writer](../../../../packages/util/file-operations/README.md) opens an empty file exclusively in a private `0700` directory. It records the resulting mode before setting `0600` for the content write. It restores the final permissions before linking or renaming the file. This keeps incomplete content private and avoids changing a process-wide umask to inspect it.

The SSH helper and the shared writer validate the mode and guard at runtime because TypeScript cannot check incoming requests. The execution host runs the writer from source without module imports, so the writer checks the range locally.

SSH protocol 4 and execution host protocol 2.0 reject incompatible peers during the handshake. Older SSH helpers expect a top-level `expected` field and reject `options`. On an older execution host, `env.files` could treat the entire options object as a guard and miss the nested version check.

## Alternatives considered

**Default the mode when the caller omits it.** Both text and bytes can contain private or shared data. Choosing permissions by content type could expose private text or prevent other accounts from reading shared binary files.

**Keep every new file at `0600`.** Sharing a project would require a separate permission change for each new file.

**Set `0644` unconditionally after writing.** This would override a restrictive umask on the machine that holds the file.

## Consequences

`FsCreateMode` uses `IntClosedRange` from `type-fest` so TypeScript rejects invalid literals without a hand-maintained union of 512 values. Consumers need `type-fest` to resolve the published declarations, so `dsh-fs` lists it in `dependencies` even though the import is type-only.

A user who can traverse the directory can read new workspace files under `umask 022`. A private directory protects the files even when the user cannot change the writing process's mask. Windows keeps directory inheritance and replacement security descriptors.

The archived [filesystem decision](../../archived/architecture/2026-06-17-filesystem-capability-seam.md) and [Windows decision](../../archived/architecture/2026-07-05-windows-fs-permissions.md) record the earlier permission choices.
