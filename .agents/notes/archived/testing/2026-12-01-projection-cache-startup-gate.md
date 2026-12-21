# Agent Note: Projection-cache startup gate

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-projection-cache-startup-gate.zh.md)

## Problem

`SessionProjectionCache` opens the `session_projcache` domain in `Service.init`, and the domain reads and validates every stored record before `dsh web`, the desktop app, or a headless run is ready. One DSH home with 5,355 Sessions held 12.1 million JSON values in 424 MB of indented record documents. Validation walked every checkpoint value with `isJsonValue` and copied every row through Zod, which took longer than reading and parsing the files. The session-corpus benchmarks start their Host before the timed list, so no gate measured this startup cost.

## Decision

### Read validation and document format

`checkpointRecord` still parses the record identity with Zod, but checks the rows object with one predicate: every own value needs a non-negative integer `ver`, an integer `seq` of at least −1 other than `-0`, and a `val`. The predicate reads the decoded rows in place and does not walk `val`. Both shipped backends decode records with `JSON.parse`, each projection validates `val` with its own `stateSchema` before hydration or a view, and checkpoint writes still reject state that `snapshotJsonValue` cannot copy losslessly. The `dsh-storage-json` writer emits compact JSON for every per-record unit. Readers accept indented documents, so the domain version stays 7 and each document keeps its indentation until its next write.

### Workload

[projection-cache-shape.ts](../../../../benchmarks/web-startup/projection-cache-shape.ts) records ten quantiles of two per-record dimensions from the measured home, its JSON value count and its compact byte size; only counts and byte totals left that machine. Rank `r` of the 5,355 synthetic records interpolates both dimensions at quantile `r / 5,354`, linearly in log space. Each record has 43 rows, as every measured record does: 37 small fixed rows, four arrays of objects or tuples that take the value budget, and two strings that fill the remaining bytes.

| Quantity | Measured | Synthetic |
|---|---:|---:|
| Records | 5,355 | 5,355 |
| JSON values | 12.1 million | 13.5 million |
| Compact JSON | 194.1 MB | 203.7 MB |
| Indented documents | 424.3 MB | 418.9 MB |

### Measured endpoint

[web-startup.bench.ts](../../../../benchmarks/web-startup/web-startup.bench.ts) runs in the serial benchmark phase. A worker seeds one home with the current `serializeRecord`, so the stored format is what the measured revision writes. Each launch runs the built `apps/cli/lib/bin.js --profile web --port 0 --no-open` with a private `HOME` and `DSH_HOME`, telemetry disabled, and the DeepSeek provider pointed at a local mock server. The clock starts at spawn and stops at the `dsh web: http://127.0.0.1:` line, which the Web app prints after the Loader settles. One launch per home writes its initial settings before timing. The case then alternates five launches of an empty home and of the seeded home and budgets the difference of the two medians, which removes Node startup, module loading, and the other plugins from the verdict. The mock server must receive no request, and every seeded document must still be readable afterwards, so a record moved aside as invalid cannot shrink the measured cache. On Linux the worker also reports the CLI process's peak resident set size at readiness from `/proc`; the case records it without a budget.

The budget is 1,625 ms: a CI expectation of 1,300 ms times the shared 1.25 headroom, without the reference-machine time scale. Endpoints report a declared 5% storage-wait share: the seeded files are in the page cache, and the profile of a launch after the fix spends its time in `JSON.parse`, garbage collection, and module loading.

## Calibration evidence

Every run used a Blacksmith 4-vCPU Linux x64 runner (AMD EPYC, Node 24.23) on PR #9571, with five alternated launches per home. The second and third runs before the fix are the two attempts of the benchmark-only commit, which failed the budget.

| Revision | Empty home | Seeded home | Added by the records |
|---|---|---|---:|
| Before the fix | 958–1,010 ms, median 990 ms | 3,149–3,278 ms, median 3,245 ms | 2,255 ms |
| Before the fix | 1,112–1,409 ms, median 1,169 ms | 4,103–5,276 ms, median 4,318 ms | 3,149 ms |
| Before the fix | 1,187–1,525 ms, median 1,286 ms | 4,068–4,268 ms, median 4,222 ms | 2,936 ms |
| After the fix | 1,051–1,132 ms, median 1,075 ms | 2,180–2,287 ms, median 2,256 ms | 1,181 ms |
| After the fix | 820–856 ms, median 835 ms | 1,727–1,839 ms, median 1,749 ms | 914 ms |

The empty-home median varies by up to 54% between runs, and the added time moves with it. The 1,300 ms expectation rounds above the highest calibration value after the fix, and the lowest value before the fix exceeds the 1,625 ms budget by 39%. Four later runs on rebased commits measured 1,155–1,350 ms; the slowest of them stays 17% below the budget. The case's first test replays those two values as its negative control. Peak resident set size at readiness with the seeded home fell from 1,446–1,547 MB to 924–928 MB; the empty home stayed at 323–336 MB. This runner is faster than the shared 2× time scale assumes, and the standard GitHub-hosted runners were not measured. The `DSH_CI_FAILOVER_LINUX` repository variable selects the runner of the benchmark jobs, so changing it requires recording these values again.

## Alternatives considered

- **Keep the full lossless check with a faster walker.** Any walk visits 13 million values at every start. A JSON decoder already returns plain arrays and records of strings, booleans, `null`, and numbers; only `-0` and overflowed numbers fail `isJsonValue`, and the projections' schemas or the next write handle them.
- **Reject lossy numbers with a `JSON.parse` reviver.** A reviver call per value costs about as much as the walk.
- **Load records on demand.** It removes most of the remaining cost but changes when the cache is available; #9441 tracks it.
- **Budget the absolute startup time.** Unrelated plugin startup would move the verdict; the difference of two homes isolates the cache.
- **Time the domain open in a worker.** It would not cover the built CLI, the shipped profile, or the Loader, which is the path users wait on.

## Consequences

A regression that restores a deep walk, per-row copies, or indented documents fails the serial benchmark phase. A hand-edited document can decode to `-0` or to an overflowed number such as `1e400`; domain reads now accept it, a projection schema that requires finite numbers rejects the overflow, and a write of state that still contains `-0` fails soft and leaves that record stale. Reading and parsing about 200 MB and collecting the resulting heap remain on the startup path until records load on demand.

The case does not budget memory, measure a cold disk cache, open a browser, or run on macOS or Windows runners. Seeding writes about 200 MB under a private temporary root that the case removes after success or failure.
