---
description: "Shared Workspace browser and picker plugin for the dsh web client: grouped or flat session rows, the Edit workspace dialog, management actions, the slot-composed Session row actions, and directory picking."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-workspace

English | [中文](README.zh.md)

Desktop and Web interactions follow the [product analytics policy](../product-analytics/README.md).

## Summary

This package lets users browse grouped or flat Session lists, choose a Workspace for a new Session, and manage Workspaces and Sessions through add, edit (name and folders), reorder, search, fork, archive, and deletion. Client plugins extend the Session row menu and hover buttons through slot lists. Pending interactions show warning dots; subagent- and side-origin Sessions stay hidden. An idle, unarchived Session row with active scheduled tasks shows a clock mark; its hover card lists them. Canonically distinct paths remain separate Workspaces. Adding a Workspace or folder requires a composed directory picker.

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

Use the sidebar to browse Workspaces and their Sessions, reorder them, and start new ones. Use the picker in the Session Intent hero to choose a Workspace for a new Session. **Search workspaces** appears above the list when the picker has at least two Workspaces. Opening with a mouse or keyboard focuses the field. On touch, tap the field to search. Every search term must match the displayed name or directory path. Names also match fuzzily from word starts. Search ignores case, character width, and diacritics. Results rank name prefixes, name substrings, fuzzy names, then path substrings. Press Enter in the field to choose the first available result. Delete the search text to restore the full list. Escape closes the picker even when the field has text. The next opening starts with an empty query. The list shows up to six rows at once and scrolls to show the rest. **Add workspace** stays below the list when available. Picker entries that share a name also show the shortest trailing path that tells each apart, and hovering one shows its full path.

An open Workspace shows its first non-blank Sessions in list order up to a per-Workspace watermark, initially five. The watermark rises to cover the last Session within the first 50 that is running, has a running child, awaits the user, has an unread completion, or is open in the main view; a Session opened from search raises it to that Session at any position. The watermark is a row count that never falls on its own, so the rows stay visible after a run or notification ends; a reorder that moves a Session past the watermark hides it. Each **Show more** click raises it by five, without the 50-row limit, and reveals the rest when five or fewer remain; after the final batch, **Show less** resets it. Folding a Workspace resets its watermark and those of its nested Workspaces; a reset watermark still covers the qualifying Sessions. The selected blank **New Session** is an extra row outside the watermark until its first prompt. Watermarks are not persisted; any unmount of the grouped tree resets them.

History rows without a stored title use the localized unnamed label (未命名 / Untitled), rather than a directory name. The current blank row remains New Session; other blank rows remain hidden. Rename drafts use the stored title, or start empty when unnamed; unnamed rows do not offer title copying.

**Mark as read / Mark as unread** in each Session menu saves shared reading state on the Host; archived Sessions read as read and offer neither. Unread reminders survive browser reloads while the Host runs, and reset on Host restart or plugin reload, appear alongside live activity, and do not imply successful completion. Window focus confirms natural unread content. Manual unread stays until the main view switches to the Session or an explicit read mark arrives, and automatic confirmation always waits for the content to arrive. See [Session status](../ui-session-status/README.md) for synchronization and lifetime limits.

Without hover, Workspace actions appear only while expanded, Session More buttons stay visible, and search-result actions remain visible. Toolbar tooltips render outside the sidebar so its drawer animation does not crop them. Search and rename inputs use 16px text with a coarse pointer; a fine pointer keeps their compact sizes.

<a id="workspace-folders"></a>
### Workspaces and their folders

A Workspace is a named group of Sessions that owns one saved environment, the one its `defaultEnvironmentId` names. The resources of that environment are the Workspace's folders on the Host machine; the first is the main folder, where a new Session of the Workspace starts. The [Workspace registry](../../workspace/workspace/README.md) owns both records, and the [session environment plugin](../../session/session-environment/README.md) decides which folders a Session may write.

**Edit workspace…** in a Workspace row's menu opens a dialog with the Workspace's name and its **Folders**: one row per folder, with its name, its parent folder, and the full path on hover. A folder the Host reported unavailable, that is missing or not a folder, shows a warning triangle and an **Unavailable** tag in place of its parent folder; its **Set as main folder** is disabled, and it can still be removed. The first folder carries the **Main folder** tag when there are several, **Set as main folder** moves another folder to the first place, and the remove button is disabled on the only folder. **Add folder** opens the directory flow of the `workspace.dialogs.directoryFlow` hole and is absent while that hole is empty; an open flow closes when the hole's occupant goes away, and a folder picked twice is listed once. The menu item needs `workspace/rename` on that Workspace. The folder controls also need `workspace/updateEnvironment`, which the Host decides on the `global` resource because the request names an environment and no Workspace; without it the dialog lists the folders without controls, and until the Host has delivered the Workspace's environment it lists the Workspace's main folder alone.

**Save** writes only what changed and asks nothing: a changed name through `workspaces.rename`, then a changed folder list through `workspaces.updateEnvironment(project.defaultEnvironmentId, resources)`, which takes the complete list with the main folder first. A folder the environment stores keeps its resource, and **Add folder** adds a `{ kind: 'dir', path }` resource; the dialog offers no choice of kind. Workspaces are told apart by id, so the dialog accepts a name another Workspace has; only a blank name is refused. A name that stays is not written. A save the Host refuses keeps the dialog open until the next edit and explains the refusal in the reader's language, chosen by the Host's failure code: a folder that is missing or is not a folder, a Workspace that no longer exists, or a general failure. Once a listed folder carries the **Unavailable** tag, the first of these sentences names the tagged folders. Under a list the reader may change, a line says that folder changes apply to every Session of the Workspace, existing Sessions from their next turn. The name field follows the Workspace's name until the first name edit, and the list follows the environment until the first folder edit, so a change made elsewhere while the dialog is open is shown and never written back; after an edit, a save writes the edited value.

The Host watches no folder, so the dialog asks. A reader who may call `workspace/checkResources`, which the Host decides on the `global` resource like the folder write, asks about the saved folders through `workspaces.checkResources` when the dialog opens, when the saved list changes, and when the window regains focus. After a save the Host refused for its folders, the dialog asks about the edited list, so a folder added in the dialog is marked too; before that save an added folder is not asked about. The tags follow `workspaces.unavailableDirectories`, and a reader without that access sees none.

