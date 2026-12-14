---
description: "Experimental Slots tab in the Developer tools bottom panel with an Elements-style inspector for the live Slot and Factory tree."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-slot-inspector

English | [中文](README.zh.md)

## Summary

Contributes a **Slots** tab to the NodeJS inspector's Developer tools bottom panel with an Elements-style workflow for the Slot and Factory declaration topology from `ctx.slots.snapshot()`: tree hover and selection are linked to rendered DOM anchors, a page picker selects declarations, a Properties pane explains the selected declaration, its occupancy, and per-occurrence React-derived identity and props, and the bounds overlay maps every rendered declaration. It does not use the Chrome inspector frontend.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The [Developer tools bundle](../inspector-profile/README.md) mounts this plugin as `slot-inspector` and mounts the [Inspector](../inspector/README.md) host that owns the bottom panel. Open the panel with **Ctrl/Cmd+Shift+.**; **NodeJS inspector** and **Slots** are peer tabs, and clicking **Slots** switches the body. The host owns the tab strip, panel height, collapse toggle, shortcut, iframe visibility, and error boundary. This plugin contributes no independent bottom panel: without the Inspector host's tab slot declaration, it registers nothing visible.

The interaction model follows the DevTools Elements panel, adapted to Slot declarations instead of DOM nodes:

- **Tree navigation.** The tree shows the current declaration snapshot; ordinary Slot changes and child-Slot mutations refresh it, while definition changes for a Factory without child Slots wait for the next refresh or remount. Factory definitions are roots with their declared child Slots. Rows show the declaration kind, key, registered entry count, instance count, and scope. Slot registrations count every ledger entry, while instances count mounted DOM anchors outside the inspector UI; Factory rows show only the instance count. Factory roots sort lexicographically by name, and each node's children sort lexicographically by name; root Slot order stays as snapshot order. Counts are sampled when the panel renders. Arrow Up/Down move the selection, Arrow Left/Right collapse, expand, or select the parent or first child, Home/End jump to the first or last row, and Enter selects the focused row. The selected row stays revealed after a page pick.
- **Page-linked hover and selection.** Hovering a tree row previews every rendered `[data-slot]` or `[data-slot-factory]` occurrence in the page; clicking or pressing Enter selects the row, flashes all occurrences, and leaves persistent selection outlines and name labels on every occurrence. Choosing an occurrence in Properties narrows the persistent outline, flash, and label to that occurrence. The Properties pane and page selection describe the same declaration.
- **Select from the page.** The inspect-mode button changes the page pointer into a crosshair. Hovering suppresses the persistent declaration highlight and highlights only the occurrence under the pointer through the same CSS frame and label markers; clicking selects its declaration in the tree, expands its ancestors, flashes the occurrence, and exits the mode. Escape or window blur cancels. Inspector UI stays interactive and page activation is suppressed while picking.
- **Properties.** The right pane presents the declaration kind, scope, declaring entry, child-slot count, and registrant. For a Slot it lists each occupant on one line with id/key, known registering package, registrant, order, priority, and whether the entry is active or shadowed. The DOM section counts rendered instances and lists each instance's selector and package; clicking an occurrence row toggles its details disclosure and selects it, while the trailing locate icon scrolls it into view, flashes it, and selects it. Multiple occurrence disclosures stay open independently, and an expanded occurrence opens its render props tree by default. A declaration without a rendered occurrence reports that state in the tree status and Properties pane.
- **Occurrence details.** The disclosure reads the anchor's React Fiber and shows its render owner, render props, and, for Slots, each rendered entry's id/key, order, priority, plugin module, and registrant. Factory occurrences show the definition module and registrant plus input props. The render props disclosure starts open when the occurrence expands and shows a nested bounded tree that summarizes functions, cycles, getters, and non-JSON values; an occurrence without usable Fiber data reports details unavailable. The label over the outlined anchor uses the same package and name data.
- **Bounds map.** The bounds button toggles frames and labels for every rendered Slot and Factory outside the inspector UI. [`slot-dom.ts`](src/client/slot-dom.ts) resolves the rendered descendant boxes of each occurrence, writes marker attributes and a unique CSS anchor name on those boxes, and CSS anchor positioning keeps `::before` frames and `::after` labels attached through layout, scroll, and resize without overlay elements. While enabled, the marker set refreshes once per second and after an app click during browser idle time; the interval stops when bounds are disabled or the panel unmounts. All, hover, and selection markers coexist with distinct weights.
- **Layout.** Drag the vertical divider between the tree and Properties panes, or use its arrow, Home, and End keys, to resize the split. The NodeJS inspector panel owns its height and collapse controls.

This plugin accepts no configuration and changes no Session data. It requires the Web client and the Inspector host's tab slot declaration.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers one root-scoped `devtools.bottom.tab` list entry with id `slots` and a localized label thunk. The [Inspector host](../inspector/README.md) declares that slot from its single `shell.bottom` entry and mounts only the active entry's component. This package registers no `shell.bottom` entry, tab strip, portal, or panel chrome.

