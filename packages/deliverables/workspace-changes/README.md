---
description: "Summarize each top-level turn's changed files from git working-tree snapshots and whole-file captures around file-tool edits, announce them with a workspace/changes Session event, and serve the summary and per-file comparisons while the Session lives; configuration, repository requirement, and coverage rules."
kind: "package-reference"
---

# @deepseek-ai/dsh-workspace-changes

English | [中文](README.zh.md)

## Summary

This plugin summarizes which files each top-level turn changed, with per-file line counts, and serves each listed file's turn-start and turn-end comparison. Git snapshots of the working tree at turn start and turn end are diffed; every file a file tool edits is copied whole before its first edit and again at turn end, covering the files git does not. Without a repository or git, only file-tool edits are listed. The Session log receives one `workspace/changes` event naming the turn; summaries and comparisons stay on the Host until the Session is disposed. The Web changed-files card renders them.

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

The shipped Web bundle mounts this plugin. Mount it in any composition with the `subprocess` capability and a git executable on the Host:

```yaml
- name: '@deepseek-ai/dsh-workspace-changes'
  config:
    maxFiles: 500
```

| Field | Default | Meaning |
|---|---|---|
| `timeoutMs` | `3000` | Milliseconds each git command may run before it is terminated; a timed-out inspection rebuilds the private index or falls back to file-tool captures |
| `outputMaxBytes` | `8388608` | Bytes of git output retained per command; a larger diff listing abandons the record |
| `maxFiles` | `500` | Maximum files carried by one summary; `total` still reports the complete count |
| `maxFileBytes` | `2097152` | Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison; a larger file gets no comparison, and one captured around a file-tool edit is also listed without counts |
| `diffTimeoutMs` | `100` | Milliseconds a line comparison may run before it degrades to whole-file replacement |

This plugin requires the `subprocess` and `fs` services. Every Session with a working directory and no subagent origin is recorded; subagent Sessions are not. Snapshots are written through a private index into a temporary object directory owned by the Session, with the repository's own object store attached as a read-only alternate; the repository's index, objects, work tree, and refs stay untouched, and the user's earlier uncommitted changes never enter a summary. Session disposal removes the directory. Nested repositories and submodules inside the working directory are recorded as gitlinks, so their internal changes do not appear. A working directory outside any git repository takes no snapshots. Without git — or, on macOS, with only the developer-tools stub at `/usr/bin/git` — no repository is located either, and the plugin logs that once. Either way the summary lists the file-tool edits alone, as described next, with the working directory as the workspace; shell edits are absent.

After a `write`, `edit`, or mutating `str_replace_editor` call resolves its target and obtains its mutation guard, the recorder copies that exact file before the mutation into the Session's temporary directory, once per path per turn, and copies it again at turn end; the copies are named by the SHA-1 of their bytes, so identical content is stored once. This needs no git. Repository discovery and display paths follow the working directory the turn started in; file captures follow the operation's resolved target even after the Session changes directories. Paths the snapshots cover keep their git counts; the copies serve the other paths — files matching an ignore pattern, files outside the repository, and every file-tool edit when there is no snapshot — with counts from a line comparison of the two copies, so repeated edits to one file count once and a shell edit after a file-tool edit is included. A path whose content is unchanged at turn end is not listed. A copy larger than `maxFileBytes` is not stored: the file is listed with `oversized` and no counts, and a path whose both sides are that large is listed too, since unread content is never known to be unchanged. A path whose only difference is a missing final newline compares as unchanged, while git still counts that line. Files under `/tmp` or the platform temporary directory are excluded unless they lie inside the repository. Changes made only through shell commands outside the snapshot coverage are not recorded.

