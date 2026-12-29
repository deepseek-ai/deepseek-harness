---
description: "Client Tool presentation plugin for the dsh web client: whole-call tree composition, the keyed per-tool view slot, and the built-in atomic tool cards."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-tool

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-tool` is the client Tool presentation plugin of the dsh web client: it renders every tool call in the conversation. `ui-conversation` dispatches each ordered `tool-call` Conversation Node through the matching key of `conversation.chat.node`; this package renders its root and PTC dispatch children, then dispatches every atomic call through the keyed `tool.call.toolview` slot. Unregistered Tool names use the generic card. Business UI packages register only their wire Tool names and atomic views — they do not pair Session events, rebuild the transcript, or own root/subcall topology, because the Runtime remains authoritative for call/result pairing, lifecycle, and recursive `subCalls` projection.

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

Tool calls appear in the conversation as cards: a root call tree with its nested subcalls, each atomic call rendered by its owning view. A program call (`run_code`, `cua_run_code`) appears as one row. Before its first subcall the row shows the program's description. From then on it shows what the subcalls do, their count as text after that title when there are several (“Read file ×2”), and then the description: most built-in tools belong to one activity, named as a short singular phrase (“Read file”, “Run command”, “Computer use”), so a program that reads a file and an image shows “Read file” with the icon of that activity. The computer and browser activities both show the cursor. Subcalls of different activities, and tools that no activity covers, show “Tool call”. The title, icon, and count follow the subcalls as the program runs. The row starts collapsed; when Work details is set to Verbose, it stays open and cannot be collapsed. A failed call shows “Failed” after the description, and an interrupted call shows “Stopped”; a row too narrow for its text truncates the description and keeps the rest whole. Opening the row lists the source code row, which opens the program source and output and shows a failed call's first error line, followed by the subcalls. A call with more than 24 subcalls lists the first 20, followed by a “Show more” row that states how many are hidden. Each click on that row doubles the number listed (20, 40, 80, and so on) until every subcall is listed. Collapsing and reopening the program call, including when a Work details change closes and reopens it, lists the first 20 again and shows every subcall row in its default display. Every lifecycle state retains the tool's ordinary business glyph; failure and interruption remain explicit through the frozen call/result state, accessible status text, and failure summary. Users can open files or inspect calls through the Host callbacks. A collapsed `web_fetch` row links its http(s) URL, which opens in a new browser tab; a failed fetch with a classified network failure code shows a localized cause and hint as its failure summary, and its output keeps the recorded message. Control receipts display the agent name supplied by the recorded call, or the agent ID in historical calls. `session_send_message` receipts show the recorded target Session ID, accepted state, message text, and message ID without implying a reply. Agent lists show the full description above the name, or the historical ID, with compact spacing and recorded status. Both lines wrap as needed and have no disclosure arrows; rows without a description show only the name.

The `list_agents` summary counts subagents in the recorded result. The expanded list keeps the root `lead`, which the count excludes. A nonempty result without a named root shows the total agent count.

Settled foreground commands with a nonzero exit code, a terminating signal, or an explicit missing exit code keep their description in the ordinary gray text and show a neutral capsule with a red dot immediately after it. The capsule displays only the recorded code, signal, or localized missing-code status and stays on the same line; the description truncates with an ellipsis to reserve its space. Running, successful, and background calls omit it. Generic execution errors and stopped summaries retain their error and warning colors, including on hover.

Before dispatch, a named model call appears as one non-expandable row with its tool-owned icon and title. A generic row shows `Tool call · <tool name>`. Read/write/edit show an openable path once `file_path` closes and decodes without errors; write/edit show `NKB` after that path once content arrives, retaining it during execution and after success, before any diff totals. N rounds the decoded input's UTF-16 length up in units of 1024, summing old and new text for edit; it is not file bytes. Error and stopped rows omit the size and diff totals. Command rows show the streamed description. `tool/call` enables the existing call presentation; completing an argument block alone does not start execution.

`subagent` and `subagent_fork` creation rows stream the first line of `description`, retaining it during execution, after creation, and when expanded. After preparation, calls without a description fall back to the first nonempty `prompt` line; missing arguments leave only the tool title. Both tools and `list_subagent_models` use the Agents icon; `subagent_fork` uses the distinct title “Fork subagent”. Creation receipts show the started state, the full `description` as the agent task description, the agent name, and complete task instructions. Current receipts read `kind: activation` and `name` from result metadata. Historical metadata with `subagentId` also displays the agent Session id; only historical results without metadata use text parsing. Malformed metadata keeps the generic result view. Synchronous agent responses remain in the result body; errors retain their failure summary.

File and URL toolview Slots obtain `useContextMenu` directly and supply bound `fileContextMenuProps` or `urlContextMenuProps` to `ToolRow`; file rows also supply `fileTargetContextMenuProps` for each per-file patch link. At gesture time file rows read the execution host and directory from the open Session binding. Without a host they use the listed local directory. `ToolCallTree` supplies an explicit file adapter to its plain `GenericToolCard` fallback, including nested calls. No Markdown provider is required. Mouse and keyboard gestures retain the captured path, line, URL, and Session without expanding the row or opening the file.

### Registering a business tool view

An owning business package registers its wire Tool name into `tool.call.toolview`:

```text
ctx.slots.inject('tool.call.toolview', () =>
  ctx.slots.register({
    name: 'tool.call.toolview',
    key: '<wire tool name>',
  }, BusinessToolRow))
