---
description: "The /side command forks the conversation at its latest event into a side conversation in the right Sidebar, as an optional experimental plugin."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-sidechat

English | [中文](README.zh.md)

## Summary

Add the **/side** command, a **Side conversation** card on the right-Sidebar Start page, a **Side conversation** action on the floating text-selection pill, and the `sidechat.new` shortcut (`⌥ ⌘ S` on macOS, `Ctrl + Alt + S` on Windows). Each forks the conversation at its latest event through `sidechat.fork` and opens the child as a right-Sidebar tab beside the active conversation, with the Chat view, composer and message actions. The child records `origin: 'side'` and its source Session, so the left sidebar omits it and the source's Session panel lists it. Default profiles do not install this plugin.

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

Add the plugin to an initialized Web profile:

```sh
dsh plugin --profile web add @deepseek-ai/dsh-client-ui-sidechat
```

The [patch](cordis.patch.yml) adds the `ui-sidechat` row after the Web layers; it has no configuration. Remove it with `dsh plugin --profile web remove @deepseek-ai/dsh-client-ui-sidechat`; created Sessions remain available through ordinary history.

**/side** appears in the composer's command menu and is always consumed as a command, so a typed `/side` never reaches the model as a message; selecting message text in a main conversation appends a **Side conversation** button after **Quote text** in the floating selection pill that forks a new side conversation with the selected text pre-inserted as a quote block in its composer draft; the right-Sidebar Start page also offers a **Side conversation** card after Browser that replaces the Start tab with the new child tab, and the `sidechat.new` shortcut (`⌥ ⌘ S` on macOS, `Ctrl + Alt + S` on Windows) forks the on-screen conversation from page, editable, or terminal focus (replacing a focused Start tab or opening in the targeted docked pane while it remains open). Each launch forks through the plugin's `sidechat.fork` Remote, which cuts at the last event the Host observes: a running Turn is inherited through its completed steps and closed in the child with the fork's synthetic results, input queued in the source is canceled in the child, the source's todo list and goal are cleared there so the side tab starts without an inherited task list or GoalBar, and the child leaves the source's plan mode. The Host refuses a conversation without a started Turn, such as a blank Session, which the plugin reports as having no started turn. A subagent conversation reports that it cannot start a side conversation: its child would inherit the delegated approval policy and preset without the delegation itself. A side conversation reports the same: side conversations do not nest, so a side conversation's source is the main conversation that lists it, the selection pill omits **Side conversation** inside subagent and side conversations, and the Host refuses both sources as well. Each launch creates its own side conversation. The side conversation opens as a tab in the right Sidebar of the conversation on screen. **Branch into a new conversation** keeps its existing behavior and navigates the main area to the child.

The side tab shows the child's live title with the conversation glyph, the same Session reference icon the composer uses, and renders the Chat view with its composer and message actions, like the subagent Sidebar chat; it has no Session header or view switch. The tab opens at the divider, and while the first page reaches past the marker the inherited rows stay hidden. A side conversation whose own messages exceed the loaded page keeps **Load earlier**, and paging back past the divider shows the inherited rows. While the tab is open, the same child opened in the main area is folded too. When a side conversation is created, the Host assigns a localized default initial title (`Side conversation` for the first side conversation of that source, then `Side conversation (1)`, `Side conversation (2)`, …) scoped to that source's side conversations. Closing the tab closes only this window's tab; the Session and its history remain stored, but the left sidebar does not list them. Saved tabs reopen after reload; a tab whose Session can no longer be retained shows a failure message in place.

The source conversation's Session panel lists its side conversations in the **Side conversations** section, after Subagents, like the Subagents section lists subagents, and the plugin registers the `sidechat` source on [`sessionActivities`](../../client/ui-session-panel/README.md#session-island) under the same section id so running side conversations show their conversation glyph and count in the Header Session island in the reader's section order (both the default order and any user-reordered section order). Each row shows the child's live title after a warning dot while the side conversation waits for approval, a plan review, or an answer, the spinner while it runs, and the conversation glyph otherwise; conversations that run or wait come first, then the most recently updated. Unread completions are not marked, since reading a side conversation in its tab does not acknowledge them. The list shows five rows and then a control that shows the rest, once that holds back two rows or more; hovering a row shows its full title and its status. Pressing a row opens the side conversation as a tab in the right Sidebar, or reveals its open tab, and closes the panel's overlay, so a closed tab can be reopened from there. A row's More button, shown while the pointer is over the row or the row holds focus, and a context-menu gesture on the row open the plugin's `sidechat` menu with Rename, Copy session ID, and Archive, without shortcut hints since the shortcuts act on the main conversation. Archiving closes any open side tab for the child and removes the row, the archive notice offers Undo (which restores and reopens closed tabs) without a sidebar filter action, and a running side conversation asks first whether to stop its work. The section hides while the conversation has no unarchived side conversation; side conversations created before the source was recorded never appear there.

