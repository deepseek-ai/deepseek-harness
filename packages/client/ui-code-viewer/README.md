---
description: "Read-only CodeMirror code viewer: provider of the code.viewer Component Factory with syntax highlighting, file-local search, and copy controls."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-code-viewer

English | [中文](README.zh.md)

## Summary

This package provides a reusable read-only CodeMirror 6 viewer for the Web GUI as the root-scoped Component Factory `code.viewer`. Any UI plugin can render syntax-highlighted source code with line numbers, optional wrapping, incremental appends, file-local search, clipboard copy, and virtualized scroll/line navigation without importing CodeMirror directly. The web-app roster mounts this plugin so document previews and other surfaces share one lazy-loaded CodeMirror bundle.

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

Compose the web-app bundle or include `@deepseek-ai/dsh-client-ui-code-viewer` in the client roster. Callers import this package type-only (`import type {} from '@deepseek-ai/dsh-client-ui-code-viewer/client'`) and render occurrences through `renderFactorySlot('code.viewer', props, { fallback })`.

`CodeViewerInput` accepts `code` (the source string), optional `path` (file path used for language detection and bundled grammar matching), `wrap` (default `false`), `partial` (shows the partial-content search notice while `true`), `scrollportRef` (reports CodeMirror's `.cm-scroller` and `{ revealLine, restoreScroll }` navigation handle, or `null` on unmount), and required `onLoadFailure` (invoked when the lazy editor chunk fails to load or mount, after which the viewer renders nothing so the caller can switch to its fallback view). Configure the plugin entry's optional volatile `maxDiffHighlightLength` field (default `30000`, `0` to disable inner diff syntax highlighting; see the [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-client-ui-code-viewer)) to control the per-side character ceiling for synchronous unified-diff hunk tokenization.

<a id="syntax-highlighting-diff-lines-search-and-copy"></a>
### Syntax highlighting, diff lines, search, and copy

The viewer displays line numbers, syntax highlighting, and a toolbar with the resolved language label, **Find in file**, and **Copy**. **Copy** copies the entire current `code` string without line numbers, including lines outside the rendered viewport; a failed write shows a status notice until the next attempt. Incremental prefix updates append lines without resetting the search query, selection, or scroll offset.

`.tsx` and `.jsx` files use the TSX and JSX grammars, and `.zsh` files use the Shell grammar. Unified `.diff` and `.patch` files distinguish file and hunk headers, color added and deleted lines, and separate the original `+` and `-` markers from the text while preserving them for search and copy. In each hunk of a patch, when the file header's path matches a bundled grammar, the viewer highlights old-side and new-side code up to `maxDiffHighlightLength` characters (default 30,000) per side separately; when the new side exceeds the limit in an insertion-only hunk, an old side within the limit still highlights the unchanged context lines, and oversized sides keep their diff row colors without token highlighting.

**Find in file** toggles a docked search bar above the source scroller so first-line matches remain visible. While the [keyboard service](../shortcuts/README.md) is mounted, the button's tooltip and `aria-keyshortcuts` name Mod+F unless an active command carries a user-saved Mod+F override, and the keyboard service captures the keys below (and line-number clicks focus the source) for the focused viewer; CodeMirror binds no keys itself. Mod is Command on macOS and Ctrl on other platforms. Held keys repeat. Composing input, keys already consumed by another handler, and keys pressed while a modal dialog is open are not forwarded. Without the keyboard service, the viewer offers no keyboard actions while toolbar and find-panel buttons continue working.

| Focus | Keys | Action |
|---|---|---|
| Source | Mod+F | Open Find in file and focus its query field |
| Source | Mod+A | Select the whole document |
| Source | Mod+D | Add the next occurrence of the selection |
| Source | Mod+C | Copy the selection |
| Source | Mod+V | Nothing: the source is read-only, and the clipboard is not read |
| Source | Arrow keys, Home, End, PageUp, PageDown | Move the cursor; with Shift, extend the selection |
| Query field | Enter, Shift+Enter | Select the next or previous match |
| Find panel | Escape | Close the panel and return focus to the source |
| Find panel | Mod+F | Focus the query field and select its text |

Mod+C writes the selected ranges joined by line breaks, or each line holding a cursor when nothing is selected, read directly from the editor state so lines outside the viewport are included. Only **Find in file** (`codeViewer.find`) appears in the shortcut reference as a fixed Application row while unclaimed by a user-saved Mod+F override, leaving the remaining combinations available to editable commands and yielding Mod+F to existing user bindings.

The find panel offers toggles for match case, whole word, and regular expression, plus a match count (up to 1,000, showing `1000+` for larger totals, or `?` when the selection is outside the first 1,000 matches or does not match) and previous, next, and close buttons (previous and next disable while no match exists). Within the 1,000-match count limit, plain-text and regular-expression queries both count and navigate non-empty, non-overlapping matches in forward and reverse order while skipping zero-length matches; when a document exceeds 1,000 matches (`1000+`), next and previous delegate directly to `@codemirror/search`'s `findNext` and `findPrevious` commands. Whole-word matching reads word characters from the language at the main selection head and recounts when the selection enters an embedded language with different word characters.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client/index.ts` registers the `codeViewer` locale dictionaries across all eight shipped locales, tracks the volatile `maxDiffHighlightLength` synced from `src/index.ts`, and installs the root-scoped `code.viewer` Factory via `ctx.slots.registerFactory()`, exposing only `inject` and `apply` as runtime exports. When the optional `theme` service mounts, `ctx.inject(['theme'], ...)` synchronizes `active.colorScheme` (`'light' | 'dark'`, defaulting to `'light'` when absent) from `ctx.theme.getTheme()` and `theme/change` through an injected snapshot hook. When the optional `shortcuts` service mounts, `ctx.inject(['shortcuts'], ...)` registers the fixed `codeViewer.find` row and publishes its keycaps whenever no active command holds a user-saved Mod+F override, handles Escape inside `.cm-search` on the editor root before document-level dismiss listeners run, and attaches `observeFixedInput` to dispatch actions resolved by `keys.ts` to the mounted editor holding focus.

`CodeViewer.tsx` lazy-loads `editor.ts` on first use and caches the loaded module for subsequent mounts. During initial chunk loading it renders a centered 28px ongoing `StateDot` with `role="status"` and `data-code-viewer-loading`. `editor.ts` scopes all CodeMirror chrome, diff row colors, docked find-bar styles, and `[data-code-viewer-mark]` line-reveal animations inside `EditorView.theme(...)` (leaving `CodeViewer.module.css` strictly for the React toolbar and notice shell), switches syntax highlighting between CodeMirror's `defaultHighlightStyle` and `@codemirror/theme-one-dark`'s `oneDarkHighlightStyle` as the injected `colorScheme` changes, reconfigures `maxDiffHighlightLengthFacet` in place, focuses `.cm-content` on line-number presses, normalizes CRLF endings, pins `EditorState.lineSeparator` to `\n`, guards document mutations with `EditorState.changeFilter` + an internal annotation, and mounts only `support.language` from loaded grammars so language-specific editing keymaps and paste handlers stay disabled. `tsdown.config.ts` bundles CodeMirror and every `@codemirror/language-data` grammar selected by [code-language](../../util/code-language/README.md) into a single lazy `lib/client.editor.js` chunk with third-party license notices preserved, replacing unselected grammars with a throwing stub. The node half (`src/index.ts`) declares the `Config` schema (`maxDiffHighlightLength`, default `30000`) for the Host Loader.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-sidebar-documentpreview](../ui-sidebar-documentpreview/README.md) — consumes `code.viewer` for Sidebar code file previews and falls back to plain text on absence or load failure.
- [code-language](../../util/code-language/README.md) — filename-suffix table used to resolve language identifiers and select bundled grammars.
- [shortcuts](../shortcuts/README.md) — application keyboard service that forwards focus-scoped keys and publishes the shortcut reference.
- [ui-slots](../ui-slots/README.md) — reusable Component Factory registration and rendering primitives.