[`sources.ts`](src/client/sources.ts) turns ordinary `slots/changed` events into a stable tree observable; Factory definitions ride the same snapshot; child-Slot mutations refresh it, while changing a childless Factory does not by itself. [`slot-dom.ts`](src/client/slot-dom.ts) queries renderer anchors when the displayed scene changes, walks their direct children, descends only through elements whose inline `display` is `contents`, maps SVG boxes to the nearest rendered HTML host, and writes marker attributes, a unique anchor-name custom property, and the label attribute on those boxes; hidden elements are not filtered separately. It diffs separate all-bounds, hover, and selection layers so moving the pointer updates only the occurrence under the cursor; the all-bounds layer refreshes on a one-second interval while visible and coalesces post-click refreshes into `requestIdleCallback`. [`SlotInspector.tsx`](src/client/SlotInspector.tsx) samples the rendered anchors once per render for tree row counts and the current instance list. The locate action compares a scroll container's `scrollHeight` and `clientHeight` to signal reader intent before scrolling the occurrence into view. CSS anchor positioning draws `::before` frames and `::after` labels, while pointer picking uses the event target and resolves only the final click through `elementFromPoint`. The module uses no MutationObserver, geometry loop, overlay DOM, or picker preview layers; only transient flash timers remove flash markers. [`react-occurrence.ts`](src/client/react-occurrence.ts) reads occurrence details on demand from React's DOM Fiber pointer and renderer component props, while [`inspect-value.ts`](src/client/inspect-value.ts) bounds live prop objects before the nested trees render them. Inspector work ignores both the Slot inspector surface (`data-slot-inspector-panel`) and the legacy Inspector panel (`data-inspector-panel`).

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser inspection tab registers no tools, prompt content, or Session events.

#### KV Cache effect

None; the plugin does not modify model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Host-owned panel** — the Slots tab renders only while the NodeJS inspector host declares `devtools.bottom.tab`; this package ships no fallback panel. The host unmounts the tab body when another tab becomes active; collapsing the panel only hides it, so the tab body, enabled boundary markers, and their refresh timer keep running.
- **Declaration selection, not DOM-node selection** — one tree node can correspond to many rendered DOM occurrences; tree hover and selection act on the whole set, while choosing an occurrence in Properties narrows the persistent outline and flash to that occurrence. Page picking hover marks only the occurrence under the pointer.
- **Declaration topology, not DOM order** — the tree follows the Slot registry declaration tree rather than document order.
- **Runtime details require React Fiber data** — an anchor without an accessible Fiber record or renderer component structure, such as hand-authored static DOM, reports details unavailable while still supporting outlines and labels.
- **React internals dependency** — occurrence details read private React DOM Fiber pointers and the renderer's component prop layout; a React or renderer internals change can disable details until the extractor is updated, with the unavailable state as the fallback.
- **Factory topology refresh** — a Factory that declares child Slots refreshes the tree through those Slot mutations. Adding or disposing a childless Factory definition while the panel stays open does not update the tree until another ordinary Slot change refreshes the snapshot or the panel remounts.
- **Deferred occurrence fields** — occurrence inject information and resolved registration labels are not displayed yet because React's merged component props no longer retain those pre-merge values.
- **Portal-only content** — frames and labels come from rendered descendants of the Slot anchor, so content moved to another DOM tree through a portal contributes nothing.
- **Occupant package inference** — an occupant row shows the owning package only when exactly one active occupant has that identity and rendered occurrences expose one matching module through React Fiber; shadowed, unrendered, duplicated, or conflicting entries omit it.
- **Marker discovery is structural** — rendered boxes are the direct element children of each occurrence, descending through elements whose inline `display` is `contents`; hidden elements are not filtered separately and no computed style is read for box discovery. CSS positioning follows layout without measurement. SVG boxes use their nearest rendered HTML host. A text-only anchor has no box to frame, and content moved through a portal contributes nothing.
- **Bounds are a visual aid, not geometry evidence** — frames and labels summarize the structurally discovered rendered boxes for orientation; transforms, clipping, page pseudo-elements, and portals can make them differ from final pixels. Frames and labels reuse each marked box's `::before` and `::after`, so a page that generates those pseudo-elements can be visually affected while markers are active. Do not treat the frame as an exact layout measurement or a correctness oracle for the declaration and instance data.
- **Sampled DOM views** — occurrence lists and tree row counts are sampled when the panel renders or the scene selection changes; Slot DOM mounted, moved, or changed afterward appears on the next render or interaction. All-bounds markers refresh once per second while enabled and after app clicks; hover and selection markers refresh when their target or occurrence changes. Marked boxes keep following CSS layout, scroll, and resize.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