```

The owner payload is `ToolCallOwnerProps`: `callId`, `toolName`, the `phase` discriminant and its stage-specific `block`, optional `cwd` and `home`, the Gateway-authorized `loadImage` loader (for a view whose result carries durable images), and plain `openFile`/`inspect` callbacks. A PTC dispatch block retains its event's `parentCallId`; a root Session call has no such field, so descendants route through the same keyed dispatch — a registered view such as `read_image`, `web_search`, or `web_fetch` renders its card there, and unregistered descendants keep the generic flattened form. Path summaries relativize to the Session cwd first, then replace a leftover POSIX Host home with `~`; `filePath` and Host open prefer the operation-time absolute result path while displayed labels keep the authored argument. Successful older root results retain their argument fallback; pending relative paths wait for a result. The registration receives the normal Session slot runtime share but no React node or Runtime service. Generic result output preserves block order and displays image attachment names or IDs with dimensions and byte counts.

### Registering a call annotation

A package that owns a fact about calls, such as an Auto mode review result, registers an entry into the `tool.call.annotation` list slot to show it on every call's row without replacing the call's view:

```text
ctx.slots.inject('tool.call.annotation', () =>
  ctx.slots.register({
    name: 'tool.call.annotation',
    id: '<annotation id>',
  }, CallAnnotation))
