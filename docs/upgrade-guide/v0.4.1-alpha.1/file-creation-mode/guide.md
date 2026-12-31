---
kind: upgrade-guide
description: "Plugins must supply a creation mode for full-file writes, and remote writes require compatible SSH helpers and execution host daemons."
---

# `writeText` and `writeBytes` require a creation mode

English | [中文](guide.zh.md)

## Change

The third argument to `writeText` and `writeBytes` changed from an optional guard to a required `FsWriteOptions` object. Plugins choose the permissions for a new file independently of its content. Omitting the object or passing a bare guard fails with `FS_INVALID_ARGUMENT`. The SSH helper and execution host daemon reject incompatible peers before a write can lose its guard.

## Migration

1. In plugins and filesystem providers, replace the third argument `expected` with `{ createMode: 0o644, expected }` for shared workspace files. For private files, use `0o600`. For unconditional writes, omit `expected` and keep `createMode`. Direct `FileOperationRequest` callers pass the same object in `options` for the `write` operation.
2. Choose an integer from `0o000` through `0o777` ([`FsCreateMode`](../../../../packages/fs/fs/README.md#use-this-package)). The previous requests were `0o644` for text and `0o600` for bytes. On POSIX, `writeBytes` now also respects the writing host's umask for owner permissions. For example, with `umask 0200`, requesting `0o600` creates a file with mode `0400` instead of `0600`. Replacing a file preserves its existing read, write, and execute bits. Recompile and verify that a stale replacement fails with `FS_STALE_VERSION`.
3. For SSH, upgrade the client and [helper](../../../../packages/ssh/ssh/README.md) together to protocol 4 and update `helperHash`. Reconnect and create a remote file with `write`.
4. For [execution hosts](../../../../packages/experimental/exec-host-ssh/README.md), protocol 2.0 uses `daemon-2.js` by default. If you override `daemonPath`, use a separate path for each major version. Reconnect and verify a write on the execution host.