The recorder follows each Host move of the Session's directory: a turn that starts after a Session entered a worktree is snapshotted in that checkout and lists paths relative to it, and a turn already open keeps the directory it started in. Each file carries a durable `path` — relative to the working directory inside it, absolute elsewhere — and a `display` path used for ordering and labels: the relative path, a `../` path for repository files above the working directory, a `~` path under the home directory, otherwise the absolute path. Files sort by `display` in code-unit order, which lists parent and absolute paths before the working directory's own files. The `workspace/changes` event carries only the turn number; `ctx.workspaceChanges.summary(sessionId, seq)` returns the summary the event with that sequence announced, or undefined once the Session is disposed or when this Host process never recorded it. `ctx.workspaceChanges.diff(sessionId, seq, index, signal)` compares the listed file at that index: hunks with three context lines from the two snapshot trees or the two copies, `binary` for a side git reported as binary or that holds a NUL byte, `oversized` for a side larger than `maxFileBytes`. A line comparison that runs longer than `diffTimeoutMs` degrades to one hunk replacing every line, marked `coarse`. A conversation reopened after a Host restart therefore has no card, and no comparison, for its earlier turns.

The intent listeners capture every add, update, delete, and move target of `apply_patch` after policy admission and before provider mutation; a move captures both ends. Review compares each path against its first baseline and lists net changes, including the completed effects of a stopped patch. Calls bound to a non-local tool environment are not captured, because they change that environment's files rather than the Session directory.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each Session has one `TurnRecorder` that serializes Git operations. Each turn keeps its own state so an interrupted turn can finish recording its files after the next turn starts. At `turn/start`, the recorder queues a baseline for the current directory. It locates each directory's repository once, and directories of one Git worktree share one private index. Private indexes and new objects live in the Session's temporary directory, with the repository's object store attached as a read-only alternate.

The first snapshot copies the repository's index into a private index (or starts empty without one) and runs `git -c core.ignoreStat=false -c core.splitIndex=false add --all --ignore-errors` followed by `write-tree`. On a warm snapshot whose repository index, `info/exclude`, staging configuration, and private index file are unchanged, the recorder runs two read-only inspections in parallel against that private index through `GIT_INDEX_FILE`: `diff-files --name-only -z --ignore-submodules=dirty` and `ls-files -z --others --exclude-standard`. When both return empty, the snapshot returns the previous tree without writing. When paths changed or appeared without touching a `.gitignore` or `.gitattributes` file, it reuses the same private index, staging up to 500 changed paths with `git -c core.ignoreStat=false -c core.splitIndex=false --literal-pathspecs add --all --ignore-errors --pathspec-from-file=- --pathspec-file-nul` when no exclude pathspec is active and falling back to full `add --all --ignore-errors` otherwise or on a nonzero exit, followed by `write-tree`. An unreadable file is skipped and reported through exit code 1, which still yields a usable tree without retaining that private index.

The recorder discards and reseeds the private index from the repository's index when the repository index, `info/exclude`, or staging configuration (including `core.attributesfile` and `core.excludesfile`) changed, the private index file is missing or modified, any Git-visible `.gitignore` or `.gitattributes` file is added, modified, or deleted, or an inspection command fails, truncates, emits replacement characters, or writes to stderr. Only configuration keys that affect staging are read, and only their SHA-256 digest is kept. External cancellation propagates; failures during the configuration query leave a valid private index intact, while errors or cancellation once inspection or update starts remove it. A private index is not kept while the repository or worktree configures filter drivers, `core.sparseCheckout` or `core.splitIndex` is set, `add --ignore-errors` skipped a path, or Git is older than 2.26. If the recorder cannot determine or apply the filter policy, it warns and summarizes file-tool captures alone.

`tools/pre-execute` waits for the baseline. The `fs/write-intent`, `fs/edit-intent` and `fs/delete-intent` waterfalls delegate the guard decision and await capture of the resolved target before mutation. With no `tool/result`, the recorder skips the closing snapshot. Otherwise `agent/turn-stopping` takes the closing snapshot through the same private index, combines `diff-tree -r -M --numstat` with `check-ignore` and a second copy and line comparison for uncovered paths, appends the event, and keeps the summary and content sources under the event sequence.

A comparison is computed when asked for: `ls-tree -l` locates and sizes a snapshot side and `cat-file blob` reads it under `maxFileBytes`, copies are read from disk, and both sides go through the same line comparison with its timeout. `turn/end` records again only when tool results settled after the last record attempt, which covers aborted, failed, and steered turns without repeating a failed attempt; an empty list after an earlier record supersedes it. The repository's index is only read.

