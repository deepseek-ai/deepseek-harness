---
description: "The Session panel: a header toggle and a floating panel in the Chat View's aside whose sections other plugins register and the reader can reorder, with the built-in Environment section."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-panel

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-session-panel` adds a Session header toggle that shows or hides a floating panel of facts about the current Session. The panel lives in the Chat View: it docks beside the transcript, in the Chat View's end gutter or in the room the transcript leaves by moving into its start gutter, and where neither holds it opens over the transcript on request. The reader can drag its sections into another order. It draws section titles, leaves section content to the plugins that register sections, ships the Environment section, and provides the `sessionPanelActivities` service, whose ongoing work the toggle shows.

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

The `@deepseek-ai/dsh-web-app` bundle loads this package by default. The toggle is the first Session header utility, before sharing and the schedule catalog. It is an icon button with the panel name and any [work on the Session island](#session-island) as its accessible name, a tooltip that says whether a press shows or hides the panel, shown after 500ms of hover or at once on keyboard focus, and `aria-expanded` for whether the panel shows.

<a id="docking"></a>
### Docking and the overlay

The panel docks while the gutter between the transcript column and the Chat frame's end edge is at least 348px: 40px clear of the column and its width handle, the panel's 300px minimum width, and an 8px edge margin. Docked, it is 300–360px wide, 8px from the end edge, starts 12px below the header, stops above the composer stack, and scrolls inside itself in a reserved scrollbar column 2px from its end edge, so its content keeps one width whether or not it scrolls. Pressing the toggle then flips one docking preference that every Session shares and that persists in `localStorage` under `dsh.sessionPanel.pinned`; the panel docks by default.

Where the gutter is narrower than 348px, the Conversation body moves the transcript column and the composer toward the start edge, at their own widths, until the gutter is 348px, and the panel docks in it at its 300px minimum width ([end reserve](../ui-conversation/README.md#end-reserve)). The body moves them only while the docking preference is on, and only as far as leaves 32px before the column: with the default transcript width that takes a Chat frame about 1068px wide, and a transcript dragged wider takes a wider frame. Turning the docking preference off from the toggle centers the transcript again. An embedded Chat View, such as a side conversation, never moves its transcript.

A press that shows or hides the panel, on the toggle or outside an overlay, plays one motion: the panel slides the 8px between it and the end edge, from that edge or to it, and fades, and the transcript and the composer move into or out of the panel's room over the same 160ms and the same curve, `cubic-bezier(0.4, 0, 0.2, 1)`. A hidden panel stays in the page until its exit ends and takes no presses meanwhile. The panel and the transcript change at once, without that motion, when the room to dock changes: on a switch to another Session, on a reload, while the window resizes, and while the transcript width is dragged. Nothing plays for a reader whose system asks for reduced motion.

Where the start gutter cannot give that room, the docked panel hides, so it never covers the transcript. This includes a narrow window, an expanded right sidebar, and a dragged-wide transcript column. Pressing the toggle then opens the panel over the transcript with the prominent elevation, 280px wide so it covers less of the transcript than the docked panel takes beside it, 8px from the end edge, above the composer stack and not covering it. The overlay closes from the toggle, on Escape, and on a pointer press outside the panel, the toggle, and any open menu, such as a row's context menu; Escape returns focus to the toggle when focus was inside the panel. A modal above the page, an input method composing text, and a handler that already took the key, such as an open menu's, keep Escape; otherwise the overlay takes it first, so with the overlay open the first Escape from the composer closes the overlay and does not count toward stopping a running turn. Closing it does not change the docking preference. At most one Session's overlay is open; it closes once the panel has room to dock and once no Chat View shows the Session, as after switching to another Session or View, and switching back does not reopen it. When the panel hides while focus is inside it, focus moves to the toggle.

Other Views, such as the trajectory View, show no panel. While no Chat View shows the Session, the toggle is unavailable: it stays in the header, dimmed, and its tooltip asks to switch to the Chat view.

<a id="section-order"></a>
### Section order

Environment always shows first. The other sections show in ascending `order` until the reader arranges them. Hovering the non-handle part of any section's title row reveals a fold chevron after the count badge (or after the title when there is no badge), and clicking the title row collapses the section to its title alone (keeping the collapsed chevron visible until clicked again). For every section other than Environment, a drag handle shows at the row's end on hover, in the column of the rows' More buttons, taking no room in the row and replacing trailing content while hovered or dragged. Only the drag handle itself is draggable (with a grab cursor); dragging it dims its section, and the section under the pointer shows a 2px line on its top or bottom edge, whichever half the pointer is over; a drop moves the dragged section there. Over Environment the line is always on its bottom edge, since a section lands after it. Environment has no drag handle. While only one other section shows, its drag handle stays hidden and non-interactive, since the only place it could land is the place it has.

The order is one preference for every Session, persisted in the browser's `localStorage` under `dsh.sessionPanel.sectionOrder` as a JSON array of the ids of every live section, including the ones with nothing to show. It belongs to the page's origin: another browser, another profile, or a Web server on another host or port starts from the registered order, and nothing sends the order to the Host. A section registered after the reader arranged the others follows the section it follows in the registered order.

<a id="contribute-a-section"></a>
### Contribute a section

Static environment and workspace context sections (Environment at `order: 0` and Change requests from the [forge bundle](../../experimental/client-ui-forge/README.md) at `100`) register in `conversation.session.panel.section`: `id` addresses the section, `order` sorts it ascending until the reader [arranges the sections](#section-order), and the required `label` is its title. The section component receives `presentation` (`docked` or `overlay`) and `dismissOverlay()` as owner props and renders nothing when empty, hiding its title too. Trailing title content registers in `conversation.session.panel.section.actions` keyed by `id`. Live work sections — [Subagents](../ui-subagent/README.md) (`200`), Side conversations from the experimental [side conversation plugin](../../experimental/client-ui-sidechat/README.md) (`220`), [Shared tasks](../ui-agent-team/README.md) (`250`), [Background jobs](../ui-jobs/README.md) (`300`), and Computer use from the [Computer Use package](../../computer-use/cua/README.md) (`400`) — register through [`sessionPanelActivities`](#session-island) instead, so the panel renders their lists, grey total count header badge, weighted auto-collapsing with indented clickable text toggles, automatic elapsed/relative timers, theme-following left-of-panel hover details with full item names, and hover-revealed stop confirmations uniformly.

Plugins share a title by registering rows in a section owner's row slot. The built-in Environment section (`id: 'environment'`, `order: 0`) declares `conversation.session.panel.environment.row`, whose rows receive the same owner props as a section. Its `environment` entry (`order: -10`) is the first row: a cube icon and the title of the Workspace that lists the Session. A Workspace that carries the automatic first-use title reads as the default workspace name in the reader's language. The row's tooltip, shown after 500ms of hover, reads **Workspace environment** and that title. While `useWorkspaceAccess(workspaceId, 'workspace/rename')` answers true, the row ends with an **Edit workspace** button, which opens that Workspace's Edit workspace dialog through `ctx.uiWorkspace.editProject`. The button is always shown; on a device with a hovering pointer, the other rows show their More button only on hover or keyboard focus. The entry registers only while the `uiWorkspace` service is available, and renders nothing while no Workspace lists the Session.

The `project` entry (`order: 0`) shows the Session's main folder in one row: the directory the Session was created in, so a Session whose working directory moved to a worktree names the folder it started from. While the Session list holds no directory for the Session, the row names the current directory from the `workingDirectory` projection, then the directory of the Workspace that lists the Session. The row shows the folder name followed by its parent folder in tertiary ink, which clips with an ellipsis; its tooltip, shown after 500ms of hover, reads **Main folder** and gives the full path. Both abbreviate the Host home to `~`. Right-clicking the row or pressing its More button, named **Main folder actions**, opens the shared `directory` context menu for that folder. When the saved environment of the Workspace that lists the Session holds other folders, the row shows their count, as **+2** in the badge an activity title uses for its count, in place of the parent folder and is one button: pressing it lists those folders as rows on a tree line under it, and pressing it again hides them. The tree line runs down under the main folder's icon beside those rows and turns to the last row. Each row reads like the one-folder row, with **Folder** in its tooltip and the `directory` context menu of its own folder. A folder the Host reported unavailable, that is missing or not a folder, shows a warning triangle and an **Unavailable** badge in the attention tone in place of its parent folder, before the count on the main folder row, and its tooltip reads **Main folder unavailable** or **Folder unavailable**. While one of the other folders is unavailable, the count's badge takes the attention tone and the button's accessible name says how many are unavailable. Until the reader presses the row, the list is open exactly while one of the other folders is unavailable, so an answer from the Host opens it and a folder that returns closes it; from the first press the reader's choice holds until the row mounts anew, and nothing is remembered across mounts. The Host watches no folder: a reader who may call `workspace/checkResources` asks about the shown folders through `ctx.workspaces.checkResources` when the rows mount, when their list changes, and when the window regains focus. The entry reads the environments and the unavailable folders from `ctx.workspaces.environments` and `ctx.workspaces.unavailableDirectories` through its own injected hooks, and shows the main folder alone, unmarked, in a composition without that service. The forge bundle adds its checkout and local changes rows at orders 20 and 30. A plugin that owns a shared section declares its own row slot the same way.

<a id="session-island"></a>
### Session activities and the Session island

The island is the part of the toggle that speaks for running work, named after Apple's Dynamic Island because it carries the same idea: only work that is ongoing now puts itself there, never a status, a finished result, or an item that waits for the reader.

A plugin reports a Session's work through the `sessionPanelActivities` service, which this package provides. `ctx.sessionPanelActivities.register(activity)` registers one `SessionPanelActivity` (shown as an activity section in the panel and optionally on the Session island) and returns the disposer the caller holds in its own `ctx.effect`; an `id` that is already registered throws. A plugin with other contributions registers inside `ctx.inject(['sessionPanelActivities'], ...)`, so those do not wait for the panel. An activity declares `id`, `title()`, optional `order` (default `200`), optional `uncounted`, optional `showOnIsland` (default `true`), and `observe(sessionId)`. Its decorative 16px island glyph registers in `conversation.session.panel.activity.icon` under `key: id`; optional per-item status overrides (such as app icons for computer use or custom sub-state glyphs like `stopping`) register in `conversation.session.panel.activity.item.status` (`key: id`, owner `{ itemId, status }`, falling back to `ActivityStatusIcon` when unoccupied), optional custom hover-card bodies (such as a monospace command preview) register in `conversation.session.panel.activity.item.details` (`key: id`, owner `{ itemId }`), optional expanded item drawers register in `conversation.session.panel.activity.item.content` (`key: id`, owner `{ itemId }`, mounted only while expanded), and optional row-end controls, such as the [Subagents](../ui-subagent/README.md) row's Open in sidebar, register in `conversation.session.panel.activity.item.actions` (`key: id`, owner `{ itemId, status, dismissOverlay }`). While that key is occupied, its controls show at the end of every row of the activity in place of the `goto` arrow, always visible, after any stop control and before an `expand` chevron, above the row's press area; a plain `button` there gets a 24px target that keeps a 16px footprint and a tertiary glyph that darkens on hover, and an entry that renders nothing for an item leaves that row without the column. `observe` returns an `ObservableSnapshot<readonly SessionPanelActivityItem[]>` carrying the Session's complete current list of activity items. The service subscribes while a toggle or panel holds that Session and unsubscribes when the last holder releases or the activity leaves. Each activity item provides `id`, `status`, `text`, optional `icon` (image URL such as a native PNG data URL rendered as a 16px glyph instead of the default status icon; omitting it falls back to the item status slot or `ActivityStatusIcon`), and optional `time` (`number` epoch ms of the last status change to compute live elapsed time for `running` and compact relative time with “ago” for `done` / `failed` / `canceled`, `string` to show a literal trailing label with no timer, `null` to show nothing, or `undefined` to fall back to the time that status was first observed), `weight` (optional priority number, defaulting to `1` when unspecified), `action` (mutually exclusive `{ kind: 'expand' }` chevron or `{ kind: 'goto', onClick }` top-right arrow), `contextMenu` (optional `ContextMenuTarget` bound to right-click, Shift+F10, and the ContextMenu key on the row), `onStop` (hover-revealed on pointer devices, two-press text-only “Stop” confirmation for active items; while a returned Promise stays pending and the item remains active, the row replaces its trailing time slot with “Stopping” even when no duration would otherwise show, clearing once the Promise settles or the item becomes non-active, and shows “Could not stop” if the callback throws, returns `false`, or rejects), and hover `details`. Active items (`attention`, displayed as “Action required”, `running`, `waiting`) sort ahead of settled items (`done`, `failed`, `canceled`, `inactive`, sorted newest first) in one flat list. Sections collapsed to their title do not count toward the 10-item budget; manually expanding a folded section reveals its hidden rows without changing the budget or other sections' fold state. While budgeted activity items across the panel are 10 or fewer, every budgeted section expands its full list with no fold control; once budgeted items exceed 10, the panel checks each budgeted section where folding past up to four active items would hide at least two rows (keeping the `> 5` active threshold while avoiding one-row folds) and auto-collapses the section whose collapsed items have the lowest total weight (breaking ties by collapsing sections lower in the panel first) until visible budgeted items reach 10 or fewer or no eligible sections remain. Each auto-collapsed section shows up to four active rows and a compact “Expand” / “Collapse” toggle below the list with a leading fold chevron aligned to the row icon and text columns (long item names clip with an ellipsis on the row and appear in full in the hover card, and expanded item content sits 2px below its row):

| Status | The activity |
|---|---|
| `running` | Is at work now |
| `attention` | Needs human attention or input |
| `waiting` | Waits for a trigger, dependency, or schedule |
| `done` | Ended normally or ran to completion |
| `failed` | Ended in a failure |
| `canceled` | Was canceled or stopped on request |
| `inactive` | Is idle or not started: it neither runs nor waits |

Each activity owns its icon, its title, which items it lists, and each item's status. The island counts the items that are `running` or `attention` and shows nothing of the others. An activity's island part sits at its section's place in the reader's [section order](#section-order), and activities without a panel section follow in registration order. An activity that sets `uncounted` reports work without a number, such as a single process, and its part shows no count. [Subagents](../ui-subagent/README.md) and [Background jobs](../ui-jobs/README.md) register the shipped island-visible activities.

While any island-visible activity has ongoing work, a glow in the label ink circles the toggle's border. While the panel is available and hidden, the island replaces the panel glyph with one part per activity that has ongoing work: the activity's icon and any count, with a divider between parts. An activity whose work is ongoing alone shows its title between the two, except in a window narrower than 768px, so a part without a count can be its icon alone. An open panel lists that work itself, and an unavailable toggle outside a Chat View hides the island, so in both states the toggle keeps its glyph under the glow. The island keeps a collapsed part for an activity with nothing ongoing, so its stylesheet moves every change: the toggle widens or narrows, the parts that stay slide to their new places, and a count that changed lands enlarged and springs back. With reduced motion the changes are immediate and the border rests. The toggle's accessible name carries every title and count, such as “Session panel Subagents 3, Background jobs 2”. The toggle draws no other marks.

Rows share one look without sharing a component. A section's component, or an Environment row entry, writes its row's markup and marks the parts, and the panel's stylesheet lays them out, so icon, text, and trailing areas line up across packages while each package owns what its row contains.

| Mark | Part |
|---|---|
| `data-session-panel-row` | The row: one 28px line. A row with an action or a menu highlights as a whole on hover and while one of its menus is open. |
| `data-row-part="body"` | The icon and the text. A `<button>` body is the row's action, and its press area covers the whole row; the trailing part and the menu stay separate controls above it. Give the button an `aria-label` that starts with its visible text when that text does not describe the action. |
| `data-row-part="icon"` | A 16px decorative glyph inside the body, in the row ink; mark it `aria-hidden`. |
| `data-row-part="content"` | One line of text inside the body, clipped with an ellipsis. |
| `data-row-part="lines"` | Inside the body of a two-line row, the wrapper of the content and the detail. |
| `data-row-part="detail"` | A second line under the content, in smaller tertiary type clipped with an ellipsis, such as the consequence of a status or a command to run. The row grows to two lines: the icon stays beside the first, and the trailing part and the menu center on the row. |
| `data-row-part="trailing"` | A value or control after the body. |
| `data-row-part="menu"` | Row actions, such as a More button, in a 16px column whose center sits 14px from the row's end. A plain `button` there gets a 24px target and a tertiary glyph that darkens on hover without a fill, so it needs no tooltip of its own. They show on row hover, on focus inside the row, and while one has its menu open, and always without hover. |

Leave out a part the row does not have: a `<button>` body or a menu part is what makes the row highlight. A menu part that renders nothing, such as a shared menu button whose target has no menu entries, counts as absent: it takes no room and the row does not highlight for it. Each rule for a part has the specificity of one class, so a row's own class adjusts it.

A section whose list can grow long folds it. It shows the first five rows of the list, or of each group the list has, and then a fold control as the last row, which shows the rest or folds them again. A list folds only when that holds back two rows or more, since the control takes a row itself, and it orders its rows so that the ones it holds back are the least current. The plugin offers the control as the `conversation.session.panel.fold` Component Factory: `renderFactorySlot('conversation.session.panel.fold', { expanded, label, name, onToggle })` renders a row marked `data-session-panel-row="fold"` whose body is the button, in the 12px tertiary type of the section counts, with a 14px chevron in the icon column that points down while rows are held back and up once they all show. `label` is the visible text for the current state, such as “Show 14 more” or “Show less”, and `name` is the accessible name, which starts with `label` and names what the list holds. The section keeps the fold state and decides which rows show; a store declared on its registration keeps the choice while the panel is hidden.

A row whose single line clips its name or leaves out its owner, state, or measures shows them in a hover card. The plugin offers the card's content as the `conversation.session.panel.details` Component Factory: wrap the row in a `HoverCard` (`side="start" gap={16} surface="theme"` so it opens 8px left of the panel using the app's light or dark theme surface) and pass `renderFactorySlot('conversation.session.panel.details', { title, status, lines, facts })` as its `content`. Every prop is optional data, rendered in that order. `title` is the row's full name, which wraps; leave it out when the name can run long, such as a command, and the row's own view shows it in full. `status` carries an optional `StateDot` `state`, its `label`, and an optional `time`. `lines` are secondary description lines such as the owner, each stopping after six lines. `facts` are usage measures on one line, at most one of each `kind`: `tokens` after a database icon and `duration` (shown only for stopped activities) after a clock, each with its `label`. The details use the app's theme label tokens so they match light and dark modes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The panel is the `conversation.chat.aside` occupant of [`dsh-client-ui-chat`](../ui-chat/README.md#scroll-ownership), so it renders only in Chat Views. The toggle and the panel are separate Slot entries that share one plugin-owned state: the persisted docking preference, the Session whose overlay is open, and whether each mounted panel and each Session has room to dock. The stylesheets decide that room. The aside layer publishes its end gutter as `--dsh-chat-aside-gutter`. On itself, the dock probe derives a registered 0px or 1px step, `--dsh-session-panel-reserve-room`. Its stylesheet makes the aside layer an inline-size query container and rounds the layer's width, `round(nearest, 100cqw, 1px)`, to match the whole-pixel scrollport width the body publishes. At rest the layer spans the frame's content width plus the end inset its negative margin reaches across; during the entrance and exit the frame widens by the padding that is leaving while that margin shrinks by the same amount. The layer's width is therefore the scrollport's `clientWidth` before DOM rounds it to a whole pixel, at rest and throughout the motion. From it the step subtracts the content width, the composer's side clearance, 16px, and the docking metrics (40px clear, 8px edge, 300px minimum width). This mirrors the body's `--dsh-chat-end-reserve-max` rather than publishing it down: as an inherited step on the Conversation body, every flip made Chromium recalculate the whole body subtree, transcript included. Only probes inside a main Conversation body declare the step; an embedded occurrence never makes room and keeps the registered initial 0px. Nothing else reads the step, and it does not inherit. The docked width and a zero-height dock probe derive from the gutter, the step, and those metrics. The probe is 1px wide while the gutter holds the panel at its minimum width, from 348px, or while the largest reserve covers that gutter, and 0 otherwise. The panel always renders the probe and attaches it through the injected `createProbeRef`, and the plugin observes only that element with a `ResizeObserver`: it hears the docking decision flip and nothing while the window resizes on one side of it, the transcript width is dragged, or the transcript grows. A probe has room from 1px of width, a Session has room while any of its probes does, and a Session without a probe shows no Chat View. The panel reads its own probe and the toggle its Session, and both decide the presentation with the same pure function, so the toggle's state never disagrees with the panel; opening, closing, or docking the panel renders nothing in the Chat View. Without `ResizeObserver` no probe gains room, and the panel shows only as an overlay. The aside layer also inherits the scrollport's composer and viewport heights.

While the docking preference is on, the panel marks the Conversation body with `data-session-panel-reserve` through the `markConversation` callback that Chat, which holds that element, gives the [aside's occupant](../ui-chat/README.md#scroll-ownership); the panel's stylesheet then sets `--dsh-chat-end-reserve` to 348px on that body, which pads its scrollport's end by the missing gutter ([end reserve](../ui-conversation/README.md#end-reserve)). The probe's second term derives the largest reserve, not the padding, so its answer is the same before and after the transcript moves: the room the transcript makes never changes the decision that asked for it.

The panel compares what it showed at its last render with what it shows now. When that changes while its room to dock stayed the same, a press caused it: the panel marks itself with `data-session-panel-motion` (`enter` or `exit`) and marks its probe and, through the same callback, the Conversation scrollport with `data-session-panel-moving` until the panel's animation ends, and for as long the scrollport and the Chat aside layer around the probe move the transcript into or out of the panel's room over the same time and curve. One layout effect changes the marks on the body and the scrollport together, and its cleanup runs only on unmount, so no measurement sees the room changed before its motion is marked. The moving mark publishes no duration or curve on the Conversation body: the reserve request that the same press sets or clears once, as the motion starts, is what changes the scrollport padding that then animates. A panel that mounts learns its room in its first frame, which is a change of room, so it shows without the entrance.

The panel projects custom section slot registrations (`entriesOfSlot`, so a higher-priority registration with the same `id` replaces a shipped section) together with registered `sessionPanelActivities` into `{ id, label, kind }` entries and puts them in the reader's stored order, recomputed only when the ledger version, registered activities, locale revision, or that order changes. Custom slot sections render through `renderSlot(..., { only: id })` and hide via CSS when empty (even if an empty [list item root](../../../docs/subsystems/slots.md#list-item-roots) remains; Environment also hides when none of its rows renders content). Activity sections omit themselves while empty and render through `ActivitySection`.

The `sessionPanelActivities` service keeps registered activities and, for each Session held by a mounted toggle or panel, the list last read from each activity's snapshot with fallback timestamps stamped on first observation. Holds are counted per Session, so several mounted views of one Session share one `observe` call and subscription per activity, and an activity that registers or leaves while a Session is held subscribes or unsubscribes itself only. The island's snapshot is derived from those lists when it is read and keeps its identity until a part's title or count changes, so a status change that leaves a count as it was repaints nothing.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries, the `sessionPanelActivities` service, the toggle, the panel, the Environment section, and its environment and main folder rows |
| [`src/client/slots.ts`](src/client/slots.ts) | Slot declarations and component props |
| [`src/client/visibility.ts`](src/client/visibility.ts) | Presentation, the shared visibility state, the dock probes, and each Session's room to dock |
| [`src/client/sections.ts`](src/client/sections.ts) | Unified section roster projection, the reader's stored order with Environment held first, and the move that changes it |
| [`src/client/SessionPanel.tsx`](src/client/SessionPanel.tsx) | The panel, its dock probe, collapsible section titles with handle-only drag reordering, weighted auto-collapse budgeting, and Escape handling |
| [`src/client/ActivitySection.tsx`](src/client/ActivitySection.tsx) | Unified live activity list renderer, weighted auto-collapse selection, automatic timers, stop confirmation, and hover, drawer, and row-end control wiring |
| [`src/client/ActivitySection.module.css`](src/client/ActivitySection.module.css) | Activity row layout, stop pill visibility, the row-end control column, fold toggle alignment, and expanded content spacing |
| [`src/client/ActivityStatusIcon.tsx`](src/client/ActivityStatusIcon.tsx) | Seven-state activity status glyph component (`running`, `attention`, `waiting`, `done`, `failed`, `canceled`, `inactive`) |
| [`src/client/ActivityStatusIcon.module.css`](src/client/ActivityStatusIcon.module.css) | Semantic status icon colors |
| [`src/client/SessionPanelToggle.tsx`](src/client/SessionPanelToggle.tsx) | The header toggle and the Session island's markup |
| [`src/client/glow.ts`](src/client/glow.ts) | The border glow's rounded-rectangle track, resize remapping, and Web Animation controller |
| [`src/client/activities.ts`](src/client/activities.ts) | The `sessionPanelActivities` service, structural deduplication, fallback timestamps, and per-Session item cache |
| [`src/client/island.ts`](src/client/island.ts) | Derived Session island snapshot in section order with identity-stable ongoing counts |
| [`src/client/SessionPanel.module.css`](src/client/SessionPanel.module.css) | The panel's geometry, the dock probe, the request for the transcript's room, section header controls, and the rules for marked rows |
| [`src/client/ProjectRow.tsx`](src/client/ProjectRow.tsx) | The main folder row |
| [`src/client/ProjectEnvironmentRow.tsx`](src/client/ProjectEnvironmentRow.tsx) | The environment row: the Workspace's name and its Edit workspace button |
| [`src/client/PanelFold.tsx`](src/client/PanelFold.tsx) | The fold control of a folded custom list, offered as a Component Factory |
| [`src/client/PanelDetails.tsx`](src/client/PanelDetails.tsx) | The details in a row's hover card, offered as a Component Factory |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Web Client Slots](../../../docs/subsystems/slots.md) — list, keyed, and owner-prop semantics the sections rely on.
- [`dsh-client-ui-chat`](../ui-chat/README.md#scroll-ownership) — the `conversation.chat.aside` layer and its `--dsh-chat-aside-gutter` property.
- [`dsh-client-ui-conversation`](../ui-conversation/README.md#end-reserve) — the Session header utilities and the body's end reserve.
- [`dsh-client-ui-primitives`](../ui-primitives/README.md#component-catalog) — `Button`, `Tooltip`, the icons, and the modal and composition guards.
- [`dsh-client-ui-workspace`](../ui-workspace/README.md#workspace-folders) — the Edit workspace dialog that the environment row's button opens.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders facts the Client already holds for a human and touches no prompt, message, schema, stream, or tool result.

#### KV Cache effect

None; the package never assembles or sends provider requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define current package constraints, not a task backlog.

- **Narrow frames overlay rather than dock** — the transcript keeps its width for the panel, so a Chat frame under about 1068px at the default transcript width, or a frame whose transcript was dragged wide, shows the panel only as the overlay.
- **Embedded Chat Views make no room** — an embedded transcript follows its frame's width, so the panel docks there only in a gutter that holds it.
- **No execution environment row** — the Client has no per-Session fact for the local machine, an SSH host, or the sandbox mode, so the Environment section names only the Workspace and the Session's main folder.
- **A Workspace's other folders are read-only here** — the Environment section lists them behind the main folder row with the directory menu; adding, removing, and reordering them happens in the Workspace's Edit workspace dialog.
- **Folder availability is asked, not watched** — the **Unavailable** tag reflects the Host's latest answer, taken when the rows mount, their list changes, or the window regains focus.
- **Sections cannot be hidden** — every live section shows; the reader can reorder sections but not hide one.
- **Reordering needs a mouse** — dragging uses the browser's drag and drop, which a touch does not start, and the panel offers no keyboard way to reorder.
- **The section order stays in one browser** — it is stored in `localStorage`, so it does not follow the reader to another browser or device.
- **No switch back to Chat from other Views** — `dsh-client-ui-conversation` exposes no View selection to plugins, so the toggle in the trajectory View cannot select the Chat View for the user.
- **An overlay shows in each Chat View of its Session** — every Chat View occurrence, main or embedded, renders the aside, so a Session shown in the main body and in an embedded Conversation at once shows its overlay in both.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
