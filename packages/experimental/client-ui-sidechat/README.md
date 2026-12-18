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

**/side** appears in the composer's command menu and is always consumed as a command, so a typed `/side` never reaches the model as a message. Selecting message text in a main conversation appends a **Side conversation** button after **Quote text** in the floating selection pill, forking a new side conversation with the selected text pre-inserted as a quote block in its composer draft. The right-Sidebar Start page offers a **Side conversation** card after Browser that replaces the Start tab with the new child tab, and the `sidechat.new` shortcut (`⌥ ⌘ S` on macOS, `Ctrl + Alt + S` on Windows) forks the on-screen conversation from page, editable, or terminal focus (replacing a focused Start tab or opening in the targeted docked pane while it remains open).

Each launch forks through the plugin's `sidechat.fork` Remote, which cuts at the last event the Host observes: a running Turn is inherited through its completed steps and closed in the child with the fork's synthetic results, input queued in the source is canceled in the child, the source's todo list and goal are cleared there so the side tab starts without an inherited task list or GoalBar, and the child leaves the source's plan mode. The Host refuses a conversation without a started Turn, such as a blank Session, which the plugin reports as having no started turn. A subagent conversation cannot start a side conversation because its child would inherit the delegated approval policy and preset without the delegation itself; a side conversation cannot start one either because side conversations do not nest, so the selection pill omits **Side conversation** inside subagent and side conversations and both faces refuse those sources. Each launch creates its own side conversation and opens it as a tab in the right Sidebar of the conversation on screen, while **Branch into a new conversation** keeps navigating the main area to the child.

The side tab shows the child's live title after a warning dot while it waits for approval, a plan review, or an answer, the spinner while it runs, and the conversation glyph (the same Session reference icon the composer uses) otherwise, matching its Session panel row, and renders the Chat view with its composer and message actions; it has no Session header or view switch. Each finalized assistant reply authored in a side conversation (below the inherited-history divider) whose source main conversation remains unarchived offers **Add to main conversation** in its action row, quoting the reply into the source conversation's composer draft and leaving right-Sidebar fullscreen when active. The tab opens at the divider, and while the first page reaches past the marker the inherited rows stay hidden. A side conversation whose own messages exceed the loaded page keeps **Load earlier**, and paging back past the divider shows the inherited rows. While the tab is open, the same child opened in the main area is folded too. When a side conversation is created, the Host assigns a localized default initial title (`Side conversation` for the first active or recorded side conversation of that source, then `Side conversation (1)`, `Side conversation (2)`, …) scoped to that source's side conversations. Closing the last visible tab in this window of a side conversation that has no sent message, started turn, compaction, or logged command of its own (including one holding only composer draft text, quotes, or attachments, or one woken after reload) silently and permanently deletes it through `sidechat.deleteUnused` without a Toast, releasing its unrecorded title slot, while the Host's Session storage supports deletion and access allows `workspace/deleteSession`; closing a tab after sending a message closes only this window's tab while the Session and its history remain listed in the source's Session panel. Saved tabs reopen after reload; a tab whose Session can no longer be retained shows a failure message in place.

