---
description: "Workspace file and native desktop opener service for the web GUI: bounded reads, conditional file writes, target-scoped filesystem watches, directory listing rooted at the Session workspace root, name or path search inside it, and verified desktop opening of Host paths."
kind: "package-reference"
---

# @deepseek-ai/dsh-api-workspace-files

English | [中文](README.zh.md)

## Summary

Use this package to preview and save files through a Session's filesystem from the web client. `workspaceFiles` reads UTF-8 text by page, bounded byte windows, or complete files, replaces files that still have the caller's version, resolves related files from a base file's directory, reports metadata, follows file and directory changes, and searches by name or relative path. Reads, writes, and file watches may target paths outside the workspace; listings and directory watches start at its root, and search stays inside it. `desktopFiles` opens or reveals a verified Host path in a native desktop application and lists its registered applications.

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

Mount the package beside `dsh-fs`, `dsh-sandbox-policy`, the Session store, and the Typert Gateway; the bundle does so right after the Session Controller. All seven RPC methods (`read`, `stat`, `readBytes`, `writeBytes`, `changes`, `list`, `search`) take a `SessionId` resolved through `workspaceFileScope` plus a `WorkspaceLocation` (`{ path, hostId? }`). Lookup and location authorization live in [`src/scope-auth.ts`](src/scope-auth.ts), which verifies live or cold Sessions and resolves their authorized `(host, rootDir)` bindings without activating an Agent or borrowing a parent Session's root. `workspaceFiles.scopeOf(sessionId, signal)` resolves the same authorized scope for other Host services; it does not consult `typert.lookups.configure` overrides, which apply to Remote calls only. Scope verification also requires `workingDirectory` for live Sessions with `seq > 0`, and `sessionQuery` or a verified `sessionProjections` cache for cold Sessions with stored events (or omitted `eventCount`); unverifiable Sessions fail closed with `workspace-file/host-unavailable`. Session persistence is optional for live reads, but without it a cold Session cannot resolve and the Gateway returns `gateway/lookup-not-found`.

| Method | Returns | Purpose |
|---|---|---|
| `stat(sessionId, location)` | `WorkspaceFileStat { absolutePath, version, bytes? }` | Identity, version, and size of one regular file at an absolute path on the authorized host, without content |
| `read(sessionId, location, { offset?, limit? })` | `WorkspaceFileText` = stat + `{ offset, text, lines, eof }` | One window of lines from a UTF-8 text file at an absolute path; `lines` counts them, so one empty line and a page past the end read differently |
| `readBytes(sessionId, location, { range?, baseFile? })` | `WorkspaceFileBytes` = stat + `{ offset, data, eof }` | Complete file or byte range as `Uint8Array` on the Host and `Blob` in the browser; relative `location.path` requires an absolute `baseFile` |
| `writeBytes(sessionId, location, data, options)` | `WorkspaceFileStat` of the written file | Create (`{ kind: 'create' }`) or replace (`{ kind: 'replace', baseVersion }`) one regular file at an absolute path with base64-encoded bytes |
| `list(sessionId, location)` | `WorkspaceDirectoryListing { path, entries, truncated }` | Direct children of one directory confined to the Session's authorized roots on `location.hostId` |
| `search(sessionId, location, { query, excludedPaths, includeHidden, respectGitignore })` | `WorkspaceFileSearchResult { matches, truncated, incomplete }` | Entries inside `location.path` (confined to an authorized root on `location.hostId`) whose name or relative path contains the query |
| `changes(sessionId, location)` | stream of `WorkspaceFileWatchFrame` | Subscription readiness, then invalidations of one file or one workspace-confined directory's direct entries |

The Host’s `ctx.desktopFiles.hostDesktop()` reports desktop availability, name, and file-manager behavior. Clients check availability with `desktopFiles.canOpen()` and query registered handlers through `desktopFiles.applications({ path })`. `desktopFiles.open({ path, action: "reveal" })` delegates file-manager navigation to the native adapter; omitting `action` opens the file-type association, including HTML and SVG. Both operations require the composed filesystem to map the requested Host path to the same canonical process path; unmapped remote paths are refused before a native command runs.

### Addressing and paths