A blank Session stays in the folder it was created in. When a save gives the Workspace another main folder while the New Session page shows that Workspace's blank Session, the page opens the Workspace's blank Session for the new main folder, under the preset listed for the Session it replaces. The main folder is read from the environment list, which the save updates before the Workspace row follows.

### Reordering and view options

Pinned Sessions lead ordinary Sessions in both grouped and flat views. **Last updated** sorts each partition strictly by the latest user prompt or steer time, newest first; pin time does not affect it. **Manual** uses the relative positions in one complete Session sequence, including hidden archives. Returning to Last updated discards the manual layout, and entering Manual again freezes the then-current chronological order. The browser defaults to Last updated and remembers the selected mode across reloads.

Pinning moves the Session to the front of its complete saved sequence without changing the selected mode. It leads the pinned partition in Manual but need not lead it in Last updated. Unpinning leaves the saved position unchanged. Dragging either a pinned or ordinary row edits that same complete sequence and selects Manual; hidden archived members are retained. Missing pinned members prepend in pin-array order. A fork started from this browser in Manual is saved directly above its source in each order that lists the source: its group or Ungrouped, and the flat list. An order that already saves the fork keeps its position. It does not inherit pin membership, so a fork of a pinned Session leads the ordinary rows instead. Other new ordinary Sessions, including forks from other clients, follow the supplementation rule below. Missing ordinary members append by recency with missing archives last; visible pins still lead ordinary rows. Supplementation stays in memory until a Session-order write records the complete result. Archive filtering alone changes neither saved positions nor account membership.

The selected blank **New Session** retains its provisional first slot and cannot be dragged; after its first prompt it becomes an ordinary draggable row, retaining that position in Manual or following its current timestamp in Last updated. A collapsed-group drag uses the target Session identity and keeps the source visible. Session display orders for real Workspaces, Ungrouped, and the flat list are browser-local; Workspace group drag order remains Host-durable.

Every non-blank, unarchived Session row in the tree and the single list also drags its Session id as `application/x-dsh-session`, whether or not it can be reordered. The drag allows `copy`, plus `move` while the row can be reordered. When a drop target outside the list accepts the copy, the pending reorder is discarded.

### Workspace hierarchy

Choose **Add workspace** and select a directory to register it and open a Session. **View options → Group by** defaults to **WorkSpace**, which lists Workspaces as sibling sections. Select **Workspace Tree** to nest each Workspace under its nearest registered ancestor, including Workspaces added later. Each Workspace keeps its own Sessions and row actions. Child Workspaces appear before the parent's own Sessions. Ancestors start expanded unless a saved collapsed state exists. A saved collapse also hides the current Session; ancestor folder icons stay highlighted when a descendant Workspace contains it. Row fills and hit targets span the same width at every level; only the contents indent. Workspace dragging reorders siblings; dropping on a descendant targets the nearest compatible ancestor, so an expanded parent can be moved past without collapsing it. Search-result navigation expands every ancestor. Grouping and expansion are saved in the current browser; switching modes preserves each Workspace's expansion preference, and the single-list view stays flat.

Hierarchy uses registered canonical paths only. It does not scan for projects or resolve symlink aliases. Nesting does not change Session working directories, logs, or Workspace membership. Deleting a parent Workspace leaves its child Workspaces registered and places them under their next registered ancestor, or at the root.

On devices without hover, expanded Workspace rows keep their menu and New Session controls visible, and archived search results keep the Unarchive control visible.

### Search

The search shortcut expands a closed sidebar, including a drawer that retains its wide content, before focusing the search field.

Collapsed search is one header action beside the view and add actions: activating it expands the field across the header and focuses the input immediately, including when the sidebar opens from the rail. Opening or closing search in the expanded sidebar animates header spacing and field expansion together over 180 ms, disabled for reduced motion. Expanding the sidebar from its rail places the header at its final geometry while preserving the content fade-in. Rail search prepares the open field before expanding the sidebar, so the first wide render already contains the expanded field. Search titles leave space before the Unarchive click target even when truncated. A non-blank query replaces either browsing mode with one flat result list — title, Workspace, and Session id matches from the shared [text search](../../util/text-search/README.md) appear immediately, best match first, while a Host search, debounced by 150 ms, streams ranked matches in titles, user prompts, assistant responses, thinking, and tool calls when the Host has a session search index. Each streamed batch appears as it arrives. Literal metadata matches lead: those whose two or more terms appear as an in-order phrase first, then those whose terms are all whole words, compared ignoring case, width, and diacritics. Host hits follow, then metadata matches whose terms appear only inside longer words, such as `missingDescription` for `missing script`, then fuzzy-only matches. A body hit shows its excerpt even when metadata also matches; the excerpt wraps to at most two lines, shows JSON escape sequences from tool arguments as the characters they stand for, and marks its matched words. Result titles drop a leading Markdown heading, quote, or list marker and keep every other character. Each query term is marked where it occurs in a result title or Workspace label, ignoring case; a content result whose Session title the list has not read yet shows the title the search index holds. When the Host has no content index, the sidebar keeps the local results and explains the limited scope only if no local results match. Collapsing the sidebar cancels the content stream and its retry timer; expanding it resumes the current query. The Host search follows the archived filter. The sidebar searches every Workspace. While indexing, the sidebar refreshes the current page after `searchRetryMs` (2 s by default), doubling the interval up to `searchRetryMaxMs` (30 s by default). Refreshes stop when indexing finishes, including when some logs are unreadable. A search with no hits says that no sessions match. Skeleton rows appear while search or indexing can add hits. Completed results have no status footer. `searchRetryMs` and `searchRetryMaxMs` are volatile Host `Config` fields synced to the browser; no refresh runs until the browser has received both. Each new query, archived filter, or change to the archived set the filter excludes or selects aborts the preceding stream and searches again; a failed content search keeps the matches already shown without an additional warning, and says that no sessions match when none are shown. The list starts with 20 rows. Scroll to the bottom or activate the trailing skeleton (More) to reveal another 20. When the cached rows run out, the sidebar requests up to 100 more hits, excluding previously delivered Sessions. Partial results stay visible during refresh. Choosing an unarchived result clears and collapses search, opens the Session, and scrolls its row into view in the configured browsing mode; grouped browsing also expands its Workspace and the full Session list when required. Archived results offer Unarchive; attempting to open one explains that restriction without clearing the query or navigating.

