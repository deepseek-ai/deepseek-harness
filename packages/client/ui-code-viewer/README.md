---
description: "CodeMirror code viewer: provider of the code.viewer Component Factory with syntax highlighting, file-local search, copy controls, and optional in-place editing."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-code-viewer

English | [中文](README.zh.md)

## Summary

This package provides a reusable CodeMirror 6 viewer for the Web GUI as the root-scoped Component Factory `code.viewer`. Any UI plugin can render syntax-highlighted source code with line numbers, optional wrapping, incremental appends, file-local search, clipboard copy, and virtualized scroll/line navigation without importing CodeMirror directly. The viewer is read-only unless the caller passes `edit`. The web-app roster mounts this plugin so document previews and other surfaces share one lazy-loaded CodeMirror bundle.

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

`CodeViewerInput` accepts `code` (the source string), optional `path` (file path used for language detection and bundled grammar matching), `wrap` (default `false`), `partial` (shows the partial-content search notice while `true`), optional `edit` ([editing](#editing)), optional `retain` (keeps the edited text while its tab is hidden), `scrollportRef` (reports CodeMirror's `.cm-scroller` and `{ revealLine, restoreScroll, save }` handle, or `null` on unmount), and required `onLoadFailure` (invoked when the lazy editor chunk fails to load or mount, after which the viewer renders nothing so the caller can switch to its fallback view).

`retain` is `{ key, address, signal }`. When the viewer unmounts in edit mode, the plugin keeps its editor, with the unsaved text, undo history, selection, and search panel, for the next viewer that mounts with the same key and address. The editor is destroyed when `signal` aborts, when a viewer for another address mounts under the key, or when the plugin unloads. Without `retain`, or outside edit mode, unmounting destroys it.

<a id="editing"></a>
### Editing

With `edit` (`CodeViewerEditState`), the toolbar offers **Edit**, and in edit mode **Save** and **Exit edit mode** in place of **Copy**. The viewer owns the text being typed; the caller owns the file and the mode:

- `editing` selects the mode. The caller changes it in response to `onEnterEdit`, once `code` holds the complete text, and to `onExitEdit`. Leaving edit mode drops the typed text and shows `code` again.
- `onDirtyChange` reports when the text starts or stops differing from the last saved or loaded one, so undoing every change makes it clean again. The caller passes that state back as `dirty`, which shows a dot beside the language label.
- **Save** and Mod+S call `onSave(text)` while the text is dirty, no input method is composing, and none of `saving`, `loading`, and `conflict` is set. It resolves to `true` once the text is stored; the viewer then reports the text clean, unless more was typed meanwhile. Undo still reaches the changes made before the save.
- `saving` disables another **Save** while one is pending; typing goes on, and what is typed meanwhile stays unsaved. `loading` keeps the text from changing while a load that starts edit mode or replaces the edited text is pending. Neither moves or restyles the text. `conflict` disables **Save** until the caller has resolved an outside change; to overwrite it, the caller calls `save()` on the handle that `scrollportRef` reports, which saves through `onSave` all the same.
- `document` identifies the loaded document that `code` comes from. Another object replaces the text with `code` and clears the undo history, even when the text is the same, as after a reload. The caller keeps the object when it stores a save.

The editor keeps every carriage return of `code`, although the read-only view hides those at line ends. New and pasted line breaks are LF. Tab and Shift+Tab indent; Ctrl+M, or Shift+Option+M on macOS, switches them to moving the focus and back.

<a id="syntax-highlighting-diff-lines-search-and-copy"></a>
### Syntax highlighting, diff lines, search, and copy

The viewer displays line numbers, syntax highlighting, and a toolbar with the resolved language label, optional edit controls, **Find in file**, and **Copy**. **Copy** copies the entire current `code` string without line numbers, including lines outside the rendered viewport; a failed write shows a status notice until the next attempt. Incremental prefix updates append lines without resetting the search query, selection, or scroll offset.

`.tsx` and `.jsx` files use the TSX and JSX grammars, and `.zsh` files use the Shell grammar. Unified `.diff` and `.patch` files distinguish file and hunk headers, color added and deleted lines, and separate the original `+` and `-` markers from the text while preserving them for search and copy.

**Find in file** toggles a docked search bar above the source scroller so first-line matches remain visible. While the [keyboard service](../shortcuts/README.md) is mounted, the button's tooltip and `aria-keyshortcuts` name Mod+F unless an active command carries a user-saved Mod+F override, and the keyboard service captures the keys below (and line-number clicks focus the source) for the focused viewer; in the read-only view CodeMirror binds no keys itself. In edit mode CodeMirror's default keys handle typing, navigation, undo, redo, and the clipboard, and the keyboard service keeps the Find, Save, and Mod+D keys. Mod+/ and, on macOS, Mod+Shift+U remain app shortcuts, so no key toggles a comment or redoes a selection. In Web and on Linux, another command that the user binds to one of CodeMirror's keys does not run while the text has focus in edit mode. Mod is Command on macOS and Ctrl on other platforms. Held keys repeat. Composing input, keys already consumed by another handler, and keys pressed while a modal dialog is open are not forwarded. Without the keyboard service, only CodeMirror's keys in edit mode and the toolbar and find-panel buttons work.

| Focus | Keys | Action |
|---|---|---|
| Source | Mod+F | Open Find in file and focus its query field |
| Source | Mod+A | Select the whole document |
| Source | Mod+D | Add the next occurrence of the selection |
| Source | Mod+C | Copy the selection |
| Source | Mod+V | Paste in edit mode; the read-only view does nothing and does not read the clipboard |
| Source, Find panel | Mod+S | Save in edit mode |
| Source | Mod+Z; Mod+Shift+Z, or Ctrl+Y outside macOS | Undo and redo in edit mode |
| Source | Arrow keys, Home, End, PageUp, PageDown | Move the cursor; with Shift, extend the selection |
| Query field | Enter, Shift+Enter | Select the next or previous match |
| Find panel | Escape | Close the panel and return focus to the source |
| Find panel | Mod+F | Focus the query field and select its text |

Mod+C writes the selected ranges joined by line breaks, or each line holding a cursor when nothing is selected, read directly from the editor state so lines outside the viewport are included. Only **Find in file** (`codeViewer.find`) and **Save** (`codeViewer.save`) appear in the shortcut reference, as fixed Application rows while no user-saved override claims Mod+F or Mod+S; the remaining combinations stay available to editable commands.

The find panel offers toggles for match case, whole word, and regular expression, plus a match count (up to 10,000, showing `10000+` for larger totals, or `?` when the selection is outside the first 10,000 matches or does not match) and previous, next, and close buttons (previous and next disable while no match exists). Within the first 10,000 counted matches, plain-text and regular-expression queries both count and navigate non-empty, non-overlapping matches in forward and reverse order while skipping zero-length matches; when navigation steps past the 10,000th cached match (or wraps before the first match in a `10000+` document), next and previous delegate to `@codemirror/search`'s `findNext` and `findPrevious` commands. Whole-word matching reads word characters from the language at the main selection head and recounts when the selection enters an embedded language with different word characters.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client/index.ts` registers the `codeViewer` locale dictionaries across all eight shipped locales, keeps the editors of viewers that pass `retain` and unmount in edit mode, and installs the root-scoped `code.viewer` Factory via `ctx.slots.registerFactory()`, exposing only `inject` and `apply` as runtime exports. When the optional `theme` service mounts, `ctx.inject(['theme'], ...)` synchronizes `active.colorScheme` (`'light' | 'dark'`, defaulting to `'light'` when absent) from `ctx.theme.getTheme()` and `theme/change` through an injected snapshot hook. When the optional `shortcuts` service mounts, `ctx.inject(['shortcuts'], ...)` registers the fixed `codeViewer.find` and `codeViewer.save` rows and publishes their keycaps whenever no active command holds a user-saved Mod+F or Mod+S override, handles Escape inside `.cm-search` on the editor root before document-level dismiss listeners run, and attaches `observeFixedInput` to dispatch actions resolved by `keys.ts` to the mounted editor holding focus.

`LazyCodeViewer.tsx` wraps `code-viewer.tsx` (`CodeViewer`) with `React.lazy` and `Suspense`, rendering a centered 28px ongoing `StateDot` (`role="status"`, `data-code-viewer-loading`) during the initial chunk load and resetting the lazy wrapper on chunk failure so later mounts retry cleanly. `code-viewer.tsx` owns the toolbar, status notices (`code-viewer.module.css`), and `PreviewEditor` lifecycle, while `LazyCodeViewer.module.css` holds only the startup loading indicator rule. `editor.ts` scopes all CodeMirror chrome, diff row colors, docked find-bar styles, and `[data-code-viewer-mark]` line-reveal animations inside `EditorView.theme(...)`, switches one `EditorView` between the extensions of the read-only view and of edit mode, holds the text during a load without changing its appearance, compares the document with the last saved one to report unsaved changes, switches syntax highlighting between paired GitHub Light Default and GitHub Dark Default `HighlightStyle` palettes as the injected `colorScheme` changes, focuses `.cm-content` on line-number presses, normalizes CRLF endings, pins `EditorState.lineSeparator` to `\n`, and loads extensions on demand through `grammar.ts`. `grammar.ts` maps canonical language ids from [code-language](../../util/code-language/README.md) (plus `tsx` and `jsx`, and `diff` for `diff.ts`) to memoized dynamic `import()` loaders (`LAZY_GRAMMARS`), mounting only each grammar's `language` parser (`StreamLanguage.define(...)` or `LanguageSupport.language`) so language-specific editing keymaps and paste handlers stay disabled. `tsdown.config.ts` consolidates the viewer UI and shared CodeMirror core runtime into `lib/client.code-viewer.js` and assigns deterministic `lib/client.<stem>.js` chunk names (`lib/client.diff.js`, `lib/client.lang-*.js`, `lib/client.mode-*.js`, `lib/client.lezer-lr.js`, and `lib/client.codemirror-autocomplete.js`) so every lazy grammar compiles to a `require.async` chunk sharing one CodeMirror state identity. The node half (`src/index.ts`) exports a no-op `apply()` so the pure UI plugin can register in the Host Loader.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-sidebar-documentpreview](../ui-sidebar-documentpreview/README.md) — uses `code.viewer` for source files and ordinary text in the Sidebar. It shows an error if the viewer is unavailable.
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

- **Only languages in the explicit grammar map are highlighted.** `grammar.ts` registers lazy dynamic `import()` loaders (`LAZY_GRAMMARS`) for the languages in the [code-language table](../../util/code-language/README.md) that have a CodeMirror 6 or legacy-mode parser (plus `diff.ts` row decorations for `.diff` and `.patch`), splitting each into its own on-demand chunk. Suffixes without a CodeMirror parser in `LAZY_GRAMMARS` (or paths outside the code-language table) render unhighlighted source; a chunk load failure displays a notice while search and copy remain usable.
- **Regular-expression search can stall the page.** Search runs the browser's `RegExp` over all loaded content without a time limit, so patterns with catastrophic backtracking block the page while recounting or navigating matches.
- **Navigation past the first 10,000 matches uses CodeMirror's local search commands.** The find panel caches up to 10,000 non-empty, non-overlapping matches (`10000+` when more exist); once navigation steps beyond that cached prefix (or wraps backwards past the first match into an uncached tail), Next and Previous delegate to `@codemirror/search`'s `findNext` and `findPrevious` rather than materializing a full-document match list, so overlapping literal matches, zero-length regex matches, and chunked reverse regex scans in the uncached range follow CodeMirror's native behavior.
- **Keys match physical positions.** Like the keyboard service, the viewer matches `KeyboardEvent.code`, so Mod+F, Mod+S, Mod+A, Mod+D, Mod+C, and Mod+V follow US physical key positions across keyboard layouts.
- **Unified diffs highlight rows rather than inner language tokens.** `.diff` and `.patch` previews style file headers, hunk headers, `+`/`-` markers, and added or deleted row fills without tokenizing the embedded source language inside diff lines.
- **Syntax palette differs from chat code blocks.** The viewer uses paired GitHub Light Default and GitHub Dark Default `HighlightStyle` palettes (defaulting to light when no theme service is mounted), so token colors differ from chat and tool-card code blocks styled with `--shiki-token-*` variables.
- **No replace control.** The find panel searches only, in edit mode too.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
