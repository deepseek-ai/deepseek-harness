# Session corpus benchmarks

English | [中文](README.zh.md)

## Summary

[session-corpus.bench.ts](session-corpus.bench.ts) measures the Web Host's Session list, content search, and fork over synthetic corpora in which every Session is at least as long as the same quantile of a measured local DSH corpus. Search and fork run over separate 1,000-Session corpora; the list runs over 3,000, the largest count that keeps that file within five minutes on standard hosted CI. Content search runs on the `session-search-sqlite` index with warmup off, so the first query starts the index build. [workspace-startup.bench.ts](workspace-startup.bench.ts) measures Workspace registry startup over 5,300 header-only Sessions. No case uses network services, recorded Sessions, or a browser.

## Table of Contents

- [Run](#run)
- [Measurements](#measurements)
- [Dev Note](#dev-note)

<a id="run"></a>

## Run

From the repository root, build the libraries and workers with `pnpm run build:bench`, then run `pnpm exec vitest run --config vitest.bench.config.ts` with the path of one benchmark file in this directory. Do not overlap timing runs with builds or other benchmarks. Seeding for `session-corpus.bench.ts` writes about 1.5 GB of Zstandard logs, and seeding for `workspace-startup.bench.ts` writes 5,300 header-only logs and 760 project directories; each file uses a private temporary root that it removes after success or failure.

`session-corpus.bench.ts` reports every fresh-process sample, the CPU model, available parallelism, platform, Node version, and runner calibration profile, and enforces median budgets. Set `DSH_BENCH_RUNNER_PROFILE` to `external` (default) or `internal` to select the reviewed runner-pool budget table; unknown values fail immediately. Its last case fails when the file, including seeding, exceeds five minutes. Fork workers use a fixed V8 heap limit; peak RSS still measures the whole process. `workspace-startup.bench.ts` runs one fresh process per endpoint and requires at most one `readdir` per persistence directory; for the first registry startup, which groups the corpus, at most one `realpath` per project directory and more than one in flight; and no `realpath` of a project directory when the initialized registry starts. It records its timings without budgets. A failed worker reports its exit, signal, timeout, and stderr tail. The required benchmark lane discovers every benchmark file in this directory automatically.

<a id="measurements"></a>

## Measurements

[corpus-shape.ts](corpus-shape.ts) holds the measured quantile anchors. [synthetic-corpus.ts](synthetic-corpus.ts) authors one event body per anchor and stores each Session as its own header frame followed by that body. The [archived Agent Note](../../.agents/notes/archived/testing/2026-09-28-session-corpus-performance.md) records the workload derivation, timing endpoints, calibration, and exclusions; the [archived Workspace startup Agent Note](../../.agents/notes/archived/testing/2026-12-01-workspace-startup-io.md) records that case.

| Case | Corpus | Timed endpoints |
|---|---|---|
| List | 3,000 Sessions | Host boot; first and repeated `session.list`, each returning every Session with cached projections |
| Content search | 1,000 Sessions | First `session.searchStream`, which answers from the part of the index built within its wait; the background build until a search covers the corpus; a second query over the complete index |
| Fork | 1,000 Sessions | `session.fork` return for ten length strata, the p99 Session, and the longest Session |
| Workspace startup | 5,300 header-only Sessions in 760 project directories, 30 of them removed | Cold `sessionPersistence.list()` and Workspace registry startup, each in a fresh process |

<a id="dev-note"></a>

## Dev Note

None.