### Managing sessions

Session row actions appear on hover for devices that support hovering. Without hover, non-blank Sessions keep More visible alongside trailing status icons and pending-interaction labels; update times have no display entry. Pinned rows show Unpin before More with the same spacing as Workspace actions; rows without unpin permission retain the static pin marker. Pin and archive remain available in More. Workspace row actions appear only while expanded. An open row menu keeps its action strip visible on either device type.

The Copy Session ID item is in the identification group of a Session row's "..." menu. It closes the menu and copies the complete ID directly, without opening a dialog. Clipboard success or failure appears in the global toast; a failed copy can be retried from the menu. Copying does not retain the Session, load its history, or call the Host.

The Session row's Rename action opens a dialog prefilled with the row's display title; confirming an unchanged title is deliberately allowed — it pins the current automatic title against regeneration. Double-clicking a title also opens Rename; for an unarchived Session, the preceding clicks open its conversation. When the browser or desktop shell does not deliver the click that activates an unfocused window to the page, the next click does not open Rename. Rename uses a temporary `workspaceOperation` reference and awaits its initial history opening. The row's Fork action reads ordinary cold history normally. When the Host reports that source migration is required, an app-wide Toast offers to open that Session; the action only navigates and does not retry fork. A successful fork uses the source's last completed turn and increments the inherited persisted title through Session Controller without retaining the child, opening its history, or changing selection. Workspace Delete opens a confirmation that states the retention boundary; success removes the group while its Sessions remain under Ungrouped. Built-in menus use structured contributions; see [Session row actions](#session-row-actions).

Archive commits without a confirmation dialog for a quiet Session and retains the Session's account position. A Session with running work is the one case that asks first: the Host refuses the plain archive and names that work, and the sidebar opens a stop-and-archive dialog listing it by family — the turn in progress, running subagents, background jobs, scheduled reminders, each with its labels — with the restore path stated; confirming asks the Host to stop the work the way the stop button does and archives once the archive set is durable, while the stops settle in the background, and cancelling leaves the Session running and visible. View options control visibility through one explicit three-way choice: Hide archived (the default) hides archived Sessions, All conversations (show archived) includes them, and Archived only hides ordinary Sessions and drops Workspaces without an archived Session; in tree grouping, children of a dropped Workspace nest under the nearest shown ancestor. Visible archived rows are grayed and carry an accessible explanation that they cannot be opened until restored; Rename, Fork, and Unarchive remain available. A successful archive shows a notice with an undo action and — while archived rows are hidden — a "filter archived sessions" action that switches the filter to All conversations (show archived); a stop-and-archive shows the same notice under its own wording, and undo restores the Session without resuming the stopped work. Archiving or deleting the Session in the main view, or finding that the Host no longer stores it, opens the New Session page of the Workspace that lists it; the main view stays empty when no Workspace lists it. Unarchive removes the archive mark without restoring a pin or changing the saved position. An empty list shows a centered glyph-over-text placeholder; the Archived-only view names its own emptiness (No archived sessions yet) and adds a View other sessions text action that switches the filter back to Hide archived. Delete, the last item of the Session menu after Archive, shows in the error color and appears only while the Host's Session storage supports deletion and access allows `workspace/deleteSession`; subagent and side Sessions have no row, so this entry deletes ordinary Sessions only, and another plugin's menu raises the same confirmation and notices through `uiWorkspace.requestSessionDelete`, as the side conversation plugin does for a side conversation. It asks "Delete this session?", or "Delete this side conversation?" for a Session whose origin is `side`, which also states that the main conversation it came from is not affected, and closes as soon as Delete is pressed. Once the deletion is confirmed, this window hides the Session from the list, search, and recent views and moves a main view showing it to its Workspace's New Session page; after the deletion completes, its subagents and side conversations are hidden too, and other windows drop the Sessions as the Host removes them. Success, or a Session already deleted elsewhere, shows "Deleted" without undo; when the Session is still in use, or the deletion fails for another reason, a notice says so and the Session reappears in every window.

Session update times use the tertiary label color, including on archived rows. A Session title wider than its row is clipped with an ellipsis at rest. Hovering the row scrolls the title to its far edge — the incremented title of a fork, for example — and reveals it without the ellipsis; leaving the row returns the title to its start.

The keyboard reference exposes New Session, Search sessions, Add workspace, Rename session, Fork session, Archive session, and Toggle read/unread. Desktop defaults use the platform's primary modifier, with Mod+K for search; Windows and macOS Web use the [shortcut service’s platform defaults](../shortcuts/README.md); Linux Web leaves these commands unbound until configured. Button tooltips and Session row menus display the effective bindings. Clicking a menu item targets that row; pressing its shortcut targets the main Session. Desktop and Windows/macOS Web rename use Mod+Alt+G, leaving Mod+Shift+R to browser reload. The navigation drawer allows these commands; other dialogs follow the command’s modal restrictions. Rename requires a nonblank main Conversation with no other modal obscuring it; a retained Session behind another main panel is unavailable. Other Windows and macOS Desktop bindings also execute from terminal input and modal dialogs; other environments follow the command's region and modal restrictions. Search and rename requests belong to this package; input drafts remain in the browser. The directory picker rejects another open while selection or Workspace adoption is pending. Fork captures the retained main-view Session, for which navigation has requested history opening, and keeps automatic migration. It uses the row action's Host operation to select its last completed turn, without loading older Client history. Missing or blank Sessions are unavailable; the Host rejects a source with no completed turn. A rejected shortcut fork preserves the current selection, displays a localized notification, and can be retried; unexpected failures also retain diagnostic logging. Its notification shares the frame-wide Workspace notice channel: only the latest notice remains visible, and removing the browsing region does not dismiss it.

Toggle read/unread uses Command+Shift+U on macOS and Control+Shift+U on Windows in both Desktop and Web. Linux leaves it unbound for customization. It targets the nonblank main Conversation, requires synchronized reading state and permission, and does not run behind another main panel or a modal. Menu actions target their own row. Successful and stale reading changes remain silent; only a failed write raises a toast.

### Pending interactions

Session rows render the runtime's live `pendingInteraction` classification: approvals report **Waiting for approval**, plan reviews report **Plan awaiting review**, and ordinary questions report **Waiting for answer**. While an interaction is pending, the row uses the shared warning dot and replaces its trailing update time with **Approval**, **Plan review**, or **Answer**; the full status and relative time remain in hover details. Pending interaction takes precedence over the shared ongoing loader, which takes precedence over unread reminders. A failed turn uses a red reminder; other ended turns, including cancellation, use green. Opening the Session or marking it read clears either reminder. Marking a Session unread preserves its title weight and any pending-interaction dot. Idle remains dot-free in the row and uses the shared idle dot in its hover details. The leading seat renders only while the row's primary status is idle — no pending interaction, no own or descendant activity, and no unviewed completion — so an occupant there never appears beside the row's own status dot. An archived row keeps that cell blank: it shows neither a status dot nor the seat, and its live status appears on the hover card only.

### Active Schedule markers

Grouped and flat Session rows show a clock mark when the Session has active scheduled tasks. It is an occupant of the row's `sidebar.session.row.leading` seat, so it renders only on a row whose primary status is idle and never beside the row's own status dot; an archived row keeps that cell blank, and a search result has no leading seat and shows no mark. It is not a button, has no tab stop, and a press on its area does not open the row. The mark's own read and the meaning of its active-task condition belong to [ui-schedule](../ui-schedule/README.md).

Workspace headers share one `workspace` context-menu target, declared by this package, between right-click and the ellipsis. **Edit workspace…** (action id `workspace.edit`, offered with `workspace/rename` access) opens the [Edit workspace dialog](#workspace-folders) and Delete opens its confirmation dialog; both recheck access before opening, and Delete also rechecks that the Workspace exists. Native directory reveal is contributed by [ui-open-in-app](../ui-open-in-app/README.md). The menu remains available for native and plugin actions when mutation permissions are absent. Opening it changes neither expansion nor Session selection.

Session rows share their existing action contributions between right-click and the ellipsis trigger through [ui-context-menu](../ui-context-menu/README.md). The captured Session stays the target without changing selection; `sidebar.workspaces.session.menu.item` remains the component extension position. The shipped groups are Pin, Rename, Fork; Copy session ID and the optional native directory reveal; then Archive and Delete, with separators before Copy session ID and Archive. The Session Header's More menu also offers Copy session ID after the export actions; both entries copy the same id and show the same feedback.

-----

`ctx.uiWorkspace.openSession(target)` synchronously replaces the owned `mainView` reference and returns the main area to Conversation without waiting for `reference.ready`, so history loading renders inside the selected Session view. The target may be a known Session id or a durable direct-parent subagent address; an explicit address does not require a preloaded parent catalog. `openWorkspace(id, beforeOpen?, options?)` opens a Workspace blank only if no later navigation has superseded the request; New Session opens the same blank as Workspace reopening, so it returns to that blank's unsent draft. `editProject(workspaceId)` opens the [Edit workspace dialog](#workspace-folders) of one Workspace for another plugin; a Workspace the current Peer may not rename opens nothing. `forkSession(id, onCreated?, options?)` creates the child without navigating or superseding a pending navigation; `allowMigration` carries the caller's migration permission, and `atSeq` selects an exact inclusive cut. The optional synchronous preparation callback runs after the target is retained and only for a current Workspace request, so superseded requests do not move composer drafts. Navigation or owner disposal suppresses the late UI commit, not the underlying Session creation.

The `mainView` reference retains the `conversation` facet. When the main view leaves a non-blank, unarchived Session, navigation first retains it as a `recentViews` reference without facets, so its history stays loaded and returning to it needs no history request, while Conversation assembly stops until it is shown again. A recent view that is running, awaits the user, or has an unread completion is always kept and does not count; up to `recentViewLimit` other recent views, 10 by default, are kept besides the main-view Session. `recentViewLimit` is a volatile field of the plugin's Host `Config`, set in its `cordis.yml` row and synced to the browser through [Client Modules](../modules/README.md#synced-plugin-configuration); a change takes effect without a page reload, releasing or keeping recent views by the new limit, and Sessions already released do not return. Until the browser receives a value, every counted recent view is kept. Beyond that the least recently left unpinned recent view is released first, then the least recently left pinned one; a released recent view returns only when the main view leaves that Session again. Returning a Session to the main view, removing, archiving, or deleting it, or disposing the plugin releases its recent view.

Session and Workspace rows derive their affordances from the browser root's access Hooks: `useWorkspaceAccess` gates a Workspace's create, edit (`workspace/rename`), delete, and reorder verbs, and `useSessionAccess` gates a Session row's rename, fork, reorder drag, pin, archive, and unarchive verbs plus the search result's restore control. A refused verb is not rendered, while every Host request remains authoritative. The Edit workspace dialog reads `useRemoteAccess` for `workspace/updateEnvironment`, which names no Workspace. The Ungrouped header offers no New Session, because it has no backing Workspace to start one in. Startup restoration retains its main reference without changing the selected panel or cancelling a later navigation. Archiving or deleting the main Session releases its reference and clears the main selection. Selection failure leaves a global panel visible. While the main view shows a subagent Session, its nearest listed non-subagent ancestor row appears selected. Session rows read `usePanelInfo` to suppress their selected appearance while a global panel is active; search and directory-picker focus alone do not leave that panel.

Navigation and startup restoration obtain the selected Session's projections from its `follow`; neither issues a separate projection refresh for that Session or its parent, except that restoring a saved blank first reloads that Session's projections, because listed values are cached hints that can lag its log after an unclean Host exit.

New Session, Workspace reopening, and explicit draft preparation name the first eligible blank in catalog order. A blank is eligible only when it was created in the Workspace's main folder: the first folder of its environment as the environment list holds it, or the Workspace row's path while that list does not hold the environment. A request that names a preset skips a blank whose listed preset is a different one, so a preset flow such as the plugin creation entry does not take over another preset's draft; a request without a preset may name any eligible blank, which the Host switches to its default. A reused blank may keep the preset composition it was created with. Startup restoration names the saved blank when it was created in that folder; any other saved blank gives way to the blank a Workspace reopening names. The Host reuses the named blank under the requested preset, or under its default when the request names none, and creates another Session when the blank has started, left the Workspace, or is held by another writer; navigation opens the returned Session without trying other blanks. `startSession` with draft options, `openWorkspace`, and `connectWorkspace` accept `{ agentPreset }` for a flow that knows its preset before it starts, such as the plugin creation entry; a connection joins the latest in-flight connection to its Workspace only when both request the same preset, so the latest request always reaches the Host. Startup restoration passes the preset the saved blank's log recorded, so the draft keeps that preset; when the Host reports the preset as missing (`agent-preset/not-found`) or failing to activate (`agent-preset/invalid`), restoration asks again without a preset and the draft continues under the Host default. Other failures abort the request: an explicit New Session or hero Workspace pick shows the failure as a transient notice quoting the Host's code and message (for example a preset that fails to mount) or, for a failure that is not a Host refusal, that failure's own message; a request a later navigation or owner disposal superseded raises no notice, and startup restoration reports only to the console. Released blanks retain their slash-command state when reused. Later navigation cancels a pending startup selection and prevents failed restoration from retrying on later catalog updates.

Once both Workspace and Session startup baselines are ready, an empty installation calls `workspaces.initializeDefault` and creates or reuses its blank Session. The composer becomes editable when that Session is selected; no message is submitted automatically. Later navigation or owner disposal prevents startup from selecting its result. Ineligible first use leaves the folder picker available without an error. Default Workspace creation failure shows a transient notice directing the user to Choose workspace, and is not retried until the next startup. Session creation failures use the ordinary restoration error handling. The registered Workspace remains available if Session creation or later submission fails.

The first-use directory name and its stored title are fixed, so neither follows the reader's language: `workspaces.initializeDefault` carries no names, and one installation keeps one on-disk path and one stored title across language switches. A Workspace still carrying that automatic title is labeled with the localized default name wherever this package shows it — sidebar rows and their hover card, search result meta, the hero picker menu, and the Edit workspace and delete dialogs — through the controller's `workspaceDisplayTitle`. The Edit workspace dialog is seeded with the label on screen and saves a title only when the field differs from both that label and the stored title, so saving the untouched name of such a Workspace writes no title and the row keeps following the language. The dialog accepts a title that another Workspace holds.

The package injects the Client `remoteAccess` service and provides the root standard Hook `useWorkspaceAccess(workspaceId, action)`, which answers whether the current Peer may call `action` on one Workspace resource, and `ctx.uiWorkspace.whenAccess(workspaceId, action, callback)`, which keeps the callback's effects installed while that answer is true, with the semantics of `ctx.remoteAccess.whenAccess`; snapshot semantics belong to [`dsh-api-remote-access`](../../api/remote-access/README.md#client-face).

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package is one composition: both target slots are declared by other plugins, so `apply` uses `slots.inject()` to register for each declaration lifetime and re-register after a declaring slot is restored.

The browser entry declares three root-scoped `list` child seats on each Session row: `sidebar.session.row.leading`, `sidebar.session.row.trailing`, and `sidebar.session.row.hover`. All receive only `sessionId`, which occupants use to address their own data without creating a Session binding. A Session-scoped seat would activate and retain every listed Session.

The leading seat occupies the status cell only while the row's primary status is idle and leaves archived rows blank. The trailing seat accepts non-interactive icons in ascending `order`, after the time label and before the pin marker. Blank rows omit the trailing seat; an empty seat adds no spacing. The hover seat mounts only while the row's hover card is open.

On hover-capable devices, hovering a Session row, giving keyboard focus to the row or its actions, or opening its menu replaces the time, trailing icons, and pin marker with action buttons. A pointer click does not keep the buttons visible after the pointer leaves. Built-in Session and Workspace row action buttons use 24px click targets with compensated margins that retain their compact layout footprint and icon positions. Both row types render the shared `contextMenu.button` Factory with a captured target, a localized label, and `size: 'row'`, which gives the menu trigger the same row geometry. The browser passes its standard `renderFactorySlot` through grouped and flat lists, while each row passes one opener id to its gesture trigger and its button and keeps its action strip visible and suppresses its hover card only while `ctx.contextMenus.opener` holds that id; a menu for the same Session or Workspace opened from another surface leaves the row unchanged.

Session rows accept Tab focus and open with unmodified Enter or Space; Tab also reaches their action buttons, while modified keys remain available to global shortcuts.

Client callers can pass `prompt`, `whenDraftExists`, and `clearPreviousDraft` in the second argument to `uiWorkspace.startSession`. A prompt is plain text; structured drafts are handled internally during restoration and Workspace transfer. An empty draft adopts the prompt. When the target already has text or attachments, `whenDraftExists: 'keep'` (the default) preserves them, `'replace'` replaces only the target Session's text and inline references with the prompt or clears them without one, and `'append'` adds the prompt as new paragraphs after the existing text; attachments stay in every case. `clearPreviousDraft: true` acts as `'replace'` only when `whenDraftExists` is omitted. Option values are captured before asynchronous creation and applied to the exact retained binding before navigation commits. Superseded navigation does not write content; a submission-blocked input refuses preparation and keeps the previous selection. Calls with or without options open the blank Session chosen as described above, so New Session returns to its unsent draft. [ui-conversation](../ui-conversation/README.md) describes the input owner's draft persistence and restoration flow.

### The directory-flow hole

Each registration declares a **directory-flow child hole** (`single` kind: `conversation.hero.workspace.directoryFlow` / `sidebar.workspaces.directoryFlow`), the `workspace.picker` Factory declares `workspace.picker.directoryFlow`, and the Edit workspace dialog entry declares `workspace.dialogs.directoryFlow`; the composed picker package's client half fills all four with its picking interaction — the `-native` backend's renderless OS-chooser driver, an in-app browsing dialog under a `-browse` composition. The flat **Add workspace...** action and the dialog's **Add folder** render only while their surface's hole is occupied; an empty hole means the composition has no picking affordance. The sidebar Add workspace action preserves an existing blank Session and its draft. This package owns the trigger and the adoption: the occupant reports one picked path per open through the hole's owner conversation (`open`/`busy`/`onPicked`/`onCancel`/`onError`), and the owner adopts it through the object layer, selecting the committed Workspace only after its list projection has refreshed. When the Host withholds a directory as `workspace/installation-directory`, because it lies inside the installation directory that an application update replaces, the owner shows a dialog of its own instead of the folder-error dialog: **Add anyway** repeats the request with `acceptInstallationDirectory`, **Choose again** reopens the flow, and closing the dialog adds nothing. The adoption stays busy until the person answers. The dialog's hole instead adds the picked path to the folder list being edited.

The Edit workspace dialog is the `shell.overlay` entry `workspace.edit-project`, which answers one request at a time; a later request replaces an open dialog. The Workspace row menu and `ctx.uiWorkspace.editProject` set that request. The entry reads the environments from `ctx.workspaces.environments` through its own injected hook, not through a root standard Hook. A folder picked through **Add folder** is first put to the Host with `insideInstallationDirectory`. For one inside the Host's installation directory the dialog shows the installation-directory dialog before the folder joins the list: **Add anyway** lists it, and the save then sets `acceptInstallationDirectory`; **Choose again** reopens the picker; closing the dialog lists nothing. A reader who may not call `workspace/checkResources` is asked when the Host refuses the save instead, with **Cancel** in place of **Choose again**.

### Header actions

The wide sidebar's header renders the root-scoped `sidebar.workspaces.header.action` list immediately after its **Add workspace** button. The list exists so an experimental package can offer its own way to add a workspace without this package learning about it; it is no promise of a shipped control, and no package of the release currently registers an entry, so the header is the one it is without the list. It is for a package that adds workspaces by another route than this machine's directory flow, such as a folder on another machine. An entry owns its control and every dialog it opens. It renders one button and nothing else in the header: the shared `Button` holding a 16px icon, with an `aria-label`, inside the shared `Tooltip` below it. The header gives the button the size, color, hover fill, and focus ring of its own buttons. Its owner props, `WorkspaceHeaderActionOwnerProps`, are `busy` and `addWorkspace(path)`. `busy` is true while the header's directory flow is open or a directory is being adopted, and the entry disables its button meanwhile. `addWorkspace` adds a workspace for an existing directory of this machine as the header does for a picked one: the Workspace is created, or found when the directory already is one, a new Session opens in it, an existing blank Session and its draft are preserved, and the header is busy until the Host answers. One interaction adds a workspace at a time, so a call is refused while the header's directory flow is open or a directory is being adopted. The promise resolves to true once the Workspace was added and its Session requested. For a directory inside the Host's installation directory the header first shows its installation-directory dialog, with **Cancel** in place of **Choose again**, and the promise settles once the person answers. It resolves to false in three cases: the person declined that dialog; the Host refused the directory, which the folder-error dialog shows without **Choose again**; or the call was refused and changed nothing, because another interaction is in progress or the sidebar's browsing region is not rendered. It never rejects. The header renders the list in an element of its own only while an entry is registered, so a composition without one keeps the header's markup, and while no entry renders content the header is laid out as it is without the list. The expanded search hides the actions with the header's own buttons, and the collapsed rail renders none. The list does not depend on the directory flow: an entry also shows in a composition whose flow is the operating system's chooser, or that has no flow.

### The reusable Workspace picker

Another plugin renders the hero's Workspace picker through the root-scoped `workspace.picker` Component Factory instead of importing this package's component. Its caller input, the type `WorkspacePickerInput` from `ui-workspace/client`, is the hero's owner props: `open`, `anchorRef`, `selectedId`, `onPick`, and `onClose`. The caller owns the anchor control, the open state, and what a pick means, and closes the menu in `onPick`. An occurrence lists the existing Workspaces and, while a directory-picker package occupies `workspace.picker.directoryFlow`, **Add workspace...**, which runs that flow, calls `workspaces.create({ path })`, and passes the new Workspace id to `onPick`; adoption failures stay in this package's folder-error dialog. The definition and its hole are registered directly in `apply`, because they depend on no other declaration, and leave with this plugin.

A caller needs only the standard `renderFactorySlot` prop that every registered component receives and the type-only `ui-workspace/client` import that loads the Factory declaration; its own registration declares nothing for the call. Without ui-workspace the call renders its optional `fallback`. The menu portals to the document body and positions against `anchorRef`, above a primitives `Modal`, so an occurrence may render inside the caller's dialog.

```tsx
import { useRef, useState } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

function WorkspaceField({ label, renderFactorySlot }: PropsRenderFactories & { label: string }) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<WorkspaceId | undefined>(undefined)
  return (
    <>
      <button ref={anchorRef} type="button" onClick={() => { setOpen(value => !value) }}>{label}</button>
      {renderFactorySlot('workspace.picker', {
        open,
        anchorRef,
        selectedId: workspaceId,
        onPick: (picked) => {
          setOpen(false)
          setWorkspaceId(picked)
        },
        onClose: () => { setOpen(false) },
      })}
    </>
  )
}
```

### Session row actions

Built-in Session menu actions register structured contributions through `ctx.contextMenus`: pin (100), rename (200), read/unread (250), fork (300), copy ID (450), archive (600), and delete (700). Native directory reveal belongs to ui-open-in-app (500). Rename, read/unread, fork, and archive associate existing command IDs for live shortcut display; clicks retain their captured Session and invoke the existing business callback. Pin and archive also retain their hover-button Slot entries.

The legacy `sidebar.workspaces.session.menu.item` Slot remains for external React entries. It receives `sessionId`, `displayTitle`, and `useMenuOpenState` for dismissal. Legacy entries retain their own order and render together before Archive; their priority no longer replaces built-in data actions. New contributions use the [menu service](../ui-context-menu/README.md). Built-in visibility tracks permissions and pin/archive membership while open; the reading action also tracks reminders and synchronization readiness. Dialogs and notices remain frame-wide overlays.

The existing notice overlay dispatches `workspace.toast` by notice kind. Keyed registrations inject localized display mappings and their own actions; only archive notices subscribe to the viewing filter. They render the package-local `workspace.toast.content` Factory, which reuses the Toast primitive once for all presentations. The existing notice state, display sequence, latest-notice replacement, and dismissal remain shared; locale or filter changes do not restart the same notice's timer.

#### Packaged client plugin

Declare `ui-workspace`, `ui-slots`, `ui-renderer`, `client-locale`, and `ui-primitives` as browser/type development dependencies according to the Client dependency policy. The type-only `ui-workspace/client` import loads this package's `SlotMap` declaration; without it, an independently compiled plugin does not know the slot keys. Keep the Component at module scope and own visible copy in the contributing package's locale namespace.

```tsx
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  InjectFace, LocaleDictOf, PropsLocale, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { exportSession } from './export-session.ts'

const NS = 'acme.sessionActions'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'acme.sessionActions': 'export'
  }
}

const en: LocaleDictOf<typeof NS> = { export: 'Export {title}' }
const zh: LocaleDictOf<typeof NS> = { export: '导出 {title}' }

interface ExportRowInjected {
  exportSession: (sessionId: SessionId) => void
}

type ExportRowProps =
  PropsRuntime<'sidebar.workspaces.session.menu.item'>
  & PropsLocale<typeof NS>
  & InjectFace<ExportRowInjected>

function ExportRow({ sessionId, displayTitle, useMenuOpenState, exportSession, t }: ExportRowProps) {
  const [, setMenuOpen] = useMenuOpenState()
  return (
    <MenuItemButton separatorBefore onSelect={() => { setMenuOpen(false); exportSession(sessionId) }}>
      {t('export', { title: displayTitle })}
    </MenuItemButton>
  )
}

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'acme-session-actions: dictionaries')

  // Order 500 places the row after the shipped Archive (400); `separatorBefore` opens the plugin group.
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
    name: 'sidebar.workspaces.session.menu.item',
    id: 'acme.export-session',
    order: 500,
    locale: NS,
    inject: (): ExportRowInjected => ({ exportSession }),
  }, ExportRow))
}
```

`ctx.slots.inject()` is required even if the owner is normally present: it waits for the declaration, removes the contribution when that declaration collapses, and registers it again after restoration. The registration's `inject` factory may close over the plugin's declared Cordis services; the Component receives only the projected data and callbacks. A hover button registers into `sidebar.workspaces.session.row.action` the same way and renders one icon button.

#### Dynamic client package

A dynamically loaded browser half follows the same component contract; which modules it can reach depends on its lane. A Module Loader package (`factory(require)`, as in the real Loader/Web fixture) gets `@deepseek-ai/dsh-client-ui-primitives` as an implicit baseline external: resolve `MenuItemButton` through the loader's `require`, do not list the primitive as a runtime dependency or bundle another copy, and declare a development dependency only when source compilation needs its types. A `cordis-client-runner` closure (the audience of the generated Client Slot catalog) cannot import anything: it renders its own `role="menuitem"` `<button>` with `React.createElement`, styles it through `styles.insert`, and dismisses the menu through the same `useMenuOpenState` hook, as the catalog's example shows.

### View state

Workspace and Session rows are 32px high and share a 16px leading cell and 6px label gap, with 8px trailing padding. Grouped Session rows, flat lists, and search results use 2px row gaps; Workspace groups retain 4px gaps. Action centers are 28px apart, leaving 4px between their 24px targets. Built-in row action glyphs are 14px, with 14px between their SVG boxes. The time label has a -1px end margin, and the Workspace heading label has a -1px left offset. The expanded sidebar toolbar gives its collapsed search, view, and add controls a separate 1px trailing inset; the heading label and expanded search retain their own alignment. Session insertion markers compensate for the transparent side borders without moving row content. Session titles leave 12px before the resting timestamp and 14px between the title area and the first action SVG box.

Once the Workspace baseline is ready, browser-persisted expansion and Session-order records retain only current Workspace ids plus Ungrouped and the flat-list account. `WorkspaceView.sessionIds` supplies real-Workspace membership, not Session display order. View actions receive complete account orders, never filtered rows. A new member without a Session summary waits for that summary, while a saved position survives a temporarily missing summary. Archive visibility is applied only when deriving rows. Pin and drag writes save complete orders; ordinary derivation does not write them. The selected blank Session remains an explicit position write, including during Workspace reconnection, when other saved members are retained until the baseline establishes membership. Ordering remains mounted while the sidebar is a rail or search replaces its body. Last updated derives from current summaries without reading saved positions; equal timestamps use Session ids as a stable tie-break.

The sidebar hides durable summaries with `origin: 'subagent'` or `origin: 'side'`. When the main view shows such a Session, the selected row is its nearest listed ancestor, reached through `parentId` across subagent creators and side sources. A visible ordinary row shows the shared ongoing loader from running direct children in its loaded parent catalog, never from summary lineage. Child activity uses the latest UI status, falling back to the Session summary until that status is known.

Row motion belongs to [AnimatedRows](../ui-primitives/src/client/AnimatedRows.tsx). It measures keyed rows before and after React commits that change their membership or order, and uses native movement and opacity animations. Removed rows fade as inert copies in a clipped overlay beside the list; they do not delay React unmounting or extend the scroll range. Initial loading, drag commits, overflow expansion, and view-option changes settle immediately. The animator has no layout observers or polling and does not measure content-only updates or scrolling.

Native Workspace and Session drags use an inert offscreen copy for their preview, with the row's dimensions and indentation over the themed sidebar fill. The rows explicitly request `--dsh-sidebar-row-padding`, `--dsh-sidebar-label-gap`, and `--dsh-sidebar-paint-inset`; the preview copies their computed values, while the computed leading padding preserves Workspace tree indentation. [useRowDragPreview](../ui-primitives/src/client/useRowDragPreview.ts) removes the copy on drag end, replacement, or row unmount. The preview does not change the source row's background or drag-and-drop handlers. If the browser rejects a custom drag image, the copy is removed and native dragging continues.

While expanded, the workspace browser is at most one sidebar viewport tall (`100cqh`), and exactly that tall while search is expanded. The toolbar stays in normal flow above the list area, which is the section's own vertical scroller, so rows end at the toolbar's bottom edge instead of passing under the transparent toolbar. The toolbar stays 36px high while the centered search field expands to 32px and matches the New Session button's width. Opening search focuses the input without scrolling. Short or empty search results keep the toolbar in place because the expanded search holds the full section height. While expanded, the list area binds itself through `useSectionScroller().bindScrollerRef`, so the sidebar continues wheel scrolling over its viewport into the list. While the sidebar viewport can still scroll down, a scroll-state container query stops the list from taking native scrolling. The list area fades its thumb when the sidebar marks the bound scroller with `data-sidebar-scrollbar-quiet`. The list area reaches 2px from the sidebar edge for its scrollbar and pads rows back to the sidebar's inline padding.

The workspace browser requires the `sidebar.workspaces` contract that ui-sidebar supplies: the slot-level `useSectionScroller` hook, a nearest size-container ancestor whose height is the sidebar viewport's height for `100cqh`, and the sidebar viewport as the nearest scroll-state container. Do not interpose a nearer size or scroll-state container. Overlays the browser renders inside the sidebar viewport must use portals, because that size container is the containing block for `position: fixed` descendants. The toolbar carries `data-sidebar-workspace-header` and the list area `data-sidebar-list-area`, stable markers for tests and integrations. The current layout invariant is a 36px toolbar with zero normal-flow gap.

### Hover cards

Workspace and Session hover cards copy the value their row clips: activating a Workspace card writes its full directory path, while activating a non-blank Session card writes its full display title. A provisional blank New Session card remains read-only because its localized label is a placeholder rather than session content. A Session card, including a blank New Session card, shows its working directory below the title, abbreviating a POSIX home prefix as `~`, and omits that line when the Host reports no directory or an empty one. A Session card also renders its `sidebar.session.row.hover` seat between the relative time and the trailing status lines whenever the card is open, independent of the row's own state. The first Workspace or Session card in a physical list waits 800ms; after a card is displayed, moving to another Workspace or Session in the same list replaces it immediately. The list and its active portaled card form one pointer interaction: entering the card to read or copy preserves immediate handoff to a neighboring Workspace or Session. After the pointer leaves both, the shared dwell resets when the active card closes through its existing pointer-grace and close lifecycle, with no separate group timer. Leaving a list with no active card resets the dwell immediately. Small action tooltips coexist with the right-side hover card; pin, archive, Workspace new-session, and search-result unarchive tooltips use portals to stay above it. Hovering actions, including More, preserves the card; opening the More menu or starting a Session drag dismisses it. A search result shows the same Session hover card as its list row, including the `sidebar.session.row.hover` seat; an untitled result copies nothing.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the sidebar host, the hero surface, and the picking backends.

- [ui-sidebar](../ui-sidebar/README.md) — the sidebar shell hosting the `sidebar.workspaces` hole.
- [ui-conversation](../ui-conversation/README.md) — the chat surface hosting the Session Intent hero's picker hole.
- [directory-picker-native](../../host/directory-picker-native/README.md) — the OS-chooser backend filling the directory-flow hole.
- [Workspace Controller](../../api/workspace-controller/README.md) — the Host mutations and framework-neutral Client projection that own Workspaces, membership, and Workspace group order.

-----

The client `workspace/archive-notice` waterfall supplies localized follow-up text and tone for the existing archive notice. `workspace/archive-followup-failed` replaces that notice after an admitted background operation fails, and `workspace/archive-followup-settled` returns to the plain notice when an announced follow-up ended without acting; both preserve undo and the archive filter action. Archive all sessions shows only its count and then emits `workspace/sessions-archived` with the archived ids; a listener reports per-Session follow-up failures through `workspace/archive-followup-failed`.

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits cover search, navigation, archival, fork placement, Workspace folders, and folder selection.

- **No fuzzy content search or event deep links** — the content backend matches every term as a case-folded substring and quoted words as one phrase, and selecting a result opens the Session rather than the matching event.
- **A new Session can appear under Ungrouped briefly** — the Host announces a Session it creates in a Workspace before the Workspace membership change, and the two streams reach the Client in either order, so a fork or new Session can show under Ungrouped until its membership arrives. A fork row can likewise appear at the end of its group before this browser saves its position.
- **Session deletion has no undo** — a deleted Session cannot be restored. Browser-persisted view records keep the ids of deleted Sessions; they are never read again because ids are not reused. Workspace registration deletion does not delete Sessions.
- **Pending user interaction is not aggregated into collapsed groups** — a waiting row inside a collapsed group lights no group-header indicator and becomes visible only after that group is expanded.
- **Tree keyboard navigation is incomplete** — Workspace and search-result rows do not accept Tab focus, and the browser tree does not implement arrow-key navigation.
- **Only the working folder is browsable** — the file tree, `@` file references, turn changes, and the Git panel show the Session's working folder only; the [Session panel](../ui-session-panel/README.md) names the folder the Session was created in and lists the Workspace's other folders behind it, without their contents.
- **A Workspace's folders are on the Host machine** — the Edit workspace dialog adds no folder of another machine.
- **Folder availability is asked, not watched** — an **Unavailable** tag reflects the Host's latest answer; a folder deleted or put back while the dialog stays in front keeps its state until the window regains focus or a save is refused.
- **A New Session page that moves to another main folder starts an empty draft** — text typed on the page before the save stays with the blank Session of the previous main folder, which the sidebar hides; it returns when that folder is the main folder again.
- **Native folder selection depends on the local Host carrier** — under the `-native` composition, in-process or remote browser deployments cannot open a local operating-system dialog; remote-capable picking is the `-browse` composition's in-app flow.
- **Header actions have no collapsed form** — the collapsed sidebar shows the **Add workspace** button alone, so an action a package registered for the header is reachable only in the wide sidebar.
- **The sidebar header has room for one action** — beside one action the section's label keeps the 45% of the header it is limited to. Each further action takes 32px from the label, which shortens to an ellipsis: at the narrowest sidebar, 264px, the label keeps 76px beside two actions, 44px beside three, and 12px beside four, and a fifth action does not fit the header.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