All seven RPCs take a `WorkspaceLocation` (`{ path, hostId? }`) and authorize `location.hostId` against `scope.roots` (omitted `hostId` selects `{ kind: 'local' }`, a string selects `{ kind: 'exec-host', id }`). `read`, `readBytes` (without `options.baseFile`), `writeBytes`, `stat`, `changes`, `list`, and `search` require an absolute `location.path` and reject relative paths with `gateway/bad-request`. For single-file operations, the authorized host filesystem (`ctx.fs` for local, `ctx.execHosts` for remote execution hosts) decides whether the path is readable or writable without imposing workspace containment. `readBytes` with an absolute `options.baseFile` resolves the relative `location.path` from that file's directory; both files receive regular-file checks, and an empty, relative `baseFile`, absolute target, URL, or NUL-containing target is rejected. File results report the absolute path in the host filesystem's execution world. `list`, `search`, and directory `changes` enforce confinement of `location.path` under the Session's authorized `rootDir` bindings on `location.hostId`.

### Pages

`read` returns one line window, never the whole file. `range.offset` is the 1-based first line and defaults to 1; `range.limit` is the largest number of lines on the page and defaults to `maxLines`, which it may not exceed — a larger limit, or an offset or limit that is not a positive integer, is a `gateway/bad-request`. Lines end at `\n`, and a final `\n` terminates the last line rather than starting an empty one, so a two-line file has two lines. The page's `text` joins its lines with `\n` and carries no terminator after the last; `eof` is true when the page includes the file's last line, and an offset past the end returns an empty page with `eof` true. Every page also carries the file's `version` from the stat that preceded it, so a consumer can tell a fresh page from a stale one, and `bytes`, the complete file's size when the backend reports it. The service reads the file only up to the first character past the page, so a very large file costs one page of memory per request.

### Binary reads

`read` pages by lines and never by bytes; a byte window is `readBytes(sessionId, { path, hostId? }, { range: { offset?, length? } })`. `options.range.offset` is the 0-based first byte and defaults to 0; `options.range.length` is the largest number of bytes in the window and defaults to `maxBytes`, which it may not exceed — a longer window fails with `too-large` instead of arriving shortened, and an offset or length that is not an integer in range is a `gateway/bad-request`. The `data` field holds the window, shorter than `length` at the end of the file and empty at or past it; `eof` is true when the window includes the file's last byte. Nothing is decoded and nothing is refused as binary, so an image or a NUL-laden file reads where `read` fails with `not-text`. The same `version` and `bytes` ride along as on a page.

Pass the required options object as `{}` for a complete file under `maxFileBytes`, or `{ range: {} }` for the default byte window under `maxBytes`. Oversized complete files fail rather than arriving truncated. `baseFile` and `range` can be combined, and windows remain independent of the complete-file cap. Host services such as Office preview can call the in-process `readFileBytes(scope, location, maxBytes, signal)` method for an absolute `location.path` to read a complete file on the host authorized for `location.hostId` up to their own `maxBytes` cap, chunking remote `exec-host` transfers with `readByteRange`, re-verifying file identity, version, and size after the read (`workspace-file/changed` on mid-transfer change), and refusing oversized sources with `workspace-file/too-large` before unbounded buffering. The binary Remote uses Connection's multipart response with JSON metadata and raw bytes; the generated Client returns the attachment as a `Blob`. Caller cancellation reaches the filesystem. The endpoint returns data, not a navigable document.

### Writes

`writeBytes(sessionId, { path, hostId? }, data, options)` stores the bytes that `data` holds in canonical base64; the Client owns any text encoding. `{ kind: 'replace', baseVersion }` names the version the caller last read or wrote, and the write takes place only while the file still has it. `{ kind: 'create' }` creates the file and its missing directories, only while nothing exists at the path. Any other disk state fails with `workspace-file/conflict` and changes nothing, so a caller cannot overwrite a change it has not seen. The result carries the version for the next write. The file is replaced through a rename, so a reader never sees half of a write.

Content above `maxFileBytes`, or above an execution host's message limit, fails with `workspace-file/too-large`, and other base64 forms fail with `gateway/bad-request`. A write reaches every path the Session's authorized host can write, inside or outside the workspace, whatever the Session's sandbox mode: that mode confines the Agent, and this method serves the user at the web client. LiveShare offers it to no guest.

### File-read and directory checks

