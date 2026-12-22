/**
 * Read-only CodeMirror instance; React owns its lifetime and the caller owns source loading. CodeMirror binds no
 * keys: the viewer plugin forwards the keys that `keys.ts` lists through `run`, and every other key keeps its browser
 * behavior.
 */
import { Compartment, EditorState, type Extension, StateEffect, StateField } from '@codemirror/state'
import {
  cursorCharLeft, cursorCharRight, cursorLineBoundaryBackward, cursorLineBoundaryForward, cursorLineDown, cursorLineUp,
  cursorPageDown, cursorPageUp, selectAll, selectCharLeft, selectCharRight, selectLineBoundaryBackward,
  selectLineBoundaryForward, selectLineDown, selectLineUp, selectPageDown, selectPageUp,
} from '@codemirror/commands'
import { Decoration, EditorView, drawSelection, lineNumbers } from '@codemirror/view'
import type { Command, DecorationSet } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { LanguageDescription } from '@codemirror/language'
import { closeSearchPanel, openSearchPanel, search, searchPanelOpen, selectNextOccurrence } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { CODE_HIGHLIGHT_EXTENSIONS, languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { diffExtensions } from './diff.ts'
import { grammarFor } from './grammar.ts'
import type { CodeKeyAction } from './keys.ts'
import { findPanel, findViewerNext, findViewerPrevious } from './search-panel.ts'

/** Duration of the `cm-code-viewer-reveal` animation in {@link editorTheme}. */
const MARK_FADE_MS = 2000

interface GithubPalette {
  readonly foreground: string
  readonly keyword: string
  readonly entity: string
  readonly constant: string
  readonly string: string
  readonly variable: string
  readonly tag: string
  readonly comment: string
  readonly invalid: string
}

/**
 * Paired GitHub Light Default / GitHub Dark Default syntax highlight rules (`primer/github-vscode-theme`, MIT),
 * sharing one Lezer tag table so light and dark modes stay structurally symmetric across all bundled grammars.
 */
function defineGithubHighlightStyle(palette: GithubPalette): HighlightStyle {
  return HighlightStyle.define([
    { tag: [tags.keyword, tags.operator, tags.operatorKeyword, tags.modifier], color: palette.keyword },
    {
      tag: [
        tags.function(tags.variableName), tags.function(tags.definition(tags.variableName)),
        tags.function(tags.propertyName), tags.function(tags.definition(tags.propertyName)), tags.labelName,
      ],
      color: palette.entity,
    },
    {
      tag: [
        tags.number, tags.bool, tags.atom, tags.null, tags.self, tags.propertyName, tags.definition(tags.propertyName),
        tags.color, tags.constant(tags.name), tags.constant(tags.definition(tags.variableName)),
        tags.standard(tags.name), tags.special(tags.variableName),
      ],
      color: palette.constant,
    },
    { tag: tags.heading, fontWeight: 'bold', color: palette.constant },
    { tag: [tags.string, tags.regexp, tags.special(tags.string), tags.processingInstruction, tags.url], color: palette.string },
    { tag: tags.link, color: palette.string, textDecoration: 'underline' },
    {
      tag: [
        tags.typeName, tags.className, tags.namespace, tags.macroName, tags.annotation,
        tags.definition(tags.variableName), tags.definition(tags.typeName), tags.changed,
      ],
      color: palette.variable,
    },
    { tag: [tags.tagName, tags.escape, tags.quote, tags.inserted], color: palette.tag },
    { tag: [tags.comment, tags.meta], color: palette.comment },
    { tag: [tags.invalid, tags.deleted], color: palette.invalid },
    { tag: [tags.variableName, tags.name, tags.character, tags.separator], color: palette.foreground },
    { tag: tags.strong, fontWeight: 'bold' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
  ])
}

const githubLightHighlightStyle = defineGithubHighlightStyle({
  foreground: '#1f2328',
  keyword: '#cf222e',
  entity: '#8250df',
  constant: '#0550ae',
  string: '#0a3069',
  variable: '#953800',
  tag: '#116329',
  comment: '#6e7781',
  invalid: '#82071e',
})

const githubDarkHighlightStyle = defineGithubHighlightStyle({
  foreground: '#e6edf3',
  keyword: '#ff7b72',
  entity: '#d2a8ff',
  constant: '#79c0ff',
  string: '#a5d6ff',
  variable: '#ffa657',
  tag: '#7ee787',
  comment: '#8b949e',
  invalid: '#ffa198',
})

function highlightTheme(dark: boolean): Extension {
  return [
    EditorView.darkTheme.of(dark),
    syntaxHighlighting(dark ? githubDarkHighlightStyle : githubLightHighlightStyle),
  ]
}

/**
 * CodeMirror structural theme scoped to the viewer's `EditorView`, binding gutters, selection, diff row markers, the
 * docked find bar, and line-reveal highlights to host design tokens while keeping `CodeViewer.module.css` free of
 * global `.cm-*` and `.tok-*` overrides.
 */
const editorTheme = EditorView.theme({
  '&.cm-editor': {
    height: '100%',
    color: 'var(--dsw-alias-label-primary)',
    background: 'transparent',
    font: 'var(--dsw-font-markdown-code-block)',
  },
  '&.cm-editor.cm-focused': {
    outline: 'none',
  },
  '&.cm-editor .cm-cursor': {
    borderLeftColor: 'var(--dsw-alias-label-primary)',
  },
  '&.cm-editor .cm-scroller': {
    flex: '1 1 auto',
    minHeight: '0',
    overflow: 'auto',
    font: 'inherit',
  },
  '&.cm-editor .cm-content': {
    padding: '12px 0',
  },
  '&.cm-editor .cm-line': {
    padding: '0 16px 0 8px',
  },
  "&.cm-editor [data-diff-line='meta']": {
    color: 'var(--dsw-alias-label-tertiary)',
  },
  "&.cm-editor [data-diff-line='hunk']": {
    color: 'var(--dsw-alias-label-secondary)',
  },
  // Translucent fills keep CodeMirror's `.cm-selectionLayer` behind `.cm-content` visible across changed lines.
  "&.cm-editor [data-diff-line='add']": {
    background: 'var(--dsw-alias-code-diff-added)',
    boxShadow: 'inset 3px 0 0 var(--dsw-alias-file-diff-added-marker)',
  },
  "&.cm-editor [data-diff-line='del']": {
    background: 'var(--dsw-alias-code-diff-deleted)',
    boxShadow: 'inset 3px 0 0 var(--dsw-alias-file-diff-deleted-marker)',
  },
  '&.cm-editor [data-diff-marker]': {
    marginInlineEnd: '1ch',
  },
  "&.cm-editor [data-diff-line='add'] [data-diff-marker]": {
    color: 'var(--dsw-alias-file-diff-added-marker)',
  },
  "&.cm-editor [data-diff-line='del'] [data-diff-marker]": {
    color: 'var(--dsw-alias-file-diff-deleted-marker)',
  },
  '&.cm-editor .cm-gutters': {
    border: '0',
    background: 'var(--dsw-alias-bg-base)',
    color: 'var(--dsw-alias-label-tertiary)',
  },
  '&.cm-editor .cm-lineNumbers .cm-gutterElement': {
    padding: '0 8px 0 16px',
  },
  '&.cm-editor .cm-selectionBackground, &.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--dsw-alias-bg-document-selection)',
  },
  '&.cm-editor .cm-content::selection, &.cm-editor .cm-content ::selection': {
    background: 'var(--dsw-alias-bg-document-selection)',
  },
  '&.cm-editor .cm-searchMatch': {
    background: 'var(--dsw-alias-bg-document-selection)',
  },
  '&.cm-editor .cm-searchMatch-selected': {
    background: 'var(--dsw-alias-bg-document-selection)',
    outline: '1px solid var(--dsw-alias-state-business-primary)',
  },
  // Docked above `.cm-scroller` so first-line matches stay uncovered at every scroll offset and pane width.
  '&.cm-editor .cm-panels, &.cm-editor .cm-panels-top': {
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-bg-layer-1)',
    borderTop: '0.5px solid var(--dsw-alias-border-l2)',
    borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
  },
  '&.cm-editor .cm-panel.cm-search': {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '4px',
    padding: '6px 16px',
    font: 'var(--dsw-font-markdown-small)',
  },
  '&.cm-editor .cm-panel.cm-search :is(input, button)': {
    margin: '0',
    font: 'inherit',
  },
  '&.cm-editor .cm-panel.cm-search [data-search-field]': {
    display: 'flex',
    flex: '1 1 160px',
    maxWidth: '360px',
    alignItems: 'center',
    gap: '2px',
    minWidth: '0',
    padding: '1px',
    background: 'var(--dsw-alias-bg-base)',
    border: '0.5px solid var(--dsw-alias-border-l2)',
    borderRadius: 'var(--dsw-radius-sm)',
  },
  "&.cm-editor .cm-panel.cm-search input[name='search']": {
    flex: '1 1 0',
    width: '0',
    minWidth: '0',
    padding: '3px 6px',
    color: 'inherit',
    background: 'transparent',
    border: '0',
    outline: '0',
  },
  '&.cm-editor .cm-panel.cm-search [data-search-count]': {
    flex: 'none',
    minWidth: '64px',
    marginRight: 'auto',
    padding: '0 4px',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap',
  },
  '&.cm-editor .cm-panel.cm-search button': {
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: '0',
    color: 'var(--dsw-alias-label-secondary)',
    background: 'transparent',
    border: '0',
    borderRadius: 'var(--dsw-radius-sm)',
    cursor: 'pointer',
  },
  '&.cm-editor .cm-panel.cm-search button:disabled': {
    opacity: '0.4',
    cursor: 'default',
  },
  "&.cm-editor .cm-panel.cm-search button[name='close']": {
    position: 'static',
  },
  '&.cm-editor .cm-panel.cm-search [data-search-field] button': {
    width: '22px',
    height: '22px',
    font: '500 11px/1 var(--dsw-font-family)',
  },
  "&.cm-editor .cm-panel.cm-search button[name='word']": {
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
  },
  "&.cm-editor .cm-panel.cm-search button[aria-pressed='true']": {
    color: 'var(--dsw-alias-state-business-primary)',
    background: 'var(--dsw-alias-interactive-bg-hover-accent)',
  },
  '&.cm-editor .cm-search [data-search-field]:has(input:focus-visible), &.cm-editor .cm-search button:focus-visible': {
    outline: '1px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))',
    outlineOffset: '-1px',
  },
  '&.cm-editor [data-code-viewer-mark]': {
    animation: 'cm-code-viewer-reveal 2s ease-in forwards',
  },
  '@keyframes cm-code-viewer-reveal': {
    '0%, 30%': { background: 'var(--dsw-alias-interactive-bg-hover-accent)' },
    to: { background: 'transparent' },
  },
  // Omit `&` inside `@media` blocks: `style-mod` substitutes the outer `@media` key for `&` and scopes bare selectors to the editor root.
  '@media (pointer: coarse)': {
    ".cm-panel.cm-search [data-search-field] input[name='search']": {
      fontSize: '16px',
    },
  },
  '@media (hover: hover)': {
    ".cm-panel.cm-search button:not(:disabled):not([aria-pressed='true']):hover": {
      background: 'var(--dsw-alias-interactive-bg-hover)',
    },
  },
})

