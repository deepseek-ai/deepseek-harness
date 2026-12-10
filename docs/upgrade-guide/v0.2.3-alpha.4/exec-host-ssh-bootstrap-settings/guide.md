---
kind: upgrade-guide
description: "The SSH execution host's top-level ripgrep download settings move under `bootstrap`."
---

# SSH ripgrep download settings move under `bootstrap`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-exec-host-ssh` read the ripgrep download settings from top-level fields. It now reads them only from the `bootstrap` object, which also holds the managed Node settings, and rejects the old fields at load:

| Old field | New field |
|---|---|
| `npmRegistry` | `bootstrap.ripgrep.sources`, a list of plain registry base URLs |
| `downloadTimeoutMs` | `bootstrap.ripgrep.downloadTimeoutMs` |
| `ripgrepInstallTimeoutMs` | `bootstrap.ripgrep.setupTimeoutMs`, which bounds every download attempt, verification, upload and installation |
| `downloadStallTimeoutMs` | `bootstrap.downloadStallTimeoutMs`, which also bounds Node source and checksum probes |

Defaults are unchanged. Affected: provider rows that set any old field, including the `ssh` settings of `@deepseek-ai/dsh-exec-host-ssh-config`.

## Migration

1. In each `@deepseek-ai/dsh-exec-host-ssh` row and each `@deepseek-ai/dsh-exec-host-ssh-config` `ssh` object, move every old field to its new field. Write `npmRegistry: <url>` as `bootstrap.ripgrep.sources: [<url>]`. A source cannot contain credentials, a query, or a fragment; replace an authenticated registry URL with a mirror that serves the pinned tarballs without them, or set `bootstrap.ripgrep.file` to a local ripgrep executable.
2. Start dsh and run `grep` on that SSH execution host. The configuration loads without an unrecognized-key error, and the search runs on the destination. See the [binary bootstrap reference](../../../../packages/experimental/exec-host-ssh/README.md#binary-bootstrap).