The source conversation's Session panel lists its unarchived used side conversations in the **Side conversations** activity section (`id: 'sidechat'`, `order: 220`), after Subagents, once each side conversation sends a message, starts a turn, runs a logged command, or starts compaction (unused tabs stay unlisted), rendered by the panel from this package's [`sessionPanelActivities`](../../client/ui-session-panel/README.md#session-island) activity (`attention` while waiting for approval, a plan review, or an answer, `running` while active, and `done` otherwise), and running or attention side conversations show their conversation glyph and count in the Header Session island in the reader's section order. Active conversations sort ahead of settled ones by recent update; unread completions are not marked, since reading a side conversation in its tab does not acknowledge them. Each row shows its status indicator, the child's live title, and a trailing top-right goto arrow; hovering a row shows its full title, status, and timestamp. Pressing a row opens the side conversation as a tab in the right Sidebar, or reveals its open tab, and closes the panel's overlay, so a closed tab can be reopened from there. A context-menu gesture on the row opens the plugin's `sidechat` menu with Rename, Copy session ID, and Delete, without shortcut hints since the shortcuts act on the main conversation. The menu offers no Archive, because no list shows archived side conversations, so an archived one could neither be restored nor deleted. Delete opens its own group after a separator, in the error color, offered while the Host's Session storage supports deletion and access allows `workspace/deleteSession`; it raises the Workspace's delete confirmation, which asks "Delete this side conversation?" and states that the main conversation it came from is not affected, and the Workspace notices; the row and any open side tab for the child go away while the Host deletes, and a failed deletion brings the row back. The section hides while the conversation has no unarchived used side conversation; side conversations created before the source was recorded never appear there.

A failed creation shows a transient notice at the top of the window; the source conversation stays unchanged.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/index.ts`](src/index.ts) is the Host half, the `sidechat` Remote service. Its `deleteUnused` ([`src/unused.ts`](src/unused.ts)) skips a side conversation that is archived or being deleted (`workspaceRegistry.isSessionBlocked`) or whose storage cannot delete Sessions, observes its post-fork slice on the Host, and calls `workspaceRegistry.deleteSession` when no post-fork turn, user message, logged command, compaction, or user inbox prompt (`isSideUsageEvent`) exists (ignoring cold-restore `session/end-seed` markers, model changes, renames, and non-user injections); a side conversation another process holds is left alone. Its `precondition` repeats the blocked and usage checks and asks `workspace/session-activity` in the registry write that records the deletion, so usage, running work, or an archive that arrives while the deletion waits keeps the side conversation. Its `fork` ([`src/fork.ts`](src/fork.ts)) copies the Session Controller's fork with side semantics: it serializes forks per source Session, observes the source through `sessionQuery`, refuses a subagent or side source and a source whose deletion is in progress (`session/deleting`), removes a child published after the deletion froze its set before returning that refusal, cuts at the last stored event once a `turn/start` exists (the closers a cold read appends in memory stay out of the inherited prefix), builds the fork seed, resolves the source's Workspace, assigns a uniform initial title (`titlePrefix` for the first unarchived or recorded side conversation, `${titlePrefix} (n)` thereafter) from the count of the source's own recorded and unarchived resident side conversations, composes the Agent preset, and creates the child with live `agentDefaultModel` getters (`provider`, `model`, `reasoningEffort`), `origin: 'side'`, and the source as `parentSession`. The child's setup clears its inbox and writes that initial title through `sessionTitle.rename` before mounting the preset so the `agent/created` injections that follow are kept, then checks the mounted `todos`, `plan`, and `goal` projections (plus any unfinished `todo/write` an earlier turn left) to append an empty `todo/write`, an inactive `plan/mode`, or a `clear` `goal/change` only when inherited history left one in effect; a failed setup rolls the creation back. The Host keeps each created child's Agent handle: `forkSideConversation` reports the published child through `onCreated` before its Workspace attachment settles, `workspace/session-release` drains that side conversation's subagent descendants and disposes its Agent so the write handle closes before the deletion reserves the Session, a child whose attachment failed is disposed before the error returns, `agent/disposed` drops a handle disposed elsewhere, and unload releases any held ones. [`src/policy.ts`](src/policy.ts) registers the `sidechat:policy` system-prompt section right after `PLAN_POLICY`, contributing read-only guidance while `session.header.origin === 'side'` so `dsh-system-prompt` admits the delta once on a side conversation's first turn, withdraws it when an ordinary main conversation branches from committed side history, and retires it if the plugin unloads.

The Host half also registers the `sideConversations` [projection](src/projection.ts) and, when a side conversation first records a post-fork usage event (`turn/start`, `user/message`, `command/run`, `compaction/*`, or user `agent/inbox/spliced`), appends a `plugin:client-ui-sidechat/forked` record to the source Session — at once when the source is resident, or after resuming a cold source through the Session Controller — so unused tabs stay out of the Session panel and the source's log is the sole durable account of its used side conversations. Serialized per source, a source that already lists the child is left alone, and a source that cannot be resumed is logged while its child stays unlisted. Unload unsubscribes `session/event` and stops new `fork` and `deleteUnused` admissions, drains in-flight forks and pending source records, and releases the projection last. Each record names its source and the projection folds only records naming the Session itself, so an ordinary fork of a conversation inherits the log without listing the source's side conversations; the projected ids reach the Client through Session list summaries and control-stream frames.

The [Client entry](src/client/index.ts) mounts the generated `sidechat` Remote, then [`mount.ts`](src/client/mount.ts) registers the `/side` command through `commandUi`, the `sidechat.new` shortcut, the root notices and [rename dialog](src/client/dialogs.tsx) in `shell.overlay`, the `sidechat` target contributions on [`ui-context-menu`](../../client/ui-context-menu/README.md) (rename, copy session ID, and delete, gated by `remoteAccess` and without shortcut `commandId` bindings; delete also requires the `sessionDelete` capability and calls `uiWorkspace.requestSessionDelete`), the `sidechat` resource provider, the `sidechat` Sidebar tab type (with its `order: 40` Start entry and [`SidechatGuideArtwork`](src/client/guide.tsx)) and close handler, [`SidechatGuideEntry`](src/client/guide.tsx) in `sidebar.right.tab.guide.entry`, the tab body and title, `sidechat.insert` in `conversation.chat.assistant-actions`, `sidechat.selection` in `conversation.chat.selection-actions` (shown only in main conversations), and [`SidechatActivityIcon`](src/client/section.tsx) in `conversation.session.panel.activity.icon` (`key: 'sidechat'`). While `uiSession.sessionStatus` and `sessionPanelActivities` exist, it registers the [`sidechat` activity](src/client/section.tsx) (`order: 220`), which projects each Session's unarchived `sideConversations` from `projectionsBySession` together with live statuses into `SessionPanelActivityItem` rows whose memoized `goto` callbacks open the child through `sidebarRight.openResource` and whose `contextMenu` target binds the `sidechat` menu. Because Sessions held before the plugin loaded received projections without that key, the Client entry refreshes every held Session's projections once at load.

The [control](src/client/control.ts) calls `sidechat.fork` with the active UI locale's `title` prefix (forwarding Start-tab replacement from [`SidechatGuideEntry`](src/client/guide.tsx) and re-checking docked pane placement in `forkFromTarget` when the child is ready to open), waits for the child to appear in the Client's Session list, briefly holds a `connection: false` reference when seeding an initial selection quote into the child's composer draft before `sidebarRight.openResourceIn` synchronously pins the tab's own reference, switches the main area back to the source conversation when needed to quote a finalized side reply into its draft and exit right-Sidebar fullscreen, runs row renames through `session.rename`, copies Session IDs, watches `workspaces.list` and `sidebarRight.openTabs` on a microtask to close tabs whose child is archived or being deleted, and asks `sidechat.deleteUnused` to silently delete an unused side conversation when its last visible tab in this window closes. The [resource provider](src/client/resource.ts) skips retention and closes the tab on a microtask when the child is already archived, otherwise retains the child Session with its `conversation` facet for the tab's lifetime, folds its inherited history through the [Conversation binding](../../client/ui-conversation/README.md#inherited-history-fold) until release, and yields a failure frame for malformed addresses or acquisition failures. The [tab body](src/client/views.tsx) binds the retained reference through `SessionProvider`, renders the `conversation.content` Factory from [`ui-conversation`](../../client/ui-conversation/README.md) in its `embedded` active variant with a fixed Chat view and no Hero, contributes the reply-insertion and selection-pill actions, paints the base background its composer mask fades to, and isolates its stacking context so a floating panel's resize corner stays above the composer.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — publication and isolation policy.
- [Conversation UI](../../client/ui-conversation/README.md) — the `conversation.content` Factory the side tab renders.
- [Session panel](../../client/ui-session-panel/README.md) — the `sessionPanelActivities` service and uniform activity renderer the side conversation list uses.
- [Right Sidebar](../../client/ui-sidebar-right/README.md) — tab types, resource addresses and the saved window layout.

-----

<a id="model-experience"></a>
## Model Experience

### Side conversation policy system prompt

#### What the model sees

[`src/policy.ts`](src/policy.ts) registers `sidechat:policy`, which returns guidance only while `session.header.origin === 'side'`. On a side conversation's first turn, `dsh-system-prompt` admits the section once as a `system/message` delta (rendered as `<system-reminder>` on routes without mid-conversation system messages); when an ordinary main conversation branches from history where `sidechat:policy` was admitted, `dsh-system-prompt` emits the plain-language withdrawal notice below (and suppresses the generic replacement prefix if a new side conversation later branches from that main conversation), while unloading the plugin emits the retirement notice lifting the read-only default (`todo/write`, `goal/change`, and `plugin:client-ui-sidechat/forked` stay outside model requests, and an inactive `plan/mode` is read only by `plan-mode`'s status section when the source was in plan mode).

##### Active `sidechat:policy` section

```markdown
This is a side conversation forked from the main conversation at the point above.
Messages and tool calls here do not appear in the main conversation, though workspace edits affect the shared files.
Answer the user's side question directly using read-only inspection by default; do not modify files or run mutating commands unless the user explicitly asks.
```

##### Withdrawal notice on a non-side branch

```markdown
The earlier side-conversation read-only default no longer applies; handle requests under this session's normal permissions and instructions.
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

- **Window-local tabs** — open side tabs are part of this window's saved Sidebar layout; another window connected to the same Host does not show the child, closing the last visible tab of an unused side conversation in one window deletes it across windows and closes any tab another window opened for it, and an unused side conversation that is cold in persistence after a Host restart is not counted when numbering the next initial title.
- **Earlier side conversations stay unlisted** — a side conversation created before this Host half recorded it on its source has no record there, so no Session panel lists it; once its tab is closed, nothing offers a way back to it.
- **An archived side conversation is listed nowhere** — archiving a Workspace's Sessions, or an earlier version's row archive or close of an unused tab, archives side conversations too; the Session panel leaves them out and the left sidebar never lists side conversations, so nothing offers to restore or delete them while their Sessions and history remain stored.
- **Storage without deletion keeps unused side conversations** — when the Host's Session storage cannot delete Sessions, closing an unused side conversation's last tab leaves it stored and unlisted, and its row offers no Delete.
- **Lost fork response** — if the fork response is lost after the Host created the child, the child remains stored without an open tab or a left sidebar row, and the notice reports a failure.
- **Enabling the plugin on an open page** — the Host does not push a newly registered projection to a connected Client, so the Client entry reads the projections of every held Session again at load. A Session whose projections the page already read in full before the plugin was enabled, such as one whose subagent switcher was opened, is served from that earlier read and lists its side conversations only after the page is reloaded.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