Every path-taking operation first uses `lstat` to reject the wrong file kind and, except for a write that creates the file, a missing path; the file-reading and file-writing operations also refuse a final symlink, even one pointing back inside the workspace. `list` instead follows a final link — a directory symlink on any platform, including a Windows junction — and requires it to resolve to a directory, so a linked directory lists like its target. The directory then passes the workspace check in either of two ways: it resolves inside the workspace root, or the path the filesystem backend resolved descends from the root by child names. The second way admits a link in the workspace that resolves outside it, and the directories below that link. It compares the backend's spelling of the root with its spelling of the directory, each absolute, with a home prefix expanded and no link followed, so the request string itself is never parsed. A spelling with a `..` segment does not qualify, because after a link that segment names the parent of the link's target. An absolute path outside the root and a `..` traversal that resolves outside the root are `workspace-file/outside-workspace`. A listing reports its path relative to the most specific matching authorized root. It names a directory inside the root by its resolved position and a directory outside it by its child names below the root. `changes` applies the same check when the watched target is a directory. File operations then resolve and read through the authorized host filesystem without an additional workspace-containment check. The configured page, window, complete-file, and listing caps still apply. Text pages additionally reject invalid UTF-8 and NUL bytes; byte reads do not decode content. An empty, relative, or `~`-prefixed path is a `gateway/bad-request`, except for a relative `readBytes` target with `baseFile`.

<a id="search"></a>
### Search

`search` trims `query` and refuses an empty result as `gateway/bad-request`. Queries without `/` match names. Queries with `/` match `/`-joined paths relative to the searched directory (`location.path`). Both use case-insensitive substring matching. Match paths are relative to that directory. Matches include files and deduplicated ancestor directories inferred from those files; empty directories are absent. An `excludedPaths` value without `/` excludes that name at every depth; a value with `/` excludes the exact path relative to `location.path`. Glob metacharacters are literal. With `includeHidden` false, hidden files and directories are skipped; VCS metadata is always excluded.

`respectGitignore` uses native ripgrep ignore rules, including its repository detection, nested and parent `.gitignore`, `.git/info/exclude`, global Git excludes and `.ignore`. Disabling it passes `--no-ignore`. The service does not parse Git configuration or apply `core.ignorecase` to ignore matching. `maxFileBytes` does not bound ignore files; read failures follow rg exit semantics.

Each call obtains `subprocess` on demand and runs packaged `rg --files` without sorting, so rg traverses directories in parallel. When that listing exceeds `search.maxEntries` files, the call discards it and lists again with `--sort=path`, so the bounded set is the first `search.maxEntries` paths in path order rather than an arbitrary traversal prefix. The call sorts matches from that bounded set by depth then path and keeps `search.maxResults`; extra matches set `truncated`. An additional file record detects overflow without contributing matches. Exceeding the file cap in the path-sorted listing terminates rg and sets `incomplete`; rg exit 2 also returns partial results, while exit 1 means no results. File and directory links are neither returned nor followed. Cancellation reaches the subprocess and rejects with the signal reason after cleanup. Missing subprocess, launch/execution failure and timeout all fail with `workspace-file/search-failed`, with the cause explained in the message; no JS traversal fallback exists, and other file operations remain available.

### The change feed

`changes` is a `stream` Remote for one file or one workspace-confined directory at an absolute `location.path`. A local generation registers its observation queue, resolves the authorized roots and target, checks directory confinement when `stat` finds a directory, and starts `fs.watch` before yielding `{ kind: 'ready' }`, then yields `{ kind: 'change', change }` with current stat metadata `{ absolutePath, version }` or `{ absolutePath, absent: true }`. Local providers use Chokidar; directories watch only direct entries, and matching `fs/observed` emissions also invalidate the target. Remote execution-host watches authorize the host and absolute path, then report `workspace-file/watch-unsupported`. Cancellation closes the watcher independently of consumer pulls, and generation or plugin teardown awaits closure. Missing files remain watchable for same-path recreation while their parent directory remains.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `nativeOpen` | platform-detected | Whether Session workspace paths can be handed to a native desktop opener |
| `maxBytes` | `2097152` (2 MiB) | Inclusive byte cap on one page's text and on one byte window; a larger page or window fails |
| `maxFileBytes` | `33554432` (32 MiB) | Inclusive complete-file cap for `writeBytes` and for `readBytes` without `range`; larger files fail with `too-large` |
| `maxLines` | `5000` | Default and largest page size in lines; a larger `limit` is refused |
| `maxEntries` | `2000` | Cap on returned directory entries; the rest is dropped and reported cut |
| `search.maxResults` | `512` | Returned match cap; additional matches set `truncated` |
| `search.maxEntries` | `100000` | Cap on files considered from rg output; an extra file starts a path-sorted listing, and an extra file there terminates the process and sets `incomplete` |
| `search.graceMs` | `3000` | Process termination grace in milliseconds |
| `search.timeoutMs` | `30000` | Search deadline in milliseconds; expiry rejects |
| `search.stderrMaxBytes` | `65536` | Retained process stderr diagnostic byte cap |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-api-workspace-files) is the exhaustive source for every accepted field and its JSDoc.

