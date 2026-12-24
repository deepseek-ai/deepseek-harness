---
description: "The Session panel's background-jobs section: expandable streaming output panels, live rows above a folded finished list, and static rows for settled jobs without retained output."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-jobs

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-jobs` shows the session's background jobs in the Session panel's Background jobs section, with lifecycle, elapsed time, progress, and terminal detail. Live jobs and settled jobs with retained output offer expandable output panels; collapsing stops the stream. Live rows show the label above the kind, current progress, and a ticking duration. Settled rows fold under a count; those without retained output, including subagents whose answers went to the model, stay static.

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

Load the plugin through the web-app manifest. It registers the `background-jobs` activity (`order: 300`, titled “Background jobs”) on the [`sessionPanelActivities` service](../ui-session-panel/README.md#session-island), which lists each of the Session's jobs as one activity item: a `running` or `stopping` job is `running`, a `completed` one with exit code `0` (or no exit code) is `done`, a `completed` one with a nonzero exit code or a `failed` one is `failed` (with the brief exit reason in its hover card), and a `killed` one is `canceled`; settled jobs set `weight: 0` so their history collapses ahead of higher-priority sections when the panel is crowded. While jobs run or stop and the panel does not show, the panel toggle therefore shows a terminal icon and their number, with the title “Background jobs” while no other activity has ongoing work; the activity keeps the Session's roster stream open for as long as the toggle or panel holds it. The section renders nothing until the session can see at least one job, so the panel hides it together with its title and an ordinary conversation shows no section for a capability it is not using.

Live rows come first, the most recently started first, followed by settled rows newest-first in one list. While budgeted items across activity sections are 10 or fewer, the panel shows every row with no fold control; once budgeted items exceed 10, the panel selectively auto-collapses sections with the lowest collapsed-item weight down to 10 visible items (showing up to four live rows and a compact “Expand” / “Collapse” toggle with a leading chevron that retains the choice while hidden). An expanded row stops observing its output while folded away. Each row is one 28px line with the status icon, heading (the job's `description` when present, otherwise its `label`), automatic elapsed/relative time, hover-revealed stop control while the job runs, and a chevron at its end for observable rows; the whole row, chevron included, expands and collapses it. A heading the row clips ends in an ellipsis without marquee scrolling, and the stop control names its action after 500ms of hover. Resting the pointer on a row for 500ms opens a hover card titled by `description` (or job kind such as “Bash job” when absent), followed by the status, a monospace command preview capped at four lines and 200 characters (rendered via `conversation.session.panel.activity.item.details`), and stopped duration (for settled jobs); the expanded output panel shows the full command with Copy, and the hover card stays closed while the pointer rests on the stop control.

Pressing an observable row expands its output panel, and pressing it again collapses it; one row expands at a time. Live elapsed times advance once per second while any job is live, and settled relative times refresh periodically.

### One row per job

The `job.list` stream `ctx.jobs` mirrors is the single roster: each `JobView` row carries lifecycle, duration, the live `progress` line or the terminal `detail`, and its retained byte count — a live job, or a settled one with retained output, is what makes a row expandable. There is no second roster to join.

Running job rows also carry a two-press stop control, hidden at rest on hover-capable pointers and shown on row hover, whose tooltip reads “Stop” without the command: the first press arms it into a text-only “Stop” button (disarming on pointer leave or blur on desktop, or after four seconds on touch), the confirming press calls `ctx.jobs.kill`, and the row converges through the roster stream (`running`, then `canceled` in the settled list, whose detail carries `cancelled by the user`). A rejected kill shows “Could not stop” for four seconds. The kill claims nothing in the model's notice ledger, so the owning agent still receives the standard completion notice — the model is told the user stopped its task rather than left to infer it ([reference](../../jobs/tool-jobs/README.md)).

### The expanded panel

Expanding an observable row opens that job's output observation stream from `ctx.jobs` (installed by `dsh-api-job-controller`) into an embedded terminal panel. The panel copies the command (not the output), wraps commands and output lines in full, scrolls its output inside a fixed height instead of folding, and draws no run-state dot of its own — the row above carries the state. Retention gaps and stream interruptions render as notices above the panel.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

One [`sessionPanelActivities`](../ui-session-panel/README.md#session-island) activity (`id: 'background-jobs'`, `order: 300`) supplies the Session panel with each job's status, label, `time`, settled `weight: 0`, stop callback, expand action, and hover metadata, while keyed slots supply the island icon (`conversation.session.panel.activity.icon`), monospace hover command preview (`conversation.session.panel.activity.item.details`), and lazy output drawer (`conversation.session.panel.activity.item.content`). All data arrives through `ctx.jobs` — the components hold no transport state. The roster stream follows active `sessionPanelActivities` holds, and `JobOutputPanel` opens its per-job output observation stream only while that row stays expanded.

| File | Role |
|---|---|
| [`src/client/JobActivityViews.tsx`](src/client/JobActivityViews.tsx) | Activity projection (`jobActivities`), monospace hover command preview (`JobHoverCommand`), and lazy terminal output drawer (`JobOutputPanel`) |
| [`src/client/index.ts`](src/client/index.ts) | `sessionPanelActivities` registration, keyed activity slot registrations, and dictionaries |
| [`src/client/locales.ts`](src/client/locales.ts) | The `job` namespace copy (zh source of truth) |

Background-job rows use the standard menu item radius from the [nested geometry rules](../../../docs/ui-radius.md#nested-hover); controls inside a filled running row retain compact corners.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`dsh-api-job-controller`](../../api/job-controller/README.md) — the `job.list` and `job.follow` streams, the `job.kill` Remote, and the `ctx.jobs` service behind the rows, the panel, and the stop control.
- [`dsh-jobs`](../../jobs/jobs/README.md) — the registry contract that owns the ring and projection semantics.
- [`dsh-client-ui-session-panel`](../ui-session-panel/README.md) — the Session panel that orders, titles, and scrolls this section.
- [`dsh-client-ui-primitives`](../ui-primitives/README.md) — the `TerminalBlock` surface the panel configures.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders host-observed state and live output for a human and touches no prompt, message, schema, stream, or tool result. The model's own view of the same work stays with [`dsh-tool-jobs`](../../jobs/tool-jobs/README.md).

#### KV Cache effect

None; the package never assembles or sends provider requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define current package constraints, not a task backlog.

- **Channel labels are not rendered** — stdout and stderr chunks concatenate into one stream; per-channel tinting is a presentation follow-up.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
