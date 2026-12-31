---
description: "Browser-safe Workspace path helpers for joining relative paths, abbreviating POSIX homes, and deriving display titles."
kind: "package-library"
---

# dsh-util-workspace-path

English | [中文](README.zh.md)

## Summary

Browser-safe path helpers shared by Workspace-facing client and controller packages. The package joins Workspace-relative paths, abbreviates POSIX home directories, derives Workspace titles, splits a path into its directories and final segment for display, and owns the `dsh-resource://file/…` address grammar that names a workspace file across the Sidebar and the resource model. It also reads paths against a root: `relativizeToCwd` removes the prefix for display, `relativePathUnder` returns what an absolute path spells below a root, and `relativeDirectoryUnder` names an absolute directory as a tree keys one, normalizing separators and `.` segments. It has no Cordis service or runtime state.

## Table of Contents

- [File addresses](#file-addresses)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="file-addresses"></a>
## File addresses

`resolveWorkingDirectory(projected, fallback)` returns a projected string or the fallback directory. `listedWorkingDirectory(list, id)` reads the local directory from a Session’s list row by ID: the row’s projected `workingDirectory`, otherwise its original `cwd`. An ID without a row or an unknown directory yields `undefined`.

A resource address is `dsh-resource://<type>/…`, and the type — the URI host — is the resource protocol key (`file`, or one a plugin declares in `ResourceProtocolMap`); any other scheme is a navigation protocol, defined elsewhere. `dsh-resource://file/session/<sessionId>/<path>` (with optional `?host=<hostId>` for non-local execution hosts) names the Session that authorizes the Host read, the optional execution host, and a workspace-relative or absolute path. Leading slashes remain part of the path: `/etc/hosts` is `dsh-resource://file/session/s//etc/hosts`, a remote file is `dsh-resource://file/session/s//srv/app.ts?host=dev-01`, a Windows drive is `dsh-resource://file/session/s/C:/x/y.txt`, and UNC is `dsh-resource://file/session/s///server/share/y.txt`. The Host resolves paths and enforces access. The `absolute/<path>` form remains parseable but carries no authorizing Session, so the file provider cannot read it and Preview does not claim it; neither current nor Tab Session is borrowed. The grammar lives in [`src/file-address.ts`](src/file-address.ts); the path helpers stay in [`src/index.ts`](src/index.ts), which re-exports it.

`sessionFileAddress(sessionId, path, hostId?)` normalizes `\` to `/` and drops leading `./`, but preserves leading `/` characters; when `hostId` is given, it appends `?host=<encodedHostId>`. Every id and path segment is component-encoded with `:` kept literal. `fileAddressFor(sessionId, cwd, path, hostId?)` always builds a Session address and puts the absolute path in it whenever one is known, so the address names the same file after the Session's directory moves: an absolute path is kept, and a relative path is joined to `cwd`. A relative path stays relative only while `cwd` is unknown. `absoluteFileAddress(absolutePath)` builds only the Session-less form. `parseFileAddress(address)` checks the exact file-address prefix, decodes the `host` query parameter when present (ignoring other query parameters and fragments), decodes each segment, and returns `{ scope, sessionId, path, hostId? }` for a Session address or `{ scope, path }` for the Session-less form. Another type or scheme, an unknown scope, a missing id or path, or a malformed escape returns `undefined`.

`fileMediaUrl(base, path, target?)` builds an authenticated file-route URL from an already-decoded absolute path and an optional `{ sessionId, hostId? }` target; a target with `hostId` adds `sessionId=...&host=...`. It accepts HTTP(S) application bases and the Desktop `dsh-app://app/` origin, preserves literal percent signs and deployment prefixes, and rejects other application bases, relative paths, network-path prefixes, and control characters. Markdown owners decode authored URLs before calling it; native file-card paths are passed unchanged.

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Resolution is lexical** — it recognizes POSIX absolute paths, Windows drive paths, and UNC paths, preserves the Workspace path's separator when joining a relative path, and does not access a filesystem or canonicalize `.` and `..` segments.
- **Home abbreviation is POSIX-only** — Windows paths remain unchanged because a portable browser cannot infer Windows home-path equivalence safely.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