A failed creation shows a transient notice at the top of the window; the source conversation stays unchanged.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/index.ts`](src/index.ts) is the Host half, the `sidechat` Remote service. Its `fork` ([`src/fork.ts`](src/fork.ts)) copies the Session Controller's fork with side semantics: it serializes forks per source Session, observes the source through `sessionQuery`, refuses a subagent or side source, cuts at the last stored event once a `turn/start` exists (the closers a cold read appends in memory stay out of the inherited prefix), builds the fork seed, resolves the source's Workspace, assigns a uniform initial title (`titlePrefix` for the first side conversation, `${titlePrefix} (n)` thereafter) from the count of the source's own recorded and resident side conversations, composes the Agent preset, and creates the child with live `agentDefaultModel` getters (`provider`, `model`, `reasoningEffort`), `origin: 'side'`, and the source as `parentSession`; the child's setup clears its inbox and writes that initial title through `sessionTitle.rename` before mounting the preset so the `agent/created` injections that follow are kept, then checks the mounted `todos`, `plan`, and `goal` projections (plus any unfinished `todo/write` an earlier turn left) to append an empty `todo/write`, an inactive `plan/mode`, or a `clear` `goal/change` only when inherited history left one in effect, while a failed setup rolls the creation back. [`src/policy.ts`](src/policy.ts) registers the `sidechat:policy` system-prompt section right after `PLAN_POLICY`: it contributes the side-conversation read-only guidance while `session.header.origin === 'side'` and returns empty text otherwise, so `dsh-system-prompt` admits the delta once on a side conversation's first turn, withdraws it when an ordinary main conversation branches from committed side history, and retires it if the plugin unloads. The Host half also registers the `sideConversations` [projection](src/projection.ts) and, when a side conversation's Agent is first created (`startup`), appends a `plugin:client-ui-sidechat/forked` record to the source Session — at once when the source is resident, after resuming it through the Session Controller when it is cold — so the source's log is the one durable account of its side conversations; the record is appended after the creation returns, a source that already lists the side conversation is left alone, a source that cannot be resumed is logged while its side conversation stays unlisted, and unload stops new `fork` and external `agent/created` admissions, drains already-admitted forks first so their `agent/created` events record on the source, unsubscribes `agent/created`, drains pending source records, and releases the projection last. Each record names its source, and the projection folds only the records naming the Session itself, so an ordinary fork of a conversation, which inherits the records with the rest of the log, does not list the source's side conversations; the value reaches the Client through the ordinary projection channels: the Session list row's summary block and the control stream's frames. The [Client entry](src/client/index.ts) mounts the generated `sidechat` Remote, then [`mount.ts`](src/client/mount.ts) registers the `/side` command through `commandUi`, the `sidechat.new` shortcut, the root notices and [row action dialogs](src/client/dialogs.tsx) in `shell.overlay`, the `sidechat` target contributions on [`ui-context-menu`](../../client/ui-context-menu/README.md) (rename, copy session ID, and archive, gated by `remoteAccess` and without shortcut `commandId` bindings), the `sidechat` resource provider, the `sidechat` Sidebar tab type (with its `order: 40` Start entry and [`SidechatGuideArtwork`](src/client/guide.tsx)), [`SidechatGuideEntry`](src/client/guide.tsx) in `sidebar.right.tab.guide.entry`, the tab body and title, the `sidechat.selection` entry in `conversation.chat.selection-actions` (shown only in main conversations), [`SidechatActivityIcon`](src/client/section.tsx) in `conversation.session.panel.activity.icon` (`key: 'sidechat'`), and, while the `uiSession.sessionStatus` service exists, both the `sidechat` source on `sessionActivities` (reporting actively running unarchived side conversations as `'running'` and waiting or idle ones as `'inactive'`) and the [Session panel section](src/client/section.tsx), which reads its Session's `sideConversations` value from `projectionsBySession`, selects only those members' rows, statuses, and archive flags by value so unrelated Sessions never re-render it, opens a row through `sidebarRight.openResource`, and binds the `sidechat` context-menu target onto each row's action button and More button under one opener id so focus returns to the row button on dismissal while keeping the row's hover card closed. A Session held before the plugin loaded received its projections without that key, so the Client entry reads the projections of every held Session once more at load. The [control](src/client/control.ts) calls `sidechat.fork` with the active UI locale's `title` prefix (resolving Start-tab replacement from [`SidechatGuideEntry`](src/client/guide.tsx) and re-checking docked pane placement in `forkFromTarget` once the child is ready to open), waits for the child to appear in the Client's Session list, holds a temporary `connection: false` reference to insert any selected quote into the child's composer draft and releases that temporary reference immediately after calling `sidebarRight.openResourceIn` (which synchronously establishes the tab's own reference) for the Session on screen; it also runs row renames through `session.rename`, copies Session IDs, watches `workspaces.list` and `sidebarRight.openTabs` (deferring closes to a microtask so an outer layout commit finishes first) to close open side tabs whose child is archived, and archives or restores through `uiWorkspace`, raising the stop-and-archive confirmation on `workspace/session-active` and publishing an Undo notice that reopens closed tabs without a sidebar filter button. The [resource provider](src/client/resource.ts) skips retention and schedules closing the tab on a microtask when the child is already archived, otherwise retains the child Session with its `conversation` facet for the tab's lifetime, folds its inherited history through the [Conversation binding](../../client/ui-conversation/README.md#inherited-history-fold) until release, and yields a failure frame for malformed addresses or acquisition failures. The [tab body](src/client/views.tsx) binds the retained reference through `SessionProvider`, renders the `conversation.content` Factory from [`ui-conversation`](../../client/ui-conversation/README.md) in its `embedded` variant with a fixed Chat view and no Hero, and contributes the selection-pill button, painting the base background its composer mask fades to and isolating its stacking context so a floating panel's resize corner stays above the composer.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — publication and isolation policy.
- [Conversation UI](../../client/ui-conversation/README.md) — the `conversation.content` Factory the side tab renders.
- [Session panel](../../client/ui-session-panel/README.md) — the section, row marks and fold control the side conversation list uses.
- [Right Sidebar](../../client/ui-sidebar-right/README.md) — tab types, resource addresses and the saved window layout.

-----

<a id="model-experience"></a>
## Model Experience

### Side conversation policy system prompt

#### What the model sees

[`src/policy.ts`](src/policy.ts) registers `sidechat:policy`, which returns guidance only while `session.header.origin === 'side'`. On a side conversation's first turn, `dsh-system-prompt` admits the section once as a `system/message` delta (rendered as `<system-reminder>` on routes without mid-conversation system messages); when an ordinary main conversation branches from history where `sidechat:policy` was admitted, `dsh-system-prompt` emits `The earlier instructions from sidechat:policy no longer apply.`, and unloading the plugin emits the retirement notice lifting the read-only default (`todo/write`, `goal/change`, and `plugin:client-ui-sidechat/forked` stay outside model requests, and an inactive `plan/mode` is read only by `plan-mode`'s status section when the source was in plan mode).

##### Active `sidechat:policy` section

```markdown
This is a side conversation forked from the main conversation at the point above.
Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.
Answer the user's side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.
```

##### Retirement notice on plugin unload

```markdown
The earlier side-conversation read-only default no longer applies; handle requests under this session's normal permissions and instructions.
```

#### Token effect

Zero tokens in ordinary conversations and before a side conversation runs its first turn; once admitted, the delta stays in the side conversation's history and each transition out of side origin or plugin unload adds one short withdrawal or retirement notice.

#### KV Cache effect

Append-only; `sidechat:policy` admission, withdrawal on an ordinary branch, and retirement append system deltas after the inherited reusable request prefix without rewriting earlier instructions (leaving an active inherited plan mode also appends `plan-mode`'s status update at that turn).

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Window-local tabs** — open side tabs are part of this window's saved Sidebar layout; another window connected to the same Host does not show the child.
- **Earlier side conversations stay unlisted** — a side conversation created before this Host half recorded it on its source has no record there, so no Session panel lists it; once its tab is closed, nothing offers a way back to it.
- **An archived side conversation is listed nowhere** — archiving closes any open side tab for it, the Session panel leaves it out, and the left sidebar never lists side conversations, so only the archive notice's Undo restores it and reopens its closed tabs; the Session and its history remain stored.
- **Lost fork response** — if the fork response is lost after the Host created the child, the child remains stored without an open tab or a left sidebar row, and the notice reports a failure.
- **Enabling the plugin on an open page** — the Host does not push a newly registered projection to a connected Client, so the Client entry reads the projections of every held Session again at load. A Session whose projections the page already read in full before the plugin was enabled, such as one whose subagent switcher was opened, is served from that earlier read and lists its side conversations only after the page is reloaded.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
