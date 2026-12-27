---
kind: upgrade-guide
description: "On POSIX, write and apply_patch now request mode 0644 for new text files, subject to the host's umask."
---

# New text files default to `0644`

English | [中文](guide.zh.md)

## Change

On POSIX, `write` and `apply_patch` (`Add File`) now request mode `0644` instead of `0600` for new files. This also affects plugins that create files through `ctx.fs.writeText`. With `umask 022`, other users can read these files if they can access the directory. A stricter mask can restrict access. Replacing an existing file preserves its read, write, and execute bits.

## Migration

1. If you need to keep new files private, set `umask 077` in the shell that starts DSH or the execution host that writes the files.
2. Use `write` to create a new file named `notes.txt`. Run `ls -l notes.txt` on that host and check that the permissions start with `-rw-------`.
