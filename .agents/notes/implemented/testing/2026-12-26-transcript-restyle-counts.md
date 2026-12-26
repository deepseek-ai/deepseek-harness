# Agent Note: Limit the elements that everyday operations restyle

Status: implemented

English | [中文](2026-12-26-transcript-restyle-counts.zh.md)

## Problem

Beside a long transcript, operations that change a few controls took hundreds of milliseconds, because a stylesheet rule or an inherited custom property in one package made Chromium compute the style of every transcript element again. The causes were spread over the Settings page, the Session list, the Session panel, and the Conversation body, and none of them looked expensive where it was written. Several changes removed them. Nothing failed when such a rule returned: the long Session benchmark budgets time for three endpoints, and the right Sidebar benchmark drags one handle.

## Decision

The [transcript restyle benchmark](../../../../benchmarks/transcript-restyle-browser/README.md) runs nineteen everyday operations and the loading of an older page beside a synthetic 80-Turn Session, and fails when one of them exceeds an absolute number of restyled elements, of layouts, or of elements that one `:has()` evaluation can visit. The limits are constants in the benchmark. An operation that still costs more has its own limit, with the cause beside it. The README holds the workload, the limits, and the exclusions.

The benchmark times nothing. It runs in the serial phase because it opens eight pages at once, which would slow a sibling.

## Calibration

Chromium 149 on Linux x64, four cores for each run. The table lists the largest number of elements in one pass beside the whole transcript, before the first of the changes, before the last two, and with all of them. The last column is the range of 40 runs.

| Operation | Before all | Before the last two | Now |
|---|---:|---:|---:|
| Type, scroll, expand rows, open panels and menus | 11,142–12,904 | 12–239 | 12–239 |
| Open or close the right Sidebar | 11,375 | 11,163 | 138 |
| Resize the window | 11,290 | 11,163 | 355 |
| Send a message | 11,476, 12 times | 11,070, 3 times | 846–889 |
| Load the last older page | 12,570, twice | 12,220 | 3,460 |
| The same without the inserted elements | 7,846 | 7,599 | 692 |

The oldest of the three builds violates 59 limits, the middle one 10. Each limit on one pass is at least 1.4 times the healthy maximum and less than half of the regressed value.

A Chromium defect decides on each page load whether a reset of an inherited custom property holds. Two builds that differ only in the declarations that work around it were loaded 1,040 times each in fresh browsers, with the free slots of property names shuffled: a changed content width restyled the transcript in 10 loads without the declarations and in none with them. Without shuffling, 80 loads of either build showed nothing. For the composer height, 6 of 80 shuffled loads did.

## Alternatives considered

**Budget milliseconds.** Rejected: over ten runs of one build on one machine, the style time of a single operation differed by up to 1.7 times, so a limit that passes reliably also accepts a regression of that size.

**Count `UpdateLayoutTree.elementCount`, as the right Sidebar benchmark does.** Rejected: Chromium styles the content of a size container during layout when the container's own layout changed, and leaves those elements out of that count. Closing and opening the right Sidebar hid whole-transcript passes this way.

**Use `SelectorStats` for the cost of `:has()`.** Rejected: `match_attempts` counts the elements that evaluate a rule, not the elements that the search visits, and stays the same for four times the content.

**Compare a long history with a short one, without absolute limits.** Rejected as the main criterion: it accepts any cost that does not grow. It remains a second check, for costs below the absolute limits.

**Accept a trace with dropped events.** Rejected: its counts are too low, which would hide a regression. While two full builds ran on the same machine, Chromium dropped events in 3 of 20 runs, always while a message was sent, so the case measures again. Slowing the page down during the trace did not lower the rate measurably.

**Load more pages for the Chromium defect.** Rejected: 32 loads take about 25 seconds and find the content width in 1 run of 4, and 90% would take about 240 loads. A unit test of the declarations in `ui-conversation` catches a missing one every time.

## Consequences

A stylesheet rule in any shipped package that spreads an everyday operation to the transcript fails CI with the name of the operation. The serial benchmark phase takes about 100 seconds longer. A new feature that legitimately restyles more elements for each Turn has to raise a reviewed constant. The counts depend on Chromium's trace events and on its invalidation; an upgrade that changes either needs a new calibration, and an upgrade that removes the per-element event fails the benchmark instead of passing it.