```

The owner payload is `ToolCallAnnotationOwnerProps`: the call's `callId` and `toolName`. The call tree renders the slot once per call, root or nested, and supplies the result to the call's view through the `DisclosureAccessoryProvider` primitive. A program call (`run_code`, `cua_run_code`) shows its annotations on its header row; the source code row that header discloses shows none, and each subcall row shows its own. A view built on `DisclosureRow`, including every view that uses this package's shared row and the generic row, shows the annotations without placing anything: they follow the summary line, outside its disclosure target and its running highlight, and precede an accessory the row itself supplies. A view that is not built on `DisclosureRow` shows none. The summary line of every call ends at its content, and the blank remainder of the line expands the row as the summary line does, so a call with an annotation and a call without one respond to the same clicks; a click on an annotation does not expand the row. A long summary is cut before the annotations. Entries render a compact inline element no taller than that line, or nothing.

### Built-in views

Every registered view receives the explicit `preparing`, `start`, and `result` props declared in [the Tool slot types](src/client/contract/slots.ts). All blocks expose `name` and a lazy `args` reader; legacy `argsRaw` and result `call` fields remain available. The row model selects the title and combines any generic tool-name prefix with the available argument summary independently of lifecycle state. Tool-owned titles omit the English name. Write/edit and Bash share their component across stages. Custom renderers may retain separate preparation branches; argument-dependent components accept `StartedToolCallViewProps`.

File-tool rows prefer a complete `file_path`; other generic rows, including search and unregistered tools, prefer a non-empty `description` before their variant-specific argument fallback. Read `args` during rendering or view construction: a preparing reader grows in place, and only previously observed answer changes trigger subsequent block publication.

This package owns the generic fallback and the built-in shell/pwsh, read, read_image, write/edit, `apply_patch`, running `str_replace_editor` `create`/`str_replace`, grep/glob, web, todo, question, program source (`run_code`, `cua_run_code`), Office (`document_render`, `document_convert`, `document_recalculate`, and their earlier names `office_render`, `office_convert`, `office_recalculate` in older Sessions), and PTC dispatch presentations. Office rows open the input file from their path summary and, when expanded, show only the result's text blocks without rendered images; a result without text blocks uses the flattened generic output. The `apply_patch` row shares the write/edit component and the Edit title. Once `input` completes, its summary lists the files that `dsh-fs-patch` `parsePatch` reads from the patch, with a move as `source → destination`; a malformed patch has no summary. A lone added or updated file is one openable path. After a successful result, several files or a move render one link per added, updated, or moved-to file, while move sources and deleted files stay plain text; running and failed rows show the plain list. The row derives no diff while running, shows the applied hunks from settled `meta.diffs`, and a result whose metadata is marked stopped renders as an error with its failure text beside the known diffs. Structured cards derive directly from first-party raw event fields; Host `presentCall` and `presentResult` values never enter the Client. Running atomic rows share one left-to-right highlight across their titles, separators, summaries, and suffixes, while settled rows stay static. Running and settled foreground standard `bash`/`pwsh` and `terminal_send` calls use terminal cards at the root and in PTC dispatch children, subject to the same argument, result, and error checks. Persistent `bash`/`pwsh` calls use terminal cards only while running. Shell output ending in a recognized spill-policy notice uses expandable generic output in shell rows and generic output in Details; a displaced or omitted exit marker cannot establish success. A foreground `bash`/`pwsh` result ending in the marker of a command that outlived its timeout and continues as a background job uses expandable generic input and output in shell rows: the command was still running when the call returned, so the result carries no exit status. Settled persistent-shell results stay generic because reset and partial-output diagnostics do not always describe one process exit status; root persistent results are expandable. Valid explicit background `bash`/`pwsh` calls use the terminal Start presentation; a successful launch acknowledgement retains the command and cwd in a static command-only card without output or execution status. Launch failures retain generic arguments and errors, while background `terminal_send` stays generic. Inspect preserves the original arguments and acknowledgement; later job output is not attached to this card. Expanded terminal commands and background inputs wrap to the available width while preserving authored line breaks and selectable text; terminal output keeps its column-preserving layout. Only horizontal overflow adds a named keyboard focus target. Inspect is available when provided. The acknowledgement does not report the job's exit status. A native or PTC dispatch failure carrying an Auto mode result code keeps the call's summary in its collapsed row and shows one normalized not-executed reason or cause when expanded: `AUTO_REVIEW_DENIED` (rejected by Auto mode), `AUTO_REVIEW_STOPPED` (allowed but stopped because a sibling call was rejected; the row uses the stopped state), `AUTO_REVIEW_USER_REJECTED` (rejected by the user after the review could not run), and `AUTO_REVIEW_FAILED` (the review could not run); a missing or whitespace-only reason uses localized fallback text. `ui-skill` demonstrates a business-owned registration for `skill`.

Question rows pair answers with questions by id, using the tool result or the `userQuestions` projection for late replies. An answerable call has a button to reopen its panel. Once a late reply is in the agent Inbox, the row shows its submitted answers; “View answers” expands its read-only transcript while admission is pending. A settled call with answers opens the panel read-only. Closed calls without answers and invalid records offer no button. Cancelled and interrupted rows show their verdict without inventing answers. If no panel provider accepts the button action, it expands the row. Unsupported or ambiguous input falls back to flattened Tool text.

Answer-panel buttons belong to the question renderer. It composes `DisclosureRow` with its own action and transcript; generic `ToolRow` does not select or dispatch question actions.

File and URL controls declare context-menu targets through the scoped Markdown delegate. File targets carry their recorded path and line for both pointer and keyboard gestures.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The generic and Bash fallback IN/OUT cards share a label column across sections, preserving independent input and output scrolling.

The package realizes one dispatch rule: atomic Tool views are keyed by wire Tool name and registered by their owning business packages; this package only renders the tree and the fallback.

### Rendering contract

`ToolCallTree` receives one Tool node, Session `cwd`, and navigation callbacks. Each branch receives a stable block and memoizes its explicit phase props, so changing one subcall leaves unchanged sibling branches unrendered. It dispatches each tool by name through `tool.call.toolview`. Dispatched roots retain their recursive `subCalls`; preparation has no children. A call's `subCalls` render inside a `data-subcalls` container. Above `SUB_CALL_LIST_LIMIT` subcalls, the container mounts only the first `SUB_CALL_LIST_INITIAL` branches, followed by a `data-subcalls-omitted` button row; the omitted calls dispatch no toolview. Each activation of that row doubles the mounted count, up to every subcall. The count is local state of the `data-subcalls` container, so remounting the container resets it. A call whose tool has the `code` row variant renders a `data-program-call` header row, which carries the wire tool name and `data-state`. `sharedSubCallActivity` names the activity the call's direct subcalls share from a hard-coded map of built-in tool names and the `subagent_` name prefix, and the header row takes its title and icon from that activity; any other tool name has no activity. That row starts collapsed, or stays open without a toggle while the presentation policy's `programCallsOpen` is set, and mounts the call's own toolview and its `data-subcalls` container only while open, so a collapsed program call dispatches no toolview; a preparing program call has no disclosure. A collapsed program call mounts no row but its header row: the header row's title, icon, and count are the whole live report of what the program is doing, and `inline` thumbnails of the images its nested `read_image` calls returned and its nested `web_search` results name follow them in call order, outside the row's toggle. In a container of at most 580px, a failed or interrupted program call shows no thumbnails, so its state text stays whole. A description left with less than 32px leaves the row together with the separator before it. An open program call leaves the images to its nested rows. The program tools' own row, `SourceCodeRow`, omits the description because the header row shows it. The header row uses the same `useDisclosure` Hook as the other rows and resets with the enclosing Turn. Each root and mounted child wrapper preserves the `data-chat-anchor-key="call:<id>"` and `data-chat-call-id` DOM contract used for paging and selection. The Tool node keeps the same callId across all three stages.

Tool owner props forward Chat's stable `useDisclosure` Hook through root and nested calls. Rows invoke it where they own their expanded bodies, and a program call's branch does so because it renders that row together with its expanded body; other intermediate renderers do not subscribe. Each invocation has independent open state that resets when the enclosing Turn collapses, without replacing React identity. Presentation-mode switches preserve it. A program call's row is open while the work-details policy's `programCallsOpen` is set or its own disclosure is open, so leaving Verbose restores the user's choice.


Tool Definitions own the [lazy argument view](../../util/values/README.md). Rows choose their fields and update granularity through its readers, without a separate subscription or registration. Deltas append without scanning; frame-batched publication refreshes observed answers and replaces the block only when an answer changes. Card models that need dispatched arguments continue to read `argsRaw`.

### Cards


Every card is read in place in the call tree; there is no second, full-height presentation of a selected call. Row renderers share one pure card model for each terminal, read, diff, search, and web card, and the image card's gallery renders through the tool-owned `tool.call.images` slot, followed by the full recorded path and each attached image's pixel size (with the original size when downscaled) and byte count. While an image row is collapsed, the same slot draws its images as `inline` thumbnails at the end of the row, outside the row's toggle; without a plugin that fills the slot the row stays plain text. A collapsed `web_search` row whose card has images to load draws them the same way, through the root-scoped `conversation.images.content` Factory: each thumbnail is the image its tile loads, named by the tile's caption and linked to the source page. A `web_search` or `web_fetch` call that a program made uses the same web card and preview when its dispatch record carries the presentation metadata; the read, search, and diff cards serve root calls only. A search whose only input is an image of the conversation is summarized as "Image in this conversation", because the call names that image by a content id or a read-only path. These models validate raw call arguments, result content, failure state, persisted metadata, PTC dispatch `parentCallId`, and Session path facts. Unsupported or malformed inputs use flattened Tool result text. A file-path summary opens the file through the owner's `openFile`, which the chat view routes to the right Sidebar's text preview; `inspect` opens the trajectory view and is absent when that View is unavailable; cards then omit Inspect. Card-specific limits and fallback rules for the terminal, diff, read, search, and web cards remain in [the ui-primitives README](../ui-primitives/README.md); the image card's model in this package carries its own fallback rules.

Search cards treat an exact empty `include` as omitted; invalid types, whitespace-only values, negated filters, and comma-separated lists remain generic.

Chat diff cards keep nine rows before folding, enough for a file header, one removed/added pair, and three context lines on either side. The tool row shows the primitive's exact or coarse-replacement counts; the expanded card contains the diff body without a totals footer. Hovering the tool header colors its added count green and removed count red; both retain those colors while the card is expanded.

An Auto mode result takes precedence over keyed specialized views. Its generic row keeps the call's title and summary in the error or stopped state, replaces the expanded body with one localized output line, and normalizes the stored reason only for display: trim surrounding whitespace and collapse line separators to spaces (to `; ` between the rejected sibling calls a stopped call names), with localized fallback for an empty result. A program call keeps its description on its header row, which shows “Failed” or “Stopped” as for any other program call; its source code row is that generic row. Session and SDK error details keep the original reason.

Recorded tool details cover goal and schedule tools, Cordis inspection, Session event/search/trace queries, agent and teammate controls, background jobs, persistent terminals, and LSP navigation. These expanded bodies read successful logged results, preserve generic input/output for failures or unsupported data, and keep Inspect available. Dates include the viewer's time zone, and statuses reflect the call result rather than current session state. Agent control receipts display the recorded target agent name, or the Session id in historical calls. `wait_agent` shows a single waiting, ended, or timed-out header without a repeated summary; historical `noProgress` results keep their recorded explanation. Session traces preserve descendant indentation. LSP results open filesystem paths through the Host callback and display other URIs as text. The browser adapter consumes recorded producer text and JSON; Host service objects and presenter callbacks do not cross into the Client.

Expanded status dots and labels use static semantic colors. Catalog failure statuses are localized. Team task cards localize the `owner` field; Cordis inspection retains provider-owned field names. Receipt and job-output headers keep neutral text and omit the status while expanded. An interruption receipt confirms only that interruption was requested.

Terminal prompt labels use recorded result `cwd`. When a Bash or PowerShell call omits `description`, an absolute `cwd` in its result identifies a one-shot command. Without it, the result stays generic to avoid inferring an exit status for a persistent shell. Older successful root shell calls fall back to their original workspace and authored workdir; running calls show a directory only when their workdir is absolute. Terminal sends do not infer a process directory from the Session.

The terminal model uses `hasSpillNotice` from the browser-safe `@deepseek-ai/dsh-spill-policy/notice` entry, not an independent UI pattern. The [spill-policy README](../../spill/spill-policy/README.md#shared-notice-ownership) owns notice formatting and recognition. This check conservatively selects generic output; matching text cannot authenticate its source, and replay leaves recorded result bytes untouched.

### Declared optional capabilities

This package declares the optional `UserQuestionPanels` capability; `ui-user-questions` provides it. `reveal(sessionId, callId)` opens an answerable panel, and `review(sessionId, callId, record)` opens recorded answers read-only. The row reads the capability through `ctx.get('userQuestionPanels')` and keeps its transcript when no question UI is composed.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the conversation host, the view slots, and the card models.

- [ui-conversation](../ui-conversation/README.md) — the chat surface dispatching `tool-call` nodes to this package.
- [ui-primitives](../ui-primitives/README.md) — the output card atoms the built-in views compose.
- [ui-skill](../ui-skill/README.md) — a business-owned registration for the `skill` tool.
- [ui-user-questions](../ui-user-questions/README.md) — the question panels the `ask_user_question` row reopens.
- [Auto mode](../../experimental/auto-review/README.md) — the structured denial identity and user-visible reason owner.
- [Conversation subsystem](../../../docs/subsystems/conversation.md) — how a business-owned feature registers a Conversation node.
- [Web Client Slots](../../../docs/subsystems/slots.md) — the composition model behind the keyed slot.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package renders streamed tool identities and logged calls without changing model context.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the dispatch depth and the view ownership; they are current package constraints.

- **Subcall activities are a hard-coded map** — `sub-call-activity.ts` lists the built-in tool names per activity and matches the `subagent_` name prefix. The MCP-resource, worktree, and workspace-dependency tools have no activity, and neither has a tool that a plugin or MCP server adds, so a program call that uses one shows “Tool call”; tools cannot register an activity.
- **The Host excludes `run_code` from PTC mode program bindings** — production events produce one dispatch level; the recursive Runtime/UI contract supports nesting.
- **Historical nested relative locations** — Older PTC dispatches without presentation metadata do not infer relative file targets or command directories; absolute call paths remain usable.
- **First-party Tool views are colocated here** — they can move to their owning business packages independently through the keyed slot.
- **Web tool links always open a new tab** — the collapsed `web_fetch` URL and the expanded web card links ignore the `ui-chat` link-opening setting because Tool views receive no external-link callback.
- **Tool copy reuses the `ui-conversation` locale namespace** — tool titles, row chrome, and Cordis-free primitive labels use that dictionary; presenter models retain locale keys or data rather than rendered wording.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