/**
 * Strip CR before LF or at the end of a page so CodeMirror keeps the Host reader's line breaks without injecting
 * blank lines at CRLF page boundaries or rendering trailing CRs as extra visual line breaks.
 */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r(?=\n|$)/gu, '')
}

/** Resolve the code-language hint for an optional file path. */
function hintForPath(path?: string): string {
  if (path === undefined || path === '') return ''
  return languageForPath(path) ?? ''
}

let bundledGrammars: readonly LanguageDescription[] | undefined

/** Grammars bundled into `client.editor.js`, matching the `CODE_HIGHLIGHT_EXTENSIONS` selection in `tsdown.config.ts`. */
function getBundledGrammars(): readonly LanguageDescription[] {
  bundledGrammars ??= [...new Set(
    CODE_HIGHLIGHT_EXTENSIONS.flatMap((extension) => {
      const sample = `file.${extension}`
      const grammar = grammarFor(sample, hintForPath(sample))
      return grammar === null ? [] : [grammar]
    }),
  )]
  return bundledGrammars
}

const markLine = StateEffect.define<number>()
const lineMark = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    marks = marks.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (effect.is(markLine)) {
        marks = effect.value < 0 ? Decoration.none : Decoration.set([
          Decoration.line({ attributes: { 'data-code-viewer-mark': String(transaction.state.doc.lineAt(effect.value).number) } }).range(effect.value),
        ])
      }
    }
    return marks
  },
  provide: field => EditorView.decorations.from(field),
})

