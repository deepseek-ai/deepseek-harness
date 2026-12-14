# Tool history browser benchmark

English | [中文](README.zh.md)

The required Chromium case in [tool-history.bench.ts](tool-history.bench.ts) opens a synthetic 120-turn Session with 1,920 Tool results, loads every older page, and samples the JavaScript heap allocations that Cordis makes meanwhile. The shipped Web scaffold owns the isolated home, persistence, and loopback listener; Chromium loads the built Web artifacts.

## Run

`pnpm run test:bench` builds libraries, workers, and Web artifacts before running the serial benchmark inventory. With artifacts already built, select this directory through `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/tool-history-browser`. A shell that exports `NODE_USE_ENV_PROXY` unsets it first, as the [test proxy setup](../../scripts/test-proxy-environment.ts) requires.

## Measurements

Two fresh browser processes and scaffold worlds each produce one sample. Chromium's sampling heap profiler records one allocation per 4 KiB on average, including objects that garbage collection frees before the profile stops, during three intervals:

- **Boot:** from navigation until the Session list appears.
- **Open:** from the trusted click on the Session until its last turn and the composer are visible, plus two animation frames.
- **Paging:** from the first `Load earlier` click until all 120 turns are attached, with two animation frames after each page.

A sampled allocation belongs to Cordis when its nearest script frame maps to `vendor/cordis/` through the Web shell bundle's source map; Cordis is bundled in the shell. A builtin frame, such as the `Error` constructor, takes the category of the script frame that called it.

- **Budget:** in every sample, open plus paging allocates at most 64 MiB in Cordis. Healthy samples allocate about 38 MiB. One Cordis listener registration per Tool row allocates about 121 MiB, or about 199 MiB when every proxy read also captures a stack.
- **Workload check:** all 1,920 Tool rows must be rendered when paging ends.
- **Attribution check:** boot attributes at least 1 MiB to Cordis. Less means the frames were not mapped, and the budget would pass without measuring anything.
- **Diagnostics:** each sample prints the total and Cordis allocation of each interval. No wall-clock endpoint is budgeted.

Each turn has a user message, four steps of four Tool calls (bash, read, grep, and a generic Tool) with their results, and a text answer. No model, tool, external network, recorded Session, or private Harness home supplies the content. The [archived decision record](../../.agents/notes/archived/testing/2026-12-01-tool-row-cordis-allocation-budget.md) records the workload choice, calibration, alternatives, and exclusions.
