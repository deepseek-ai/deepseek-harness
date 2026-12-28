# Agent Note: Workspace file permissions follow the writing host's umask

Status: implemented

English | [中文](2026-12-27-workspace-file-permissions.zh.md)

## Problem

A build or service account with access to a project directory cannot read source files that only their creator can open. Applying one shared default to all output would also expose downloaded attachments to other accounts.

## Decision

On POSIX, `write` and `apply_patch` request `0644` for new files. The machine that creates the file applies its own umask. Incoming IM attachments request `0600`. Replacements retain the target's read, write, and execute bits. Moves retain the source's bits.

The [shared writer](../../../../packages/util/file-operations/README.md) opens an empty file exclusively in a private `0700` directory. It records the resulting mode before setting `0600` for the content write. It restores the final permissions before linking or renaming the file. This keeps incomplete content private and avoids changing a process-wide umask to inspect it.

## Alternatives considered

**Keep every new file at `0600`.** Sharing a project would require a separate permission change for each new file.

**Set `0644` unconditionally after writing.** This would override a restrictive umask on the machine that holds the file.

## Consequences

A user who can traverse the directory can read new workspace files under `umask 022`. A private directory protects the files even when the user cannot change the writing process's mask. Windows keeps directory inheritance and replacement security descriptors.

The archived [filesystem decision](../../archived/architecture/2026-06-17-filesystem-capability-seam.md) and [Windows decision](../../archived/architecture/2026-07-05-windows-fs-permissions.md) record the earlier permission choices.
