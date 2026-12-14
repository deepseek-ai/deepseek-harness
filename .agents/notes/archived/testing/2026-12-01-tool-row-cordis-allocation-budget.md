# Agent Note: Tool row Cordis allocation budget

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-tool-row-cordis-allocation-budget.zh.md)

## Problem

Opening a Session with many Tool results spent about a quarter of the browser main thread's busy time in Cordis (#9437). Every Tool row subscribed to the Host facts with its own `ctx.on('connection/reset')`, and every context property read through the Cordis proxy captured an `Error` stack before it knew whether the access would fail. The [long-session benchmark](../../../../benchmarks/long-session-browser/README.md) budgets open and paging wall time with only 40 Tool results, so neither cost reached a budget. Wall times on shared runners also vary too much to separate this change.

## Decision

The [Tool history benchmark](../../../../benchmarks/tool-history-browser/README.md) joins the serial browser inventory. It opens a 120-turn Session with 1,920 Tool results and loads every older page, in two fresh scaffold worlds and browsers. Each sample may allocate at most 64 MiB of JavaScript heap in Cordis while opening and paging, counting objects that garbage collection freed before the profile stopped. The count does not depend on CPU speed: on a loaded machine, samples of one build varied by about 4% at most. The budget therefore needs no timing calibration.

Bytes are attributed through the Web shell bundle's source map. Boot must attribute at least 1 MiB to Cordis, so a missing source map fails the case instead of passing the budget unmeasured. All 1,920 Tool rows must be rendered when paging ends, so a change that stops rendering them cannot pass the budget either.

The budget guards the Tool call tree registration, which registers one `connection/reset` listener and calls its rows from a local set. The vendored Cordis proxy change, which captures the access error's stack only when the access fails ([U3](../../../../vendor/README.md#upstream)), is guarded by `scripts/cordis-access-error.spec.ts` instead.

## Calibration

Local samples on macOS arm64 with Chromium 149, built from the base commit with each change applied separately and together. Builds alternated on the same shared machine. Values are MiB ranges.

| Build | Samples | Cordis, open + paging | Total, open + paging | Cordis, boot |
|---|---:|---:|---:|---:|
| Base | 6 | 197.9–199.8 | 567.2–570.1 | 35.8–36.7 |
| Proxy change only | 4 | 120.6–121.2 | 489.6–492.5 | 25.5–26.6 |
| Tool row change only | 4 | 39.1–39.6 | 408.2–410.1 | 35.7–36.9 |
| Both changes | 8 | 37.2–38.7 | 406.8–410.8 | 25.9–26.6 |

The budget leaves more than 1.6 times the highest healthy sample. Builds with one Cordis listener per Tool row exceed it at least 1.8 times. The case's first test replays the base, proxy-change-only, and both-changes samples as its negative control.

The proxy change saves about 10 MiB of Cordis allocation at boot, but moves open and paging by only about 1 MiB once Tool rows no longer register listeners. A boot budget that catches it must sit between 26.6 and 35.7 MiB, which leaves at most a third of headroom over a total that grows with every plugin loaded at boot, so the unit test guards it.

CPU profiles of the same workload (100 µs sampling, five runs each) put Cordis self time while opening at a median of 83 ms (28% of busy time) before and 11 ms (5%) after, and while paging at 501 ms and 44 ms. These are diagnostics only.

## Alternatives considered

- **Budget open or paging wall time, or Chromium task time.** Rejected for the gate: in 16 alternating pairs under shared load, the after/before ratio of open wall time ranged from 0.31 to 3.14. Main-thread script time while opening was lower after the change in 15 of 16 pairs, but the two builds' ranges overlapped (172–294 ms before, 116–223 ms after), and no CI calibration exists.
- **Budget the Cordis share of CPU profile samples.** Rejected: a share of samples is still a timing measurement, and the profiler adds overhead to the measured interval.
- **Budget only objects still alive when sampling stops.** Rejected: which short-lived objects survive depends on when garbage collection runs, and per-read work such as the proxy's stack capture is short-lived.
- **Budget total allocation.** Rejected: the Tool row regression is about 28% of the total, and unrelated rendering changes can move the total as much.
- **Count Cordis listeners in the page.** Rejected: the page exposes no Cordis context to the test without a production export. The `ui-tool` unit test counts listener registrations instead.

## Consequences

Per-row Cordis listener registration on the Tool row render path fails CI within one benchmark run, as does other per-row Cordis work that adds about 13 KiB per row. The case does not budget time, other Chat Node kinds, live streaming, or Cordis work outside rendering. Healthy builds still allocate about 20 KiB per Tool row in Cordis, mostly through service reads on traceable proxies, including the row's `remote.$host` read. A change in Chromium's allocation sizes or in the Web bundle's source maps can move the measured bytes; such a change re-records the calibration above and the negative control.