### Failures

Each failure is one `RemoteError` code with typed details, declared in [`src/types.ts`](src/types.ts): `workspace-file/not-found`, `workspace-file/outside-workspace` (directory listing, search, or watching), `workspace-file/watch-unsupported` (watch initialization failed or remote host watching unavailable), `workspace-file/host-not-authorized` (requested `hostId` is not authorized for the Session), `workspace-file/host-unavailable` (execution host is disconnected or cold-Session host could not be verified), `workspace-file/too-large` (with `limit`, the applicable page, window, or complete-file cap), `workspace-file/changed` (file changed, moved, or disappeared while reading), `workspace-file/conflict` (a `replace` write did not find `baseVersion`, or a `create` write found an entry), `workspace-file/not-text`, `workspace-file/not-regular-file` (`kind`: `directory`, `symlink`, or `other`), and `workspace-file/not-directory` (`kind`: `file`, `symlink`, or `other`). Callers branch on the code, never on message text.

### Client file resources

The browser export registers the `file` provider into `ctx.resources` and requires `resources`, `remote`, and `remote:workspaceFiles`. The bundle's single `workspace-files` row supplies both faces; the Client has no separate configuration. A component reads `WorkspaceFileStat { absolutePath, version, bytes? }` metadata through `useResource<'file'>(address)` and fetches content separately through the text or binary Remote. Any UI, including Global components, shares the observation for the same complete address.

A `session/<sessionId>/<path>[?host=<hostId>]` address carries the authorizing Session, an optional execution host id, and an absolute path; leading slashes are preserved, as in `dsh-resource://file/session/s//etc/hosts` or `dsh-resource://file/session/s//srv/app/README.md?host=dev-01`. Single-file RPCs require an absolute path and reject relative paths with `gateway/bad-request`, so clients resolve relative paths before addressing them. `absolute/<path>` remains parseable but has no authorizing Session and fails with `workspace-file/unknown-workspace`, without borrowing current or Tab Session. Unsupported addresses fail with `workspace-file/unsupported-address`. [Workspace-path](../../util/workspace-path/README.md) owns the grammar; the generic Resource layer knows only the address and `signal`.

The provider waits for the Host's `ready` frame before its first `stat`, queues changes during the read, then binds the follower to `stat.absolutePath`. Both queued and live changes match that Host-returned path. A new version or absence notice re-stats the file, refreshing its path, version, and byte size together; duplicate versions are ignored. A failed stat keeps the address followed so a later target change can recover it. If observation ends before ready, including `watch-unsupported`, an uncancelled provider still performs one stat and yields its result. Frames are `RemoteResult` values, and programming exceptions remain uncaught.

One supervised `changes` stream serves each `(sessionId, hostId, path)` target (keying an omitted local host distinctly from any execution host handle); consumers of that target share it. Followers match absolute paths with backslashes normalized to slashes. Carrier loss reconnects through the Gateway supervisor and a new ready frame triggers stat again; a Host-ended or terminally failed feed ends its followers and leaves their last metadata readable until reopened. The last follower leaving disposes the stream, a successor waits for that disposal, and plugin teardown awaits all pending closes. The provider declares `ResourceProtocolMap.file`; the text preview declares its Sidebar line-navigation parameters.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Reads and writes through `ctx.fs` (local) or `ctx.execHosts` (remote) use the authorized host's own file permissions; the sandboxing backend does not fence reads, and each write passes it the `danger-full-access` mode. The `workspaceFileScope` Typert lookup in `src/scope-auth.ts` derives `WorkspaceFileScope` (`{ sessionId, roots }`) from a live Session's sandbox workspace root and active execution host, or a stored Session's verified projection cache or a revision-checked `sessionQuery.observeSession()` lease. Unverified authority blocks access. The service adds regular-file checks and bounded transfer, while root confinement belongs only to directory listing, search, and directory watching. A page is cut from `streamText`, which decodes and rejects non-UTF-8 chunk by chunk: the cutter counts lines before the window without keeping them, admits each in-window segment against the byte cap before buffering it, and returns at the first character past the window. One `stat` before the stream names the version and size the page reports.

