---
description: "Package map for shared utilities: atomic file writes, file locks, branded ids, deques, JSON values, harness home paths, launch environment, native commands, Bubblewrap sandbox arguments, shared file-operation rules, packaged ripgrep, output retention, in-memory search filtering, time and zone vocabulary, timeouts, and official package lists."
kind: "package-group"
---

# util/ — shared utilities

English | [中文](README.zh.md)

## Summary

The `util/` group gives capability packages shared mechanical primitives instead of duplicate implementations. It covers atomic writes, branded ids, deques, lossless JSON values, UUIDs, Harness-home paths, launch environments, outbound proxy policy, native commands, Bubblewrap arguments, file-operation rules, packaged ripgrep execution, output retention, in-memory search filtering, time-zone, instant, and span vocabulary, and timeout handling. Every root entry here is a library: it registers no product service or event, and the consuming capability keeps the business semantics. The exception is `official-bundles`: instead of a mechanical primitive, it holds the installation's and the plugin manager's official package lists as data their consumers apply.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Each package provides one primitive or one data set; open a package page for how to use it.

| Package | Role |
|---|---|
| [`brand/`](brand/README.md) | Nominal string types and their stateless constructor |
| [`error/`](error/README.md) | The dependency-free `HarnessError` base class with a stable machine-routable code |
| [`package-manifest/`](package-manifest/README.md) | Shared TypeScript declarations for package manifests |
| [`plugin-detail/`](plugin-detail/README.md) | Selects plugin detail documents and reads them from local packages and npm file CDNs |
| [`plugin-market-index/`](plugin-market-index/README.md) | Validates plugin market index format 1 and builds pinned install arguments |
| [`official-bundles/`](official-bundles/README.md) | Lists the official bundle and plugin packages the installation ships, offers, installs on demand, retires, and the plugin manager protects or presents |
| [`crypto/`](crypto/README.md) | Mints RFC 9562 v4 UUIDs from the cross-runtime `crypto.getRandomValues` primitive |
| [`deque/`](deque/README.md) | Provides amortized constant-time queue operations with bounded vacant storage |
| [`chunked-list/`](chunked-list/README.md) | Retains immutable list versions with bounded append copying and checkpoint validation |
| [`values/`](values/README.md) | Validates, snapshots, compares, and freezes lossless JSON-compatible values |
| [`home-paths/`](home-paths/README.md) | Resolves the single Harness home and joins shared user-data paths |
| [`http-proxy/`](http-proxy/README.md) | Resolves one outbound proxy policy and installs it for `fetch`, SDK agents, and spawned children |
| [`launch-environment/`](launch-environment/README.md) | Frozen launch environment that remembers which layer supplied each value |
| [`atomic-write/`](atomic-write/README.md) | Atomic file replacement and cross-process writer locking |
| [`file-lock/`](file-lock/README.md) | Cross-process lock by path that the kernel releases when its holder exits |
| [`lazy-require/`](lazy-require/README.md) | Loads CommonJS-compatible Host dependencies on first use with caller-relative resolution |
| [`native-command/`](native-command/README.md) | Runs host-native commands directly, never through a shell string |
| [`bwrap/`](bwrap/README.md) | Builds the Bubblewrap arguments and diagnostics that confine a Linux command's file writes to a sandbox policy |
| [`file-operations/`](file-operations/README.md) | Applies the `FileSystem` file rules — version guards, staged publication, line endings and text checks — through one self-contained function over a machine's `node:fs` |
| [`file-drag/`](file-drag/README.md) | Shared export filename helpers and native file drag transfer requests for Web and Desktop |
| [`ripgrep/`](ripgrep/README.md) | Resolves the packaged ripgrep binary, spawns it through the caller's subprocess service, and streams its output records |
| [`workspace-path/`](workspace-path/README.md) | Provides browser-safe Workspace path and display helpers |
| [`text-search/`](text-search/README.md) | Filters and ranks in-memory search lists: names fuzzily, longer text as substrings, in every language a value carries |
| [`code-language/`](code-language/README.md) | Maps a filename suffix to the syntax-highlighting language that the Code preview, diff review, and the read card render |
| [`text-detection/`](text-detection/README.md) | Decides whether file content is text or binary by Git's rule and decodes text as strict UTF-8 |
| [`text-secrets/`](text-secrets/README.md) | Recognizes credentials in text by their published formats |
| [`output-retention/`](output-retention/README.md) | Bounds model-facing output and reports exact omission metadata |
| [`time/`](time/README.md) | Parses strict instants, local calendars, and caller-reported IANA zones, and holds a millisecond span |
| [`timeout/`](timeout/README.md) | Deadline arithmetic, signal fusion, and timeout-versus-cancel classification |

-----

<a id="related-documentation"></a>
## Related documentation

- [Root package map](../README.md) — where `util/` sits among all package groups.
- [Generated configuration catalog](../../docs/config-catalog.md) — the library-package index this group forms part of.
- [Adding a package cookbook](../../docs/cookbook/adding-a-package.md) — how a new shared primitive lands in this group.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
