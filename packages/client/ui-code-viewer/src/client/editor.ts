/**
 * CodeMirror instance of one viewer; React owns its lifetime and the caller owns loading and saving. In a read-only
 * viewer CodeMirror binds no keys: the viewer plugin forwards the keys that `keys.ts` lists through `run`, and every
 * other key keeps its browser behavior. In edit mode CodeMirror's own keymaps handle typing, movement, and undo.
 */
import { type ChangeSpec, Compartment, EditorState, type Extension, StateEffect, StateField, type Text } from '@codemirror/state'
import {
  cursorCharLeft, cursorCharRight, cursorLineBoundaryBackward, cursorLineBoundaryForward, cursorLineDown, cursorLineUp,
  cursorPageDown, cursorPageUp, defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, redoSelection, selectAll,
  selectCharLeft, selectCharRight, selectLineBoundaryBackward, selectLineBoundaryForward, selectLineDown, selectLineUp,
  selectPageDown, selectPageUp, toggleComment,
} from '@codemirror/commands'
import {
  Decoration, EditorView, crosshairCursor, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, keymap,
  lineNumbers, rectangularSelection,
} from '@codemirror/view'
import type { Command, DecorationSet, KeyBinding } from '@codemirror/view'
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import {
  closeSearchPanel, highlightSelectionMatches, openSearchPanel, search, searchPanelOpen, selectNextOccurrence,
} from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { grammarForPath } from './grammar.ts'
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
 * docked find bar, and line-reveal highlights to host design tokens while keeping `LazyCodeViewer.module.css` and
 * `code-viewer.module.css` free of global `.cm-*` and `.tok-*` overrides.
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
  '&.cm-editor .cm-activeLine, &.cm-editor .cm-activeLineGutter': {
    background: 'var(--dsw-alias-interactive-bg-hover)',
  },
  '&.cm-editor .cm-selectionMatch': {
    background: 'var(--dsw-alias-bg-document-selection)',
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
 * blank lines at CRLF page boundaries or rendering trailing CRs as extra visual line breaks. Edit mode keeps every CR,
 * because one that is missing here would also be missing from the saved file.
 */
function shownText(text: string, editing: boolean): string {
  return editing ? text : text.replace(/\r(?=\n|$)/gu, '')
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

/** CodeMirror command of each forwarded key action; the viewer copies and saves itself. */
const COMMANDS: Record<Exclude<CodeKeyAction, 'copy' | 'save'>, Command> = {
  cursorCharLeft, selectCharLeft, cursorCharRight, selectCharRight, cursorLineUp, selectLineUp, cursorLineDown, selectLineDown,
  cursorPageUp, selectPageUp, cursorPageDown, selectPageDown,
  cursorLineBoundaryBackward, selectLineBoundaryBackward, cursorLineBoundaryForward, selectLineBoundaryForward,
  openSearchPanel, selectAll, selectNextOccurrence, focusSearchField, closeSearchPanel,
  findNext: findViewerNext, findPrevious: findViewerPrevious,
  // Forwarded only to a read-only document, so a paste changes nothing and never reads the clipboard.
  paste: () => true,
}

/** Editing commands left unbound, because their keys run app shortcuts: Mod+/, and Mod+Shift+U on macOS. */
const APP_SHORTCUTS = new Set<KeyBinding['run']>([toggleComment, redoSelection])

/** Whether the text can change now. This changes nothing on screen, so a load that locks the text moves nothing. */
function writableExtensions(writable: boolean): Extension {
  return [EditorState.readOnly.of(!writable), EditorView.contentAttributes.of({ 'aria-readonly': String(!writable) })]
}

/** Appearance, input handling, and keys of edit mode. */
function editModeExtensions(editing: boolean): Extension {
  if (!editing) return EditorView.editable.of(false)
  return [
    EditorView.editable.of(true), EditorView.clipboardInputFilter.of(text => text.replaceAll('\r\n', '\n')),
    indentOnInput(), bracketMatching(), highlightActiveLine(), highlightActiveLineGutter(), highlightSelectionMatches(),
    dropCursor(), rectangularSelection(), crosshairCursor(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab].filter(({ run }) => !APP_SHORTCUTS.has(run))),
    // CodeMirror binds this key on macOS and Linux only.
    keymap.of([{ key: 'Mod-Shift-z', run: redo, preventDefault: true }]),
  ]
}

/** Source, localized chrome, color scheme, edit mode, and optional state reporters. */
interface PreviewEditorOptions {
  readonly text: string
  readonly wrap: boolean
  readonly dark: boolean
  readonly editing?: boolean | undefined
  /** Whether a pending load that replaces the edited text keeps it from changing. */
  readonly locked?: boolean | undefined
  /** Loaded document that `text` comes from; another object replaces the edited text and its undo history. */
  readonly document?: object | undefined
  readonly phrases: Record<string, string>
  readonly label: string
  readonly path?: string | undefined
  readonly onHighlightFailure: () => void
  readonly onSearchOpenChange?: ((open: boolean) => void) | undefined
  /** Reports that the edited text started or stopped differing from the last saved or loaded one. */
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined
  /** Stores the edited text, and resolves to whether it did. */
  readonly onSave?: ((text: string) => Promise<boolean> | boolean) | undefined
}

/** One source document, including its selection, search query, virtualized viewport, and edits. */
export class PreviewEditor {
  /** CodeMirror view used for source focus, search, editing, and scroll ownership. */
  readonly view: EditorView
  private readonly wrapping = new Compartment()
  private readonly locale = new Compartment()
  private readonly language = new Compartment()
  private readonly highlighting = new Compartment()
  private readonly editMode = new Compartment()
  private readonly writable = new Compartment()
  private readonly undoHistory = new Compartment()
  private onHighlightFailure: () => void
  private onSearchOpenChange: PreviewEditorOptions['onSearchOpenChange']
  private onDirtyChange: PreviewEditorOptions['onDirtyChange']
  private onSave: PreviewEditorOptions['onSave']
  private editing: boolean
  private locked: boolean
  private document: object | undefined
  private savedDoc: Text
  private dirty = false
  private destroyed = false
  private dark: boolean
  private text: string
  private wrap: boolean
  private phrases: Record<string, string>
  private path: string
  private languageGeneration = 0
  private markTimer: ReturnType<typeof setTimeout> | undefined
  private cancelScrollRestore: (() => void) | undefined
  private readonly cancelOnInput = (): void => { this.cancelScrollRestore?.() }
  private readonly inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

  /** @param parent - mounted container. @param options - initial source and localized controls. */
  constructor(parent: HTMLElement, options: PreviewEditorOptions) {
    this.editing = options.editing === true
    this.locked = options.locked === true
    this.document = options.document
    const initial = shownText(options.text, this.editing)
    this.text = initial
    this.wrap = options.wrap
    this.dark = options.dark
    this.phrases = options.phrases
    this.onHighlightFailure = options.onHighlightFailure
    this.onSearchOpenChange = options.onSearchOpenChange
    this.onDirtyChange = options.onDirtyChange
    this.onSave = options.onSave
    const path = options.path ?? ''
    this.path = path
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initial,
        extensions: [
          this.editMode.of(editModeExtensions(this.editing)),
          this.writable.of(writableExtensions(this.isWritable())),
          this.undoHistory.of(this.editing ? history() : []),
          EditorState.allowMultipleSelections.of(true), EditorState.lineSeparator.of('\n'),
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
            if (open !== searchPanelOpen(update.startState)) this.onSearchOpenChange?.(open)
            if (update.docChanged) this.reportDirty()
          }),
          this.wrapping.of(options.wrap ? EditorView.lineWrapping : []),
          this.locale.of(this.localized(options.phrases, options.label)),
          this.language.of([]),
        ],
      }),
    })
    this.savedDoc = this.view.state.doc
    for (const event of this.inputEvents) this.view.dom.addEventListener(event, this.cancelOnInput, { capture: true, passive: true })
    this.loadGrammar(path)
  }

  private isWritable(): boolean {
    return this.editing && !this.locked
  }

  /**
   * Read whether edit mode is on.
   * @returns true from the start to the end of edit mode.
   */
  isEditing(): boolean {
    return this.editing
  }

  /**
   * Read whether the search panel shows.
   * @returns true while it is open.
   */
  isSearchOpen(): boolean {
    return searchPanelOpen(this.view.state)
  }

  private reportDirty(stored = false): void {
    const dirty = this.editing && !this.view.state.doc.eq(this.savedDoc)
    if (dirty === this.dirty && !stored) return
    this.dirty = dirty
    this.onDirtyChange?.(dirty)
  }

  /**
   * Hand the edited text to `onSave`, and end the undo group so that undoing later typing stops at this text. Once it is
   * stored, the editor is clean unless more was typed meanwhile.
   */
  save: () => void = (): void => {
    this.view.dispatch({ annotations: isolateHistory.of('full') })
    const { doc } = this.view.state
    void Promise.resolve(this.onSave?.(doc.toString())).then((stored) => {
      if (stored !== true) return
      this.savedDoc = doc
      // The caller counts the text as unsaved until it hears how it compares with the stored one.
      this.reportDirty(true)
    })
  }

  /** Take the editor out of the page without destroying it, for {@link attach} to put it back later. */
  detach(): void {
    this.cancelScrollRestore?.()
    clearTimeout(this.markTimer)
    this.view.dispatch({ effects: markLine.of(-1) })
    this.view.dom.remove()
  }

  /**
   * Put a detached editor into another container.
   * @param parent - mounted container.
   * @param options - current source and presentation, which replace the ones of the previous container.
   */
  attach(parent: HTMLElement, options: PreviewEditorOptions): void {
    parent.append(this.view.dom)
    this.update(options)
    this.view.requestMeasure()
  }

  /** Focus the text as edit mode starts, unless the user has moved on to another control. */
  private focusText(): void {
    const { activeElement, body } = this.view.dom.ownerDocument
    const viewer = this.view.dom.closest('[data-code-viewer]')
    if (activeElement !== body && (!viewer?.contains(activeElement) || activeElement?.closest('.cm-search'))) return
    this.view.focus()
  }

  private localized(phrases: Record<string, string>, label: string) {
    return [EditorState.phrases.of(phrases), EditorView.contentAttributes.of({
      tabindex: '0', role: 'textbox', 'aria-label': label,
    })]
  }

  private loadGrammar(path: string): void {
    const generation = ++this.languageGeneration
    const load = grammarForPath(path)
    if (load === undefined) return
    void load().then((extension) => {
      if (!this.destroyed && this.languageGeneration === generation) {
        this.view.dispatch({ effects: this.language.reconfigure(extension) })
      }
    }, (_error: unknown) => {
      // Source and search remain usable without the optional grammar or diff decoration.
      if (!this.destroyed && this.languageGeneration === generation) this.onHighlightFailure()
    })
  }

  /**
   * Append loaded pages without replacing the editor or its query; any other text change replaces the document. In edit
   * mode the edited text stays until edit mode ends or another `document` is loaded, and either also drops the undo history.
   * @param options - current accumulated source, wrap and palette preferences, localized labels, optional path, and edit mode.
   */
  update(options: Pick<PreviewEditorOptions, 'text' | 'wrap' | 'phrases' | 'label'> & Partial<PreviewEditorOptions>): void {
    const { state } = this.view
    this.onHighlightFailure = options.onHighlightFailure ?? this.onHighlightFailure
    this.onSearchOpenChange = options.onSearchOpenChange ?? this.onSearchOpenChange
    this.onDirtyChange = options.onDirtyChange ?? this.onDirtyChange
    this.onSave = options.onSave ?? this.onSave
    const wasEditing = this.editing
    const wasWritable = this.isWritable()
    this.editing = options.editing === true
    this.locked = options.locked === true
    const keepsEdits = wasEditing && this.editing && options.document === this.document
    const previous = wasEditing && !keepsEdits ? state.doc.toString() : this.text
    const next = keepsEdits ? previous : shownText(options.text, this.editing)
    const appended = !wasEditing && next.startsWith(previous)
    const replaced = !appended && previous !== next
    const effects: StateEffect<unknown>[] = []
    if (this.editing !== wasEditing) effects.push(this.editMode.reconfigure(editModeExtensions(this.editing)))
    if (this.isWritable() !== wasWritable) effects.push(this.writable.reconfigure(writableExtensions(this.isWritable())))
    if (wasEditing && !keepsEdits) effects.push(this.undoHistory.reconfigure([]))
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
    const nextPath = 'path' in options ? (options.path ?? '') : this.path
    const languageChanged = nextPath !== this.path
    if (languageChanged) {
      effects.push(this.language.reconfigure([]))
    }
    const starts = this.editing && !keepsEdits
    if (starts) this.savedDoc = state.toText(next)
    let changes: ChangeSpec = []
    if (appended) changes = { from: state.doc.length, insert: next.slice(previous.length) }
    // A replaced document no longer holds the marked line.
    if (replaced) {
      changes = { from: 0, to: state.doc.length, insert: next }
      effects.push(markLine.of(-1))
    }
    if (previous !== next || effects.length > 0) {
      const { scrollTop } = this.view.scrollDOM
      const { head } = state.selection.main
      this.view.dispatch({ changes, effects, ...wasEditing && replaced ? { selection: { anchor: Math.min(head, next.length) } } : {} })
      if (wasEditing && replaced) this.restoreScroll(scrollTop)
    }
    // A history that starts only now cannot undo the text it starts from.
    if (starts) this.view.dispatch({ effects: this.undoHistory.reconfigure(history()) })
    this.reportDirty()
    if (this.editing && !wasEditing) this.focusText()
    this.document = options.document
    this.text = next
    this.wrap = options.wrap
    this.phrases = options.phrases
    if (languageChanged) {
      this.path = nextPath
      this.loadGrammar(nextPath)
    }
  }

  /** Toggle the search panel: close it when open, otherwise open it and move focus to its query field. */
  toggleSearch(): void {
    if (searchPanelOpen(this.view.state)) closeSearchPanel(this.view)
    else openSearchPanel(this.view)
  }

  /**
   * Run the action of a key that the keyboard service forwarded to this editor.
   * @param action - action of the pressed key; the viewer performs `copy` with {@link PreviewEditor.copiedText}, and `save`.
   */
  run(action: Exclude<CodeKeyAction, 'copy' | 'save'>): void {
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
  revealLine: (line: number) => void = (line: number): void => {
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
  restoreScroll: (top: number) => void = (top: number): void => {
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