/** Focus the open find panel's query field and select its text without changing the query. */
function focusSearchField(view: EditorView): boolean {
  const field = view.dom.querySelector<HTMLInputElement>('.cm-search [main-field]')
  if (field === null) return false
  field.focus()
  field.select()
  return true
}

/** CodeMirror command of each forwarded key action; copying writes the clipboard outside the editor. */
const COMMANDS: Record<Exclude<CodeKeyAction, 'copy'>, Command> = {
  cursorCharLeft, selectCharLeft, cursorCharRight, selectCharRight, cursorLineUp, selectLineUp, cursorLineDown, selectLineDown,
  cursorPageUp, selectPageUp, cursorPageDown, selectPageDown,
  cursorLineBoundaryBackward, selectLineBoundaryBackward, cursorLineBoundaryForward, selectLineBoundaryForward,
  openSearchPanel, selectAll, selectNextOccurrence, focusSearchField, closeSearchPanel,
  findNext: findViewerNext, findPrevious: findViewerPrevious,
  // The document is read-only, so a paste changes nothing and never reads the clipboard.
  paste: () => true,
}

/** Initial source, localized chrome, color scheme, and optional state reporters. */
interface PreviewEditorOptions {
  readonly text: string
  readonly wrap: boolean
  readonly dark: boolean
  readonly phrases: Record<string, string>
  readonly label: string
  readonly path?: string | undefined
  readonly onHighlightFailure: () => void
  readonly onSearchOpenChange?: ((open: boolean) => void) | undefined
}