Git runs through the `subprocess` capability with a scrubbed environment, `GIT_CONFIG_COUNT=0` (ambient indexed configuration is excluded because the credential scrub removes its key entries), `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, the configured timeout, and bounded output. An unrecovered Git failure abandons that turn's record with a warning; the next turn starts afresh. Session disposal and plugin disposal abort queued work, forget the summaries, and remove the temporary directory.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web deliverables](../../client/ui-deliverables/README.md) — the changed-files card that reads the served summary and opens its files.
- [Subprocess capability](../../subprocess/README.md) — the seam git runs through.
- [historical Turn changed-files card decision](../../../.agents/notes/archived/feature/2026-09-11-turn-changed-files-card.md) — snapshot design, coverage rules, the deferred shadow repository, and rejected alternatives.

<a id="model-experience"></a>
## Model Experience

None, as the recorder appends a log-only `workspace/changes` event that only clients read and registers nothing model-facing.

#### KV Cache effect

Nothing here enters a model request, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Summaries, snapshot trees, and captured copies live only as long as their Session in this Host process; earlier turns of a conversation reopened after a Host restart have no card and no comparison. This is the decided behavior: a card whose content the Host can no longer open is not shown.
- Git can still write `sharedindex.*` in the repository when `core.splitIndex` is enabled. Snapshot commands override `core.hooksPath` and set `core.fsmonitor=false`. Git 2.35.1 and earlier interpret this boolean as a hook path.
- Snapshots disable filter drivers configured in the repository or worktree, including through included files. Drivers configured only at system or user level still run. For a name configured at both levels, the repository restriction wins. Git can read a different configuration if it changes during a snapshot.
- After staging changes and deletions, the recorder reapplies `git add --renormalize` in the private index only to paths assigned a disabled driver. This prevents reuse of previously filtered blobs. A disabled Git LFS driver can increase temporary storage to the full file size. If filter discovery or refresh fails, the recorder warns and summarizes only file-tool edits.
- Git 2.13 or later is required for `rev-parse --absolute-git-dir`. Git versions before 2.26 lack `--show-scope` and use only file-tool edits for repositories with local filter settings or `extensions.worktreeConfig`. An unsupported repository format or another Git failure abandons the turn with a warning.
- The first snapshot of a Session writes every untracked, non-ignored file of the work tree into the Session's temporary directory; a repository without a `.gitignore` that carries large build outputs costs that much temporary space until the Session is disposed.
- Each git command has its own `timeoutMs`; a snapshot has no overall deadline.
- Reused private indexes rely on Git's working-tree metadata checks against the private index: an in-place rewrite that keeps the same byte length and restores the file's original timestamps can be missed until metadata changes, a timestamp-only change can make Git report the file modified and restage it, and on case-insensitive file systems case-only renames may not trigger a rebuild.
- Reused private indexes check the repository index, `info/exclude`, staging configuration, and Git-visible `.gitignore` and `.gitattributes` files once at snapshot start without rescanning after `write-tree`. Until the next private-index rebuild, the following can stay stale: edits to ignored `.gitignore` or `.gitattributes` files, `.git/info/attributes`, external exclude or attribute files, or external inputs read by global or system filter drivers; deleted tracked ignored files recreated without a repository index or rule change; in-place transitions between a directory and a nested repository; and mode, symlink, or CRLF changes under `core.fileMode=false`, `core.symlinks=false`, or `core.autocrlf`. Concurrent edits during a snapshot may wait until the next snapshot.
- Edits the user makes during a turn are attributed to that turn.
- A working directory outside any git repository lists file-tool edits only, so shell edits are missing from its card; a shadow repository under the Harness home is deferred until its exclude rules can replace a missing `.gitignore` reliably.
- Outside snapshot coverage only paths a file tool names are captured: a file only a shell command changes there is absent, and a file both changed before its first file-tool call is compared from that call onward.
- Every file-tool edit copies its whole file once per turn, up to `maxFileBytes`, even for paths the snapshots also cover; the copies go with the Session's temporary directory.
- A comparison serves the listed file's complete text to the client, including ignored files, repository files above the working directory, and files outside the workspace; the summary route serves only paths, counts, and the directory the turn started in. A deployment that must keep such content on the Host composes this plugin out.
- A comparison that degrades to whole-file replacement carries every line of both sides, up to twice `maxFileBytes`.
- Windows paths keep native separators in `path`; `display` is always slash-separated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
