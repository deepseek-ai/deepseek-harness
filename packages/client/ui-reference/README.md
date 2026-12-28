---
description: "Web @file and @session reference source for the composer: candidates, ordering, and atomic inline references (unified file/session picking)."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-reference

English | [中文](README.zh.md)

## Summary

Use `dsh-client-ui-reference` when Web users need to mention files, folders, or sessions from one `@` completion menu. It lists files before sessions and keeps either group available when the other cannot load. Picking a file, folder, or session, or dropping a Session row on a composer, inserts an atomic reference with a stable clipboard form; folder rows also let users descend without closing completion. File rows omit redundant root locations, and session rows show a workspace only when it differs from the current one. Session mentions are validated before model context is captured, while browsing candidates has no model effect.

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

The source is active whenever the composition mounts this package and a Host `ctx.fileReferences` provider is available. Type `@` followed by an unquoted token to see files first, then sessions; open `@"…` to search files only. The candidate list is a completion menu, not a search result page: pick once and keep typing.

### What a pick inserts

A file closes completion as an atomic inline reference displayed with a file glyph and business-color filename. A directory row carries two verbs: the settling pick (row click or Enter) resolves the folder itself as the same kind of atomic reference — folder glyph, trailing-slash label, canonical `@dir/` mention as its serialized form — while the drill action (Tab or the row's chevron) keeps plain editable path text with a folder glyph and the menu active at its trailing slash, so you can descend another level. A settled file or folder reference carries the absolute path, the listed path joined to the Session's effective working directory (the selected execution host's `cwd` when one is active, otherwise the local working directory), so the sent text names the same file after that directory changes; drill text stays relative to it. The reference keeps the listed spelling when the Session's directory is unknown or the absolute path cannot be written as a mention. Paths containing whitespace use `@"path with spaces"`, and a quote the user opened explicitly remains quoted.

A session pick inserts an atomic inline reference whose hidden `ref` and clipboard representation is the canonical `@[label](dsh-session:…)` mention returned by the Host; its visible form is a chat-bubble glyph plus the session title. Sending carries the mention through `session.prompt`, and the session-reference service validates it and captures model context at `agent/pre-step`.

The shared file context menu ends with **Add to chat**. It inserts the clicked file as the same kind of reference into that Session’s draft, preserves existing text and selection, and returns focus without sending. The reference captures the resolved absolute path; line numbers are not included. The action is disabled when the Session cannot be edited at the moment the menu opens or the path cannot use the mention grammar; a draft that becomes uneditable while the menu stays open makes the action report failure instead of inserting. An open menu updates its label and failure feedback when the interface language changes.

### Drag a Session onto the composer

Drag a Session row from the Session list onto a composer to reference that Session in its draft. While the pointer is over a composer, the composer shows a **Reference this session** target and the right Sidebar's **Open in sidebar** target hides, so only the target a release would use is on screen. Every composer on screen that can take the reference has its own target, including the Conversation of a Session open in the right Sidebar. Dropping inserts an atomic Session reference at the caret the draft last held. It carries the canonical mention the `@` menu inserts for that Session and is labelled with the Session's title, or with its id when the Session list has no title for it. It replaces no text: a selected range stays, and the reference follows it. The keyboard returns to the draft with the caret after the reference, and one undo removes it. The drop sends nothing, leaves the list order unchanged, and does not open the Session.

A composer offers a target when it is visible, shows its draft for editing, and that draft can take a reference at the moment the drag starts: nothing but a drop target covers the composer's center, the composer is not standing in as the Workspace picker of a blank Session whose Workspace was removed, the dragged Session is in the Session list and is not the composer's own, no submission is in progress, the composer is not blocked, and its Session is neither removed nor a non-continuable subagent. If the draft stops being editable or shown, or the Session leaves the list before the drop, that composer reports that the Session could not be referenced and its draft and focus stay as they were.

### Sent file and folder mentions

In sent messages, queued rows, and local echoes, an `@path` or `@"path"` token renders as a file or folder reference only after the Session's filesystem confirms the path exists. Until then, and for a path that does not exist, such as a hand-typed `@notes`, the original text stays verbatim; email addresses never match. A candidate picked and sent in the same Session during one page load counts as confirmed, so its echo shows the reference immediately.

### Failure behavior

One unavailable or failed candidate domain yields no rows for that domain while the other still lists. A session-reference preparation failure occurs after prompt acceptance and terminates that agent turn.

Click a file reference in the composer to preview its current contents in the right Sidebar. Quoted paths retain their spaces, and paths resolve in the composer Session. Folder and Session references retain their editing behavior.

Interactive file chips obtain `useContextMenu` from their Session Slot and receive path resolution through the file-reference registration. Paths resolve against the live workspace root when the gesture begins; the Session’s working directory does not change reference meaning. Display-only chips install no context-menu handlers, and no Markdown provider is needed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The source keeps candidate encoding internal to the registration effect: the `/client` export is the plugin body (`apply`/`inject`) only.

### Candidate flow

For an unquoted token, the browser starts the `fileReferences/list` and `sessionReferenceResolver/candidates` Remote calls together, then deterministically orders files, direct subagents of the current Session, and other Sessions. Rows use the resolver's display title, which prefers a subagent's creation label while ordinary Sessions retain their projected title, and render under locale-owned group headings without a redundant raw `reference` source title. A session row is dated from the Host session list's `updatedAt` through the same relative-time bucket that list uses, so one session reads the same age on both surfaces; a session the list does not carry falls back to the candidate's creation time. A drilled query publishes a breadcrumb from the workspace root to the current directory; each crumb carries the drill payload a folder row would, so returning to a step and descending into one are one outcome.

Candidate requests require an existing retained Client Session and share one temporary `referenceCandidates` reference. Both discovery calls wait for that Session's initial history open to succeed; an unretained Session or failed open prevents both RPCs. The candidate request's cancellation signal covers the history wait and both calls, and the temporary reference is released when the lookup settles.

### Session drops

Each composer registers its card through a `conversation.input.overlay` entry, and a `shell.overlay` entry renders one [`DropZone`](../ui-primitives/README.md#component-catalog) per offered Session through the document portal. Document drag listeners exist only while a composer is registered, and leave with the plugin. At `dragstart` the plugin reads the `application/x-dsh-session` data that a [Session row](../ui-workspace/README.md) sets, measures the registered cards, and offers a card that contains an editable `data-composer-input` and is the topmost element at its own center, not counting drop targets. A card that is off screen, or inside an `inert` or hidden subtree, is not hit. Drop targets are skipped because the right Sidebar's [open target](../ui-subagent/README.md) for the same drag is already rendered when this plugin measures and reaches over the composer while that Sidebar is collapsed, and because a target left by a drag whose end was missed stays until the next mouse move. This plugin's targets stack above the Sidebar's. A drop focuses the draft before inserting, so the edit starts from the draft's retained caret rather than from the page selection. The browser formats the mention with the [session-reference grammar](../../context/session-reference/README.md#mention-syntax) from the Session list's row. The Host labels an `@` candidate from its own title projection, so the two labels differ for a Session whose title only the list carries; the mention's URI is the same.

### Serialization

File picks preserve the natural text defined by the shared `@path` grammar, with the absolute path, as the hidden serialized and clipboard form. Session picks use the canonical `@[label](dsh-session:…)` mention; serialization never reconstructs identity from the visible title.

The plugin also registers file and folder matchers with [UserText](../ui-conversation/README.md#sent-user-text) and owns their `conversation.user.text.node` renderers. Each query returns the next complete candidate reference at an original-text offset without file discovery; the shared evaluator resolves overlaps by source position. Both node renderers subscribe to a Session-bound `pathPresence` keyed Hook backed by `workspaceFiles/stat`: a stat result or a `workspace-file/not-regular-file` failure (a directory, a symbolic link whatever it points to, or another non-regular entry) confirms the path, `workspace-file/not-found` rejects it, and any other failure leaves it unconfirmed for the next subscriber to retry. The plugin owns these answers, keeps one per Session and path, and aborts outstanding stats on disposal; a settling pick records its path as confirmed. Presence does not read the [`file` resource](../../api/workspace-files/README.md) through `useResource`: that provider keeps one Host change subscription open per Session and path while a reader is mounted, and a mention needs a single answer. Interactive file nodes also receive a Session-bound `openFile` injection; navigation failures keep the reference visible and offer a local retry/close dialog. Folder nodes remain labels.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the suggestion machinery, the reference seams, and the input pipeline.

- [input-trigger](../input-trigger/README.md) — the inline suggestion machinery the source registers into.
- [file-reference](../../context/file-reference/README.md) — the `@file` seam and its provider contract.
- [session-reference](../../context/session-reference/README.md) — the `@session` seam and prepared snapshot semantics.
- [Web input machine and slash pipeline](../../../.agents/notes/archived/architecture/2026-07-25-web-input-machine-and-slash-pipeline.md) — how references and commands share the input machine.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through Host-owned providers, which own the file guidance and session snapshot preparation this package's reference selection delegates to them.

#### KV Cache effect

Candidate browsing has no model effect. A selected file or session changes only the new user-message suffix and any Host-prepared session-reference context that follows that message; earlier target history remains unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the reference source cannot help; they are current package constraints.

- **Candidate failure is intentionally quiet** — one unavailable or failed Remote discovery call yields no rows for that domain. A session-reference preparation failure occurs after prompt acceptance and terminates that agent turn.
- **No browser-side file scan** — Web completion requires a mounted Host `ctx.fileReferences` provider; the browser cannot fall back to its own filesystem.
- **Sent references do not follow file changes** — a path's confirmed or missing answer lasts for the page load; creating or removing the path later changes how its mentions render only after reload.
- **Hand-typed relative mentions follow the Session's directory** — an `@relative/path` typed by hand, or sent before picks carried absolute paths, is read from the Session's current working directory; after that directory changes it names another file or none.
- **A Session drop needs a visible composer** — while a narrow window shows the Session list as a drawer over the conversation, its mask covers the composers and they offer no target. Targets keep the rectangles measured when the drag starts.
- **Session search remains metadata-only** — discovery filters session id, cwd, and the latest log-backed title through `ctx.sessionReferenceResolver`; message bodies and full transcripts are not searched.
- **Remote execution-host file access and preview** — settled `@` picks resolve against the Session's selected execution host (`session.executionWorkingDirectory()`), and `pathPresence` passes the open binding’s host to `workspaceFiles/stat`. Sidebar preview opening and the **Add to chat** file context menu follow the Session's local working directory and the `workspaceFiles` backend.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