/** One mounted source document, including its selection, search query, and virtualized viewport. */
export class PreviewEditor {
  /** CodeMirror view used for source focus, search, and scroll ownership. */
  readonly view: EditorView
  private readonly wrapping = new Compartment()
  private readonly locale = new Compartment()
  private readonly language = new Compartment()
  private readonly highlighting = new Compartment()
  private readonly onHighlightFailure: () => void
  private destroyed = false
  private dark: boolean
  private text: string
  private wrap: boolean
  private phrases: Record<string, string>
  private path: string
  private hint: string
  private languageGeneration = 0
  private markTimer: ReturnType<typeof setTimeout> | undefined
  private cancelScrollRestore: (() => void) | undefined
  private readonly cancelOnInput = (): void => { this.cancelScrollRestore?.() }
  private readonly inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

  /** @param parent - mounted container. @param options - initial source and localized controls. */
  constructor(parent: HTMLElement, options: PreviewEditorOptions) {
    const initial = normalizeLineEndings(options.text)
    this.text = initial
    this.wrap = options.wrap
    this.dark = options.dark
    this.phrases = options.phrases
    this.onHighlightFailure = options.onHighlightFailure
    const onSearchOpenChange = options.onSearchOpenChange
    const path = options.path ?? ''
    const hint = hintForPath(options.path)
    this.path = path
    this.hint = hint
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initial,
        extensions: [
          EditorState.readOnly.of(true), EditorView.editable.of(false), EditorState.allowMultipleSelections.of(true),
          EditorState.lineSeparator.of('\n'),
          // Focus `.cm-content` instead of letting the browser focus `.cm-scroller` on gutter clicks.
          lineNumbers({
            domEventHandlers: {
              mousedown(view, _line, event) {
                event.preventDefault()
                view.contentDOM.focus()
                return true
              },
            },
          }),
          drawSelection(), lineMark,
          editorTheme,
          this.highlighting.of(highlightTheme(options.dark)),
          search({ createPanel: findPanel }),
          EditorView.updateListener.of((update) => {
            const open = searchPanelOpen(update.state)
            if (open !== searchPanelOpen(update.startState)) onSearchOpenChange?.(open)
          }),
          this.wrapping.of(options.wrap ? EditorView.lineWrapping : []),
          this.locale.of(this.localized(options.phrases, options.label)),
          this.language.of(hint === 'diff' ? diffExtensions : []),
        ],
      }),
    })
    for (const event of this.inputEvents) this.view.dom.addEventListener(event, this.cancelOnInput, { capture: true, passive: true })
    this.loadGrammar(path, hint, options.onHighlightFailure)
  }

  private localized(phrases: Record<string, string>, label: string) {
    return [EditorState.phrases.of(phrases), EditorView.contentAttributes.of({
      tabindex: '0', role: 'textbox', 'aria-readonly': 'true', 'aria-label': label,
    })]
  }

  private loadGrammar(path: string, hint: string, onHighlightFailure: () => void): void {
    const generation = ++this.languageGeneration
    const language = grammarFor(path, hint, getBundledGrammars())
    if (language === null) return
    void language.load().then((support) => {
      // Mount only the language parser and its languageData; LanguageSupport.support carries editing extensions
      // (such as Markdown's Enter/Backspace keymap and pasteURLAsLink) that bypass readOnly.
      if (!this.destroyed && this.languageGeneration === generation) {
        this.view.dispatch({ effects: this.language.reconfigure(support.language) })
      }
    }, (_error: unknown) => {
      // Source and search remain usable without the optional grammar.
      if (!this.destroyed && this.languageGeneration === generation) onHighlightFailure()
    })
  }

  /**
   * Append loaded pages without replacing the editor or its query; any other text change replaces the document.
   * @param options - current accumulated source, wrap and palette preferences, localized labels, and optional path.
   */
  update(options: Pick<PreviewEditorOptions, 'text' | 'wrap' | 'phrases' | 'label'>
    & Partial<Pick<PreviewEditorOptions, 'dark' | 'path' | 'onHighlightFailure'>>): void {
    const { state } = this.view
    const previous = this.text
    const effects: StateEffect<unknown>[] = []
    if (this.wrap !== options.wrap) {
      effects.push(this.wrapping.reconfigure(options.wrap ? EditorView.lineWrapping : []), markLine.of(-1))
    }
    const nextDark = options.dark ?? this.dark
    if (nextDark !== this.dark) {
      this.dark = nextDark
      effects.push(this.highlighting.reconfigure(highlightTheme(nextDark)))
    }
    const localeChanged = Object.entries(options.phrases).some(([key, value]) => this.phrases[key] !== value)
    if (localeChanged) effects.push(this.locale.reconfigure(this.localized(options.phrases, options.label)))
    let nextPath = this.path
    let nextHint = this.hint
    if ('path' in options) {
      nextPath = options.path ?? ''
      nextHint = hintForPath(options.path)
    }
    const languageChanged = nextPath !== this.path || nextHint !== this.hint
    if (languageChanged) {
      effects.push(this.language.reconfigure(nextHint === 'diff' ? diffExtensions : []))
    }
    const next = normalizeLineEndings(options.text)
    const appended = next.startsWith(previous)
    if (previous !== next || effects.length > 0) {
      this.view.dispatch({
        changes: appended
          ? { from: state.doc.length, insert: next.slice(previous.length) }
          : { from: 0, to: state.doc.length, insert: next },
        // A replaced document no longer holds the marked line.
        effects: appended ? effects : [...effects, markLine.of(-1)],
      })
    }
    this.text = next
    this.wrap = options.wrap
    this.phrases = options.phrases
    if (languageChanged) {
      this.path = nextPath
      this.hint = nextHint
      this.loadGrammar(nextPath, nextHint, options.onHighlightFailure ?? this.onHighlightFailure)
    }
  }

  /** Toggle the search panel: close it when open, otherwise open it and move focus to its query field. */
  toggleSearch(): void {
    if (searchPanelOpen(this.view.state)) closeSearchPanel(this.view)
    else openSearchPanel(this.view)
  }

  /**
   * Run the action of a key that the keyboard service forwarded to this editor.
   * @param action - action of the pressed key; the viewer performs `copy` itself with {@link PreviewEditor.copiedText}.
   */
  run(action: Exclude<CodeKeyAction, 'copy'>): void {
    COMMANDS[action](this.view)
  }

  /**
   * Read the text that CodeMirror's own copy handler places on the clipboard: the non-empty selection ranges joined by
   * line breaks, or, when every range is empty, each line holding a cursor once. The text comes from the editor state,
   * so it includes lines outside the rendered viewport.
   * @returns text to copy for the current selection.
   */
  copiedText(): string {
    const { state } = this.view
    const selected = state.selection.ranges.filter(range => !range.empty)
    if (selected.length > 0) return selected.map(range => state.sliceDoc(range.from, range.to)).join(state.lineBreak)
    const lines: string[] = []
    let last = 0
    for (const { from } of state.selection.ranges) {
      const line = state.doc.lineAt(from)
      if (line.number > last) lines.push(line.text)
      last = line.number
    }
    return lines.join(state.lineBreak)
  }

  /**
   * Reveal and mark a loaded line without moving keyboard focus; the mark clears after its CSS fade.
   * @param line - 1-based loaded source line.
   */
  revealLine = (line: number): void => {
    if (line < 1 || line > this.view.state.doc.lines) return
    this.cancelScrollRestore?.()
    const { from } = this.view.state.doc.line(line)
    this.view.dispatch({ effects: [markLine.of(from), EditorView.scrollIntoView(from, { y: 'start' })] })
    clearTimeout(this.markTimer)
    // Virtualized lines can leave the DOM before their fade ends, so the editor clears the mark itself.
    this.markTimer = setTimeout(() => { this.view.dispatch({ effects: markLine.of(-1) }) }, MARK_FADE_MS)
  }

  /**
   * Restore a saved vertical offset after viewport measurement.
   * @param top - saved vertical offset in pixels.
   */
  restoreScroll = (top: number): void => {
    this.cancelScrollRestore?.()
    let cancelled = false
    this.cancelScrollRestore = () => { cancelled = true }
    const request = {
      key: this,
      read: (view: EditorView) => ({
        top: Math.max(0, Math.min(top, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight)),
        current: view.scrollDOM.scrollTop,
      }),
      write: (position: { top: number; current: number }, view: EditorView) => {
        if (cancelled) return
        if (Math.abs(position.current - position.top) > 1) {
          view.scrollDOM.scrollTop = position.top
          // A new viewport can replace estimated wrapped-line heights with measured heights;
          // a scrollport that did not move cannot reach the target, so restoration stops.
          if (view.scrollDOM.scrollTop !== position.current) view.requestMeasure(request)
        }
      },
    }
    this.view.requestMeasure(request)
  }

  /** Release listeners and timers, and ignore a grammar that finishes after unmount. */
  destroy(): void {
    this.destroyed = true
    this.cancelScrollRestore?.()
    clearTimeout(this.markTimer)
    for (const event of this.inputEvents) this.view.dom.removeEventListener(event, this.cancelOnInput, true)
    this.view.destroy()
  }
}
