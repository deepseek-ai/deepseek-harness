# Transcript restyle browser benchmark

English | [中文](README.zh.md)

The required Chromium cases in [transcript-restyle.bench.ts](transcript-restyle.bench.ts) check which elements and component stylesheets everyday operations affect beside a long transcript. Typing a letter, for example, must not restyle any transcript element. The benchmark compares Chromium's trace with these expectations and fails on new violations. The shipped Web scaffold owns the isolated home, persistence, and loopback listener; Chromium loads the built Web artifacts.

## Run

`pnpm run test:bench` builds libraries, workers, and Web artifacts before running the serial benchmark inventory. With artifacts already built, select this directory through `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/transcript-restyle-browser`. All three modes run by default. Append `-t web:`, `-t darwin:` or `-t win32:` to reproduce one mode. `pnpm run test:bench` and CI set `DSH_RESTYLE_PLATFORMS` to divide the modes: the phase with the other serial benchmarks checks `web`, and a phase of its own checks `darwin,win32`. A shell that exports `NODE_USE_ENV_PROXY` unsets it first, as the [test proxy setup](../../scripts/test-proxy-environment.ts) requires.

## What is checked

The benchmark opens an independent synthetic 80-Turn Session for each Chromium layout: Web, macOS and Windows. Desktop modes emulate preload capabilities and platform markers before startup, including the Windows title bar, not native Electron windows. Each mode loads all older pages and performs the 22 operations of [meant-work.ts](meant-work.ts) beside about 15,000 transcript elements, including clicks to collapse and expand the left Sidebar. Before each operation it waits for the page to rest and notes the area of every element: transcript, composer, Session list, and nine others.

- **Elements:** An element that existed before and is restyled must be one that the operation is meant to change: the pressed control, the block that opens, a table cell whose width follows the window. Every other element counts as work to optimize, whatever its area.
- **`:has()` rules:** Each operation lists the component stylesheets it needs. Sending a message needs the message actions; growing a draft does not. If Chromium evaluates a rule from another stylesheet, the benchmark checks the exact stylesheet and selector against the record below, even if no transcript element was restyled.
- **Repeated work:** Each operation has a limit on style computations and on layouts, because the first check counts an element once, however often it is restyled. Inserted elements are printed and only bounded by this limit.
- **A Chromium defect on many page loads:** It lets a changed custom property pass a descendant that resets it, depending on the addresses of two property names, so a page load restyles the transcript or not by chance. In each mode, 32 fresh pages first shuffle the free memory slots of such names, then grow the draft and narrow the window. No pass may restyle more than 500 elements.

The benchmark then puts six rules back that this repository removed. Each must make an operation fail, with a message that names the rule or the transcript. [measurement.bench.ts](measurement.bench.ts) checks the measurement on small pages with a known number of elements, where it must agree with Chromium's own counters.

## Work to optimize

[restyle.baseline.json](restyle.baseline.json) records what operations still touch and should not, each with its cause: a file, and a selector or property. An entry for elements holds their `count`, and `of`: how many elements the area had then. Unprefixed entries apply to all three modes. Entries prefixed with `darwin: `, `win32: ` or `web: ` replace only the named area counts and add only the listed rules in that mode. An entry is a known defect, not permission. As with the [selector gate](../../scripts/verify-css-selectors.ts):

- **More than recorded fails.** Each element added to a recorded area since raises its limit by one, so that a new button in the composer does not fail for a cause that already reaches the whole composer. In an area of the same size, and in one without an entry, a single further element fails. The message holds the entry that would record it. There is no command that adds one: fix the cause, or add the entry by hand, with its cause, for review.
- **Less than recorded passes**, with a note. Set `DSH_RESTYLE_BASELINE=prune` for the Vitest command above, which runs all three modes at once, to tighten the shared baseline only after the everyday operations pass in all of them. A run with `DSH_RESTYLE_PLATFORMS` for fewer modes refuses it. It retains the highest count and any rule evaluated in the applicable modes. It updates `of` only when area sizes agree and the count did not grow. It never adds an entry or raises a count.

If an operation is truly meant to change more, state that in [meant-work.ts](meant-work.ts) with the reason.

Sending a message or loading a page restyles ten elements in every other Turn. Width changes still reach the conversation shell and parts of the composer. Two rules are evaluated by most operations because the only key of their subject is a tag.

## How it is measured

- `StyleResolver::ResolveStyle` trace events name each styled element. `UpdateLayoutTree.elementCount` is not used: when the layout of a size container itself changed, Chromium styles its content during the layout and leaves it out of that count.
- `SelectorStats` trace events give the evaluations of each selector; `match_attempts` minus `fast_reject_count` above zero means evaluated. Chromium reports the evaluations of a layout only with the next style update, so each trace ends with a small one. The stylesheet comes from the attributes that the build writes on its `<style>`, and the build hash of class names is removed.
- Chromium styles the parts of a custom scrollbar after every layout. They do not count as elements, but the rules that this evaluates do.
- Milliseconds are not used: they vary with the machine, and recording these events multiplies them.
- When Chromium drops trace events, the case starts over, at most three times in all. A violation found before that is final.

## What it cannot catch

- Script time, paint, and compositing, and slow work outside style and layout. The [long Session benchmark](../long-session-browser/README.md) budgets those as time.
- A slower layout of the same elements. The rule check cannot distinguish necessary and unrelated rules within a listed stylesheet. Chromium does not report how many elements a `:has()` searched.
- Properties that Chromium copies to descendants without computing their style. They cost far less per element.
- Operations, content kinds, and plugins that the workload does not contain, such as a review with thousands of changed lines.
- The Chromium defect with certainty. Without the declarations that work around it, one run finds the composer height in about 11 of 12 cases and the content width in 1 of 4. The suite repeats a failed phase once and passes if the second attempt does, so CI reports them in about 5 of 6 and 1 of 14 cases. The [unit test of those declarations](../../packages/client/ui-conversation/tests/end-reserve-styles.client.spec.ts) catches a missing one every time.

The [decision record](../../.agents/notes/implemented/testing/2026-12-26-transcript-restyle-counts.md) holds the calibration, the runs against older commits, and the alternatives.