-----

<a id="model-experience"></a>
## Model Experience

None, as the code viewer is browser-only presentation; nothing here registers a tool, prompt section, or Session event, and nothing reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **All selected grammars load on first use.** `client.editor.js` bundles CodeMirror with each `@codemirror/language-data` grammar that a suffix in the [code-language table](../../util/code-language/README.md) selects; the build replaces other grammars with a module that throws. If no bundled grammar matches the filename, the editor renders unhighlighted source; a grammar load failure displays a notice while search and copy remain usable.
- **Regular-expression search can stall the page.** Search runs the browser's `RegExp` over all loaded content without a time limit, so patterns with catastrophic backtracking block the page while recounting or navigating matches.
- **Navigation beyond 1,000 matches uses CodeMirror's local search commands.** When a query matches more than 1,000 non-empty ranges (`1000+`), Next and Previous delegate to `@codemirror/search`'s `findNext` and `findPrevious` rather than materializing a full-document match list, so overlapping literal matches, zero-length regex matches, and chunked reverse regex scans follow CodeMirror's native behavior.
- **Keys match physical positions.** Like the keyboard service, the viewer matches `KeyboardEvent.code`, so Mod+F, Mod+A, Mod+D, Mod+C, and Mod+V follow US physical key positions across keyboard layouts.
- **Syntax palette differs from chat code blocks.** The viewer uses CodeMirror's `defaultHighlightStyle` in light mode and `@codemirror/theme-one-dark` in dark mode (defaulting to light when no theme service is mounted), so token colors differ from chat and tool-card code blocks styled with `--shiki-token-*` variables.
- **Read-only presentation only.** The viewer does not support editing, replace controls, or persisting search state across remounts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
