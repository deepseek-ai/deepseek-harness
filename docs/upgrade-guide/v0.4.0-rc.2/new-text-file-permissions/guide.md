---
kind: upgrade-guide
description: "On POSIX, write and apply_patch now request mode 0644 for new text files, subject to the host's umask."
---

# New text files default to `0644`

English | [中文](guide.zh.md)

## Change

On POSIX, `write` and `apply_patch` (`Add File`) now request mode `0644` instead of `0600` for new files. With `umask 022`, other users can read these files if they can access the directory. A stricter mask can restrict access. Replacing an existing file preserves its read, write, and execute bits.

Plugins must specify a creation mode for `writeText` and `writeBytes`. The third argument changed from an optional guard to a required `FsWriteOptions` object. Its `createMode` field accepts any integer from `0o000` through `0o777` ([`FsCreateMode`](../../../../packages/fs/fs/README.md#use-this-package)). The optional guard goes in `options.expected`. The SSH client and helper use protocol 4.

## Migration

1. For owner-only files, set `umask 077` before starting DSH in a shell. Desktop launched from a graphical session inherits that session's mask. SSH uses the remote helper's mask. If you cannot control the writer's mask, create a private directory with `mkdir -m 700 private` on that host and keep sensitive files inside it.
2. Use `write` to create a new `notes.txt` and run `ls -l notes.txt` on the writing host. With `umask 077`, expect `-rw-------`. With `umask 022`, expect `-rw-r--r--`. If you rely on the directory for privacy, verify that `ls -ld private` shows `drwx------`.
3. Migrate plugins and filesystem providers. Use `{ createMode: 0o644, expected }` for shared text and `{ createMode: 0o600, expected }` to keep downloaded attachments private. Both methods previously created owner-only files in the released version. Request `0o644` for bytes only if other users may read them. Omit `expected` for unconditional writes. A missing options object or a bare guard now fails with `FS_INVALID_ARGUMENT`. Direct `FileOperationRequest` callers set `options.createMode` and move the guard to `options.expected`. Recompile and verify that a stale write still fails.
4. For SSH, upgrade the client and [helper](../../../../packages/ssh/ssh/README.md) together to protocol 4 and update `helperHash`. Reconnect and use `write` to create a remote file. A version mismatch fails the handshake.
5. For execution hosts, protocol 2.0 requires explicit write options in `env.files`. The default SSH installation uses `daemon-2.js` alongside `daemon-1.js`. If you override `daemonPath`, choose a separate path for each major. Reconnect and verify that a remote write succeeds. Mixed majors refuse the connection before a run starts.
