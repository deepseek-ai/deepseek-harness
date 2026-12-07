# Agent Note: Workspace registry startup filesystem work

Status: implemented

English | [中文](2026-12-01-workspace-startup-io.zh.md)

## Problem

`dsh web` serves the Session list only after `ctx.workspaceRegistry` starts, because the Session and Workspace controllers inject it. Registry startup lists every stored Session header through `sessionPersistence.list()` and canonicalizes each header's cwd. A local DSH home with 5,300 Sessions in about 730 project directories exposed two repeated costs. On a fresh JSONL backend, the root encoding check and the first listing each read the root, every project directory, and every Session directory. The registry then awaited `realpath` and `stat` for every header in turn, although Sessions outnumber their directories about seven to one.

## Decision

### One traversal for the first listing

The root encoding check is the listing's own generation selection. Selecting a Session directory's generation already rejects an artifact of the other encoding and names that encoding's highest generation, so a passing selection of every directory is a passing check. A listing that starts the check returns the check's selection. A listing that finds the check already started by another operation awaits it and traverses again, because a traversal that began before the listing's pending-Session snapshot could miss a Session that materialized in between. The check result is memoized for the backend's lifetime, and failures follow the sequential project-then-directory order of `mapSessionDirectories`.

### One resolution per distinct cwd in the history bootstrap

The one-time history bootstrap resolves each distinct cwd once (`realpath`, then `stat` of the result) through a registry-owned limiter of `indexConcurrency` calls (default 4, the default libuv thread-pool size) and groups the stored Sessions by the resulting directory. No other pass resolves a cwd: since the registry [accounts Sessions by id](../architecture/2026-12-07-session-environment-profiles.md), startup over an initialized registry, each `sessionKnown` re-index, and each `readSessionHeader` re-index only record headers by Session id, so a Session stays in `sessionIds` whatever happens to its directory.

### Gate

[workspace-startup.bench.ts](../../../../benchmarks/session-corpus/workspace-startup.bench.ts) seeds 5,300 header-only Zstandard Sessions over 760 project directories, sized by a 1/rank weight with at least one Session each, groups them through one registry startup, and then removes 30 of the directories. One fresh built-worker process each times a cold `sessionPersistence.list()` and a registry startup over the initialized registry. The worker counts `readdir` calls under the persistence root and `realpath` calls under the project directories at `node:fs/promises` with `module.syncBuiltinESMExports()`, which reaches the built packages' live bindings without a production hook. The gate requires at most one read per directory (6,061); for the grouping startup, at most one `realpath` per cwd (760) and more than one in flight; and no `realpath` of a project directory for the startup over the initialized registry. It records timings and peak RSS without budgets.

## Alternatives considered

**A wall-clock budget.** Rejected: lane budgets are calibrated from hosted-CI medians, and the saved time on an idle runner is within whole-startup variance; call counts are deterministic and fail on the unfixed code.

**A memo that outlives one pass.** Rejected while every index pass resolved cwds: a cwd can be created, removed, or re-pointed after startup, and correct invalidation would need filesystem watching. The persistence check similarly does not retain its directory listing; only its pass or failure persists.

**Sequential resolution of distinct cwds.** Rejected: on the measuring machine, resolving 760 distinct cwds took a median of 255 ms sequentially and 83 ms with four calls in flight, against 3.2 s for 5,300 sequential per-header resolutions, under a load average above 40.

**Reusing a check started by another operation.** Rejected: that traversal may predate the listing's pending-Session snapshot and reopen the create-to-list visibility gap that `list()` closes.

**Removing the stub in the Session list case.** Rejected: that corpus names cwds under `/bench` that do not exist, so every resolution fails before `stat`, and its file already runs at its five-minute limit.

## Consequences

On Apple M5 Pro with Node 26.5, on a shared machine with load averages of 17 to 40, five interleaved fresh-process rounds over the gate corpus measured cold `sessionPersistence.list()` at a median of 1,488 ms before and 1,051 ms after, and registry startup at 1,549 ms before and 1,018 ms after, with median startup process CPU falling from 2,367 ms to 1,700 ms and median peak RSS at 242.9 MB before and 242.4 MB after. Counted across the whole process, directory reads fell from 12,122 to 6,061, `realpath` calls from 5,300 to 760, and `stat` calls from 10,570 to 6,030. End to end, over a synthetic DSH home of 5,300 one-turn Sessions in 760 cwds, 30 of them missing, `dsh web` from process spawn to the browser's first `session.list` response returning all Sessions measured a median of 9,117 ms before and 7,287 ms after over 25 interleaved pairs, with the fixed build faster in 17 pairs and a paired median difference of 1,978 ms. Samples ranged from 4.2 s to 26.3 s, so the phase timings and call counts are the stronger evidence.

These measurements predate membership by Session id: they compare per-header with per-cwd resolution at every startup, and an initialized registry now resolves no cwd at all, which the gate checks without a new timing. The registry gains one configuration field, `indexConcurrency`. Exclusions: filesystem caches are warm, so cold means a fresh process; Sessions are header-only; no live Sessions are indexed; the gate bounds call counts and concurrency, not elapsed time.
