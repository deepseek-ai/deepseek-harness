# Agent Note: Check what everyday operations restyle against what they are meant to change

Status: implemented

English | [中文](2026-12-26-transcript-restyle-counts.zh.md)

## Problem

Beside a long transcript, operations that change a few controls took hundreds of milliseconds, because a stylesheet rule or an inherited custom property in one package made Chromium compute the style of every transcript element again, or search all of them for a `:has()`. The causes were spread over the Settings page, the Session list, the Session panel, and the Conversation body, and none of them looked expensive where it was written. Several changes removed them. Nothing failed when such a rule returned: the long Session benchmark budgets time for three endpoints, and the right Sidebar benchmark drags one handle.

## Decision

The [transcript restyle benchmark](../../../../benchmarks/transcript-restyle-browser/README.md) states which elements and component stylesheets each of 22 operations beside a synthetic 80-Turn Session needs in the Web, macOS and Windows layouts in Chromium, judged by what the reader sees change. It checks restyled elements independently of the stylesheets. For `:has()` it compares the stylesheet in Chromium's trace with the components for that operation, so editing a component's selectors does not require copying them into the test.

What the code still touches without need is recorded in a baseline with its cause, on the terms of the [selector gate](../../../../scripts/verify-css-selectors.ts): more than recorded fails, less passes with a note, one command shortens the record, and nothing adds to it but a reviewed edit. A count that covers a whole area follows the size of the area, because an added button would otherwise fail for a cause that others left there. The statement of what is meant lives in the benchmark's code with reasons, apart from the record, so that a known defect never reads as permission.

Collapsing the left Sidebar makes room for window controls on macOS, shifts the title bar menu on Windows and leaves a rail on the Web. Web alone exercises neither desktop invalidation path, so each mode checks the same baseline independently. The benchmark times nothing. It runs one file at a time because it needs a browser and opens eight pages at once. Each layout takes about 100 seconds, so CI checks the Web layout beside the other serial benchmarks and the two desktop layouts in a job of their own. The layouts stay in one file, selected by an environment variable, because shortening the record compares all three in one run.

## Calibration

Chromium 149 on Linux x64. Across the runs on one build, each area of each operation restyled exactly the same number of distinct elements, and each operation evaluated the same set of rules; only how often they were evaluated varied. On pages with known elements the count equals Chromium's own `elementsStyled`, except for elements styled during a layout, which that counter leaves out. The benchmark puts six removed rules back, and each makes an operation fail.

On the build before the first change, everyday operations restyled thousands of unrelated transcript elements. On the build before the last removal of `:has()` rules, most operations restyled nothing in the transcript. The rule check still caught the scroll container search in 16 operations and the dock probe search in 13.

A Chromium defect decides on each page load whether a reset of an inherited custom property holds. Two builds that differ only in the declarations that work around it were loaded 1,040 times each in fresh browsers, with the free slots of property names shuffled: a changed content width restyled the transcript in 10 loads without the declarations and in none with them. Without shuffling, 80 loads of either build showed nothing. For the composer height, 6 of 80 shuffled loads did.

## Alternatives considered

**Budget milliseconds.** Rejected: over ten runs of one build on one machine, the style time of a single operation differed by up to 1.7 times, so a limit that passes reliably also accepts a regression of that size.

**Limit the number of restyled elements.** The first version did, at twice the healthy number. Rejected: a limit says nothing about which elements were touched, so an operation could restyle up to 500 unrelated ones, and a rule that searches the whole transcript restyles none.

**Limit the time that Chromium spends on each `:has()` rule.** `SelectorStats` reports it, and wide searches took 1,182 µs or more where healthy rules took at most 121. Rejected: it is a time, the scheduler added up to 5,000 µs to single measurements, and the evaluation of a rule that does not serve the operation is the defect, whatever it costs. The number of searched elements would be better still, but Chromium records it in no trace category.

**Estimate a search from its selector.** Rejected: it repeats Chromium's selector matching. Chromium checks the conditions of a compound in source order and stops at the first that fails, and it skips a rule only by the keys of its ancestors, so an estimate that ignores this misses searches or invents them.

**Count `UpdateLayoutTree.elementCount`, as the right Sidebar benchmark does.** Rejected: Chromium styles the content of a size container during layout when the container's own layout changed, and leaves those elements out of that count.

**Require the recorded counts exactly.** Rejected: a pull request that fixes a cause would then also have to edit the shared record.

**Load more pages for the Chromium defect.** Rejected: 32 loads take about 35 seconds and find the content width in 1 run of 4, and 90% would take about 240 loads. A unit test of the declarations in `ui-conversation` catches a missing one every time.

## Consequences

CI reports new violations by platform and operation, with the affected area and invalidating selectors or the exact rule. The rule check misses unrelated rules inside a component the operation needs. The sibling-search control inserts the rule into the message actions stylesheet and checks it when the draft grows, not when a message is sent.

The statement of what is meant names elements by selectors, so moving a control can require an edit. The check depends on Chromium's trace events and on its invalidation; an upgrade that changes either needs a new record, and one that removes the events fails the benchmark instead of passing it.
