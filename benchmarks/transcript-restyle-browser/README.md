# Transcript restyle browser benchmark

English | [中文](README.zh.md)

The required Chromium cases in [transcript-restyle.bench.ts](transcript-restyle.bench.ts) run everyday operations beside a long transcript and count the elements whose style Chromium computes again. An operation that changes a few controls restyles a few hundred elements at most; when a style rule or an inherited property reaches the transcript, the same operation restyles more than 10,000. Absolute limits between these two sizes keep past optimizations in place. The shipped Web scaffold owns the isolated home, persistence, and loopback listener; Chromium loads the built Web artifacts.

## Run

`pnpm run test:bench` builds libraries, workers, and Web artifacts before running the serial benchmark inventory. With artifacts already built, select this directory through `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/transcript-restyle-browser`; it takes 95 to 110 seconds on four cores. A shell that exports `NODE_USE_ENV_PROXY` unsets it first, as the [test proxy setup](../../scripts/test-proxy-environment.ts) requires.

## Workload

The fixture holds 80 Turns of mixed-language prose, lists, code fences, tables, reasoning, and 160 Tool results, and three one-Turn Sessions for the Session list. The benchmark opens the long Session with its newest page, 17 Turns, runs every operation, loads all older pages, and runs every operation again beside about 15,000 transcript elements. The operations are typing, growing and clearing the draft, scrolling, expanding and collapsing a Turn, a Tool group and a Tool card, opening and closing the Session panel, hovering the Session list, opening the account menu and Settings, closing Settings from the keyboard, opening, dragging and closing the right Sidebar, resizing the window to four widths, and sending a message whose reply streams in. Loading the last older page is measured once.

Each trace starts from a page at rest and continues with the input device used last, because switching between pointer and keyboard restyles the page and is measured on its own. It ends when no animation runs for two frames. Playwright finds the elements to press before the trace, because looking them up computes styles.

## Measurements

- **Elements in one pass:** The counts come from Chromium's `StyleResolver::ResolveStyle` trace events, one per element, assigned to the `UpdateLayoutTree` or `Layout` that contains them. `UpdateLayoutTree.elementCount` is not enough: when a size container's own layout changed, Chromium computes the styles below it during `Layout`, where that field does not count them. A minimal page reported 2 elements and restyled 6,003.
- **Elements in one pass, without the inserted ones:** Loading an older page must style the page it inserts. The benchmark tells these elements from the ones that were there before.
- **All passes together, and layouts:** These catch an operation that makes many small passes.
- **Elements that one `:has()` evaluation may visit:** Chromium counts an element that evaluates a `:has()` once, however many elements the search visits, both in its style passes and in its selector statistics. The benchmark therefore reads the page's stylesheets, resolves every `:has()` to the elements that evaluate it, and counts the elements its argument can visit from the costliest one.
- **Growth with the history:** The largest pass and the widest search may grow only by a stated number after all older pages are loaded. This catches a cost that is still below the absolute limits but follows the history.
- **Changed composer heights and content widths on many page loads:** A Chromium defect lets a changed custom property pass a descendant that resets it, depending on the addresses of two property names. A page load therefore restyles the transcript or not by chance, and repeated loads of one build usually agree. Thirty-two fresh pages first shuffle the free memory slots of such names, then grow the draft and narrow the window.

Chromium now and then drops trace events, seen while other builds loaded the machine. The counts are then too low, so the case starts over, at most three times in all. An exceeded limit fails at once.

Every operation also prints `tracedStyleMs` and `tracedLayoutMs`. No limit reads them, and they must not be compared between builds: they include the cost of the trace events, which grows with the number of invalidated elements. One change that made sending a message three times cheaper made its traced duration five times longer.

## Limits

| Limit | Value | Healthy maximum | After a regression |
|---|---:|---:|---:|
| Elements in one pass | 500 | 239 | 11,000–12,900 |
| Elements in all passes | 2,000 | 400 | |
| Layouts | 150 | 21 | |
| Growth of the largest pass with the history | 100 | 6 | 8,300–8,600 |
| Elements visited by one `:has()` evaluation | 300 | 135 | 404–15,582 |
| Growth of the widest search with the history | 100 | 0 | 319–11,672 |

Four operations have limits of their own in `EXCEPTIONS`:

| Operation | Healthy | Limit |
|---|---:|---:|
| Send a message and stream the reply | 846–889 in one pass | 1,500 |
| Load the last older page | 3,460 in one pass, of which 692 were there before | 5,000 and 1,500 |
| Resize the window | 355 in one pass, 2,960 in all four widths | 500 and 5,000 |
| First key after the mouse | the whole page, once | once |

The same file also puts rules back that this repository removed, and requires each of them to violate a limit: the universal and the tag-keyed spacing rules, the inherited content width, and three kinds of `:has()`.

Lower a limit when a change makes an operation cheaper; do not raise one to accept a regression.

## What still grows with the history

- **Ten elements in each Turn after a row is inserted or removed**, which makes up most of the 846–889 for a sent message and of the 692 for a loaded page. Several sibling rules match the same elements, so removing one of them alone changes nothing. Without all of them, inserting a row restyles 12 elements instead of 814.

  | Elements in each Turn | Rules that match them |
  |---:|---|
  | 5 transcript rows | the sibling rules on `[data-chat-flow-key]` in [ChatView.module.css](../../packages/client/ui-chat/src/client/chat/ChatView.module.css) and [ChatGroupSeat.module.css](../../packages/client/ui-chat/src/client/chat/ChatGroupSeat.module.css) |
  | 4 `[data-slot-item]` elements | [GeneralSection.module.css](../../packages/client/ui-settings-general/src/client/GeneralSection.module.css) and [TurnTailNodeView.module.css](../../packages/client/ui-chat/src/client/chat/TurnTailNodeView.module.css) |
  | 1 list | `:where(h4, h5, h6) + :where(ul, ol)` in [MarkdownText.module.css](../../packages/client/ui-primitives/src/client/markdown/MarkdownText.module.css) |

- **Every table cell**, once for each window width.
- **The whole page**, once for the first key after the mouse: `data-input-modality` changes on `<html>`, for which [focus.css](../../packages/client/ui-theme/src/styles/focus.css) invalidates everything.

## What it cannot catch

- Script time, paint, and compositing, and slow work outside style and layout. The [long Session benchmark](../long-session-browser/README.md) budgets those as time.
- A slower layout of the same elements: the limit counts layouts, not their cost.
- Inherited properties that Chromium copies without computing a style, which produce no `ResolveStyle` event. They cost far less per element.
- Costly selectors other than `:has()` that restyle nothing; [verify-css-selectors.ts](../../scripts/verify-css-selectors.ts) checks those in the sources.
- Operations, content kinds, and plugins that the workload does not contain, such as a review with thousands of changed lines.
- The number of animation frames that restyle the transcript. The right Sidebar opens and closes with reduced motion, because the frame count depends on machine speed.
- The Chromium defect with certainty. Without the declarations that work around it, one run finds the composer height in about 11 of 12 cases, and the content width in 1 of 4. The [unit test of those declarations](../../packages/client/ui-conversation/tests/end-reserve-styles.client.spec.ts) catches a missing one every time.

The [decision record](../../.agents/notes/implemented/testing/2026-12-26-transcript-restyle-counts.md) holds the calibration, the runs against older commits, and the alternatives.