Complete-file reads delegate size enforcement to `fs.readBytes` and return raw bytes through the binary Remote. A write travels as base64 because Remote parameters are JSON, and leaves the version comparison to `fs.writeBytes`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `WorkspaceFiles`: the `workspaceFiles` service and Remote namespace, `Config`, local/remote routing, `read`, `readBytes`, `writeBytes`, `stat`, `list`, `search`, `changes` |
| [`src/scope-auth.ts`](src/scope-auth.ts) | `workspaceFileScope` lookup resolution and host/directory authorization |
| [`src/search.ts`](src/search.ts) | Local and execution-host rg search arguments, file-ancestor inference, sorting and bounded search |
| [`src/changes.ts`](src/changes.ts) | `WorkspaceChangeFeed`: file and directory watchers, matching `fs/observed` notifications, and one queue per generation |
| [`src/descent.ts`](src/descent.ts) | `workspaceDescent` containment helper |
| [`src/types.ts`](src/types.ts) | Wire types and the `RemoteErrorDetailsMap` codes, published as `./types` for Client packages |
| [`src/client/index.ts`](src/client/index.ts), [`provider.ts`](src/client/provider.ts), [`change-feed.ts`](src/client/change-feed.ts) | Browser plugin, file metadata, and per-target change feeds |
| [`src/client/types.ts`](src/client/types.ts), [`remote.ts`](src/client/remote.ts) | Resource values, parameters, Client error codes, and generated Remote types |

Typert generates the Host and Client Remote artifacts exposed by `./typert` and `./remote`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Filesystem capability](../../fs/fs/README.md) — the `ctx.fs` contract this service reads through, including `fs/observed` and `readByteRange`.
- [Sandbox policy](../../sandbox/sandbox-policy/README.md) — where the Session's workspace root comes from.
- [Remote assembly](../../api/remotes/README.md) — how Client packages reach the `workspaceFiles` namespace.
- [Client resources](../../client/resources/README.md) — the resource model, `useResource`, pins, and provider lifetime.
- [Workspace path helpers](../../util/workspace-path/README.md) — `fileAddressFor` and `parseFileAddress`, the `dsh-resource://file/…` address grammar both ends share.
- [Sidebar text preview](../../client/ui-sidebar-documentpreview/README.md) — the tab type that follows a file through the `file` provider and reads its pages.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package registers no tool, contributes no prompt section, and appends no session event.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Provider watch support** — unsupported backends, including SSH, report `watch-unsupported`; ordinary reads and manual refresh remain available, without polling for external changes.
- **Linux parent-directory recreation** — automatic watch recovery after a parent directory is deleted and recreated is deferred; see [fs-local](../../fs/fs-local/README.md).
- **Directories start at the workspace root** — directory listing and watches reach a directory outside the Session workspace only through a link below the root; file reads and watches use the filesystem backend's read authority.
- **Link cycles are not detected** — a directory link that leads back to one of its ancestors lists again at every level, inside the workspace or through a link that leaves it. Each `list` call returns one level and each directory watch covers one level, so no call recurses; a path with more links than the platform resolves in one path fails with the filesystem backend's error.
- **No total line count** — a page reports `eof`, not how many lines follow; a consumer that needs the total pages to the end or estimates from `bytes`.
- **One giant line has no page** — a single line above `maxBytes` fails `too-large` at every window that includes it, because pages are cut by lines, not bytes.
- **Reads are not transactional** — result metadata comes from stat before content is read; a concurrent write can make the reported version and returned contents differ.
- **A write can miss a change made while it runs** — the filesystem backend compares versions before it writes a temporary file and renames it over the target; a change that another program makes in those milliseconds is overwritten.
- **Created files are private** — `writeBytes` creates files with mode 0600 on POSIX hosts, and a replaced file keeps its mode. A caller cannot choose another mode yet.
- **Unbounded generation queue** — a `changes` generation buffers operation observations and target invalidations until its consumer pulls; a stalled consumer grows Host memory for the life of the stream.
- **`maxEntries` bounds the answer, not the listing** — `list` asks `ctx.fs.listDir` for every child and cuts the array afterwards, so a directory far above the cap still costs the Host the whole listing (on `fs-local`, one stat per child); bounding that work needs a limit on the filesystem seam's `listDir`.
- **Search execution world** — each search starts rg without an index. The subprocess provider must execute the Host-packaged binary and share the filesystem workspace; otherwise search fails, including SSH profiles missing that path. The path prefix read before the file cap can omit shallower matches; `incomplete` reports that limitation.
- **Dead feeds retain metadata** — after the Host ends `changes` or the stream fails terminally, open values retain their last state until reopened.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
