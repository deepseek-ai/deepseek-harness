---
kind: upgrade-guide
description: "On POSIX, write and apply_patch now request mode 0644 for new text files, subject to the host's umask."
---

# New text files default to `0644`

English | [中文](guide.zh.md)

## Change

On POSIX, `write` and `apply_patch` (`Add File`) now request mode `0644` instead of `0600` for new files. This also affects plugins that create files through `ctx.fs.writeText`. With `umask 022`, other users can read these files if they can access the directory. A stricter mask can restrict access. Replacing an existing file preserves its read, write, and execute bits.

## Migration

1. For owner-only files, set `umask 077` before starting DSH in a shell. Desktop launched from a graphical session inherits that session's mask. SSH uses the remote helper's mask. If you cannot control the writer's mask, create a private directory with `mkdir -m 700 private` on that host and keep sensitive files inside it.
2. Use `write` to create a new `notes.txt` and run `ls -l notes.txt` on the writing host. With `umask 077`, expect `-rw-------`. With `umask 022`, expect `-rw-r--r--`. If you rely on the directory for privacy, verify that `ls -ld private` shows `drwx------`.
