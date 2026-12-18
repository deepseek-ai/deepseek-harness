/**
 * Read-only CodeMirror instance; React owns its lifetime and the document owner owns file loading. CodeMirror binds no
 * keys: the preview forwards the keys that `keys.ts` lists through `run`, and every other key keeps its browser behavior.
 */
import { Annotation, Compartment, EditorState, type Range, StateEffect, StateField, type Text } from '@codemirror/state'
import {
  cursorCharLeft, cursorCharRight, cursorLineBoundaryBackward, cursorLineBoundaryForward, cursorLineDown, cursorLineUp,
  cursorPageDown, cursorPageUp, selectAll, selectCharLeft, selectCharRight, selectLineBoundaryBackward,
  selectLineBoundaryForward, selectLineDown, selectLineUp, selectPageDown, selectPageUp,
} from '@codemirror/commands'
import { Decoration, EditorView, drawSelection, lineNumbers } from '@codemirror/view'
import type { Command, DecorationSet } from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import {
  closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, search, searchPanelOpen, selectNextOccurrence,
  setSearchQuery,
} from '@codemirror/search'
import { classHighlighter, tagHighlighter, tags } from '@lezer/highlight'
import { languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { grammarFor } from './grammar.ts'
import type { CodeKeyAction } from './keys.ts'
import { findPanel } from './search-panel.ts'

/** Duration of the `reveal-line` animation in ./CodeBody.module.css. */
const MARK_FADE_MS = 2000
/** Tag for document changes initiated by {@link PreviewEditor.update}; all other document changes are rejected. */
const previewDocumentChange = Annotation.define<boolean>()
// classHighlighter has no class for function names, which the shared code palette colors.
const functionHighlighter = tagHighlighter([{ tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: 'tok-function' }])

/**
 * Strip CR before LF or at the end of a page so CodeMirror keeps the Host reader's line breaks without injecting
 * blank lines at CRLF page boundaries or rendering trailing CRs as extra visual line breaks.
 */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r(?=\n|$)/gu, '')
}

const added = Decoration.line({ attributes: { 'data-diff-line': 'add' } })
const deleted = Decoration.line({ attributes: { 'data-diff-line': 'del' } })
const metadata = Decoration.line({ attributes: { 'data-diff-line': 'meta' } })
const hunk = Decoration.line({ attributes: { 'data-diff-line': 'hunk' } })
const marker = Decoration.mark({ attributes: { 'data-diff-marker': '' } })

const DIFF_HEADERS = [
  '--- ', '+++ ', 'index ', 'old mode ', 'new mode ', 'new file mode ', 'deleted file mode ',
  'similarity index ', 'dissimilarity index ', 'rename from ', 'rename to ', 'copy from ', 'copy to ',
  'Binary files ', 'GIT binary patch',
]

// Context consumes two source lines (old and new), a change consumes one.
// While the hunk has lines left, "--- " and "+++ " can be ordinary changes.
function decorateDiff(doc: Text, first = 1, remaining = 0, ranges = Decoration.none) {
  const add: Range<Decoration>[] = []
  let from = doc.line(first).from
  for (const line of doc.iterLines(first)) {
    if (line.startsWith('@@')) {
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line)
      remaining = 0
      if (counts) remaining = Number(counts[1] ?? 1) + Number(counts[2] ?? 1)
      add.push(hunk.range(from))
    } else if (line.startsWith('diff --git ')) {
      remaining = 0
      add.push(metadata.range(from))
    } else if (line.startsWith('\\ No newline') || (remaining <= 0 && DIFF_HEADERS.some(prefix => line.startsWith(prefix)))) {
      add.push(metadata.range(from))
    } else if (line[0] === '+' || line[0] === '-') {
      const change = line[0] === '+' ? added : deleted
      add.push(change.range(from), marker.range(from, from + 1))
      remaining -= 1
    } else if (remaining > 0) {
      if (line[0] === ' ') add.push(marker.range(from, from + 1))
      remaining -= 2
    }
    from += line.length + 1
  }
  return { remaining, ranges: ranges.update({ add }) }
}

const diffLines = StateField.define<ReturnType<typeof decorateDiff>>({
  create: state => decorateDiff(state.doc),
  update(value, transaction) {
    if (!transaction.docChanged) return value
    const previous = transaction.startState.doc
    const doc = transaction.newDoc
    // Paged reads append whole lines. Replacing text or extending the last line invalidates the last hunk.
    if (!transaction.changes.touchesRange(0, previous.length - 1)
      && doc.sliceString(previous.length, previous.length + 1) === '\n') {
      return decorateDiff(doc, previous.lines + 1, value.remaining, value.ranges)
    }
    return decorateDiff(doc)
  },
  provide: field => EditorView.decorations.from(field, value => value.ranges),
})

const markLine = StateEffect.define<number>()
const lineMark = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    marks = marks.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (effect.is(markLine)) {
        marks = effect.value < 0 ? Decoration.none : Decoration.set([
          Decoration.line({ attributes: { 'data-textpreview-mark': String(transaction.state.doc.lineAt(effect.value).number) } }).range(effect.value),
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
  cursorLineBoundaryBackward, selectLineBoundaryBackward, cursorLineBoundaryForward, selectLineBoundaryForward,
  cursorPageUp, selectPageUp, cursorPageDown, selectPageDown,
  openSearchPanel, selectAll, selectNextOccurrence, focusSearchField, closeSearchPanel, findNext, findPrevious,
  // The document is read-only, so a paste changes nothing and never reads the clipboard.
  paste: () => true,
}

/** Initial source, localized chrome, and the optional grammar's failure reporter. */
interface PreviewEditorOptions {
  readonly text: string
  readonly wrap: boolean
  readonly phrases: Record<string, string>
  readonly label: string
  readonly path: string
  readonly onHighlightFailure: () => void
}

/** One mounted source document, including its selection, search query, and virtualized viewport. */
export class PreviewEditor {
  /** CodeMirror view used for source focus, search, and scroll ownership. */
  readonly view: EditorView
  private readonly wrapping = new Compartment()
  private readonly locale = new Compartment()
  private readonly language = new Compartment()
  private destroyed = false
  private text: string
  private wrap: boolean
  private phrases: Record<string, string>
  private markTimer: ReturnType<typeof setTimeout> | undefined
  private cancelScrollRestore: (() => void) | undefined
  private readonly cancelOnInput = (): void => { this.cancelScrollRestore?.() }
  private readonly inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

  /** @param parent - mounted container. @param options - initial source and localized controls. */
  constructor(parent: HTMLElement, options: PreviewEditorOptions) {
    const initial = normalizeLineEndings(options.text)
    this.text = initial
    this.wrap = options.wrap
    this.phrases = options.phrases
    const hint = languageForPath(options.path) ?? ''
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initial,
        extensions: [
          EditorState.readOnly.of(true), EditorView.editable.of(false), EditorState.allowMultipleSelections.of(true),
          EditorState.lineSeparator.of('\n'),
          EditorState.changeFilter.of(transaction => !transaction.docChanged || transaction.annotation(previewDocumentChange) === true),
          lineNumbers(), drawSelection(), lineMark,
          syntaxHighlighting(classHighlighter), syntaxHighlighting(functionHighlighter),
          search({ createPanel: findPanel }),
          this.wrapping.of(options.wrap ? EditorView.lineWrapping : []),
          this.locale.of(this.localized(options.phrases, options.label)),
          this.language.of(hint === 'diff' ? diffLines : []),
        ],
      }),
    })
    for (const event of this.inputEvents) this.view.dom.addEventListener(event, this.cancelOnInput, { capture: true, passive: true })
    const language = grammarFor(options.path, hint)
    if (language !== null) {
      void language.load().then((support) => {
        // Mount only the language parser and its languageData; LanguageSupport.support carries editing extensions
        // (such as Markdown's Enter/Backspace keymap and pasteURLAsLink) that bypass readOnly.
        if (!this.destroyed) this.view.dispatch({ effects: this.language.reconfigure(support.language) })
      }, (_error: unknown) => {
        // Source and search remain usable without the optional grammar.
        if (!this.destroyed) options.onHighlightFailure()
      })
    }
  }

  private localized(phrases: Record<string, string>, label: string) {
    return [EditorState.phrases.of(phrases), EditorView.contentAttributes.of({
      tabindex: '0', role: 'textbox', 'aria-readonly': 'true', 'aria-label': label,
    })]
  }

  /**
   * Append loaded pages without replacing the editor or its query; any other text change replaces the document.
   * @param options - current accumulated source, wrap preference, and localized labels.
   */
  update(options: Pick<PreviewEditorOptions, 'text' | 'wrap' | 'phrases' | 'label'>): void {
    const { state } = this.view
    const previous = this.text
    const effects: StateEffect<unknown>[] = []
    if (this.wrap !== options.wrap) {
      effects.push(this.wrapping.reconfigure(options.wrap ? EditorView.lineWrapping : []), markLine.of(-1))
    }
    const localeChanged = Object.entries(options.phrases).some(([key, value]) => this.phrases[key] !== value)
    const reopen = localeChanged && searchPanelOpen(state)
    if (reopen) closeSearchPanel(this.view)
    if (localeChanged) effects.push(this.locale.reconfigure(this.localized(options.phrases, options.label)))
    const next = normalizeLineEndings(options.text)
    const appended = next.startsWith(previous)
    if (previous !== next || effects.length > 0) {
      this.view.dispatch({
        changes: appended
          ? { from: state.doc.length, insert: next.slice(previous.length) }
          : { from: 0, to: state.doc.length, insert: next },
        // A replaced document no longer holds the marked line.
        effects: appended ? effects : [...effects, markLine.of(-1)],
        annotations: previewDocumentChange.of(true),
      })
    }
    this.text = next
    this.wrap = options.wrap
    this.phrases = options.phrases
    if (reopen) {
      const query = getSearchQuery(this.view.state)
      openSearchPanel(this.view)
      this.view.dispatch({ effects: setSearchQuery.of(query) })
    }
  }

  /** Open the search panel and move focus to its query field. */
  openSearch(): void {
    openSearchPanel(this.view)
  }

  /**
   * Run the action of a key that the keyboard service forwarded to this editor.
   * @param action - action of the pressed key; the preview performs `copy` itself with {@link PreviewEditor.copiedText}.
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

  /** Reveal and mark a loaded line without moving keyboard focus; the mark clears after its CSS fade.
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

  /** Restore a saved vertical offset after viewport measurement.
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

  /** Release DOM observers and ignore a grammar that finishes after unmount. */
  destroy(): void {
    this.destroyed = true
    this.cancelScrollRestore?.()
    clearTimeout(this.markTimer)
    for (const event of this.inputEvents) this.view.dom.removeEventListener(event, this.cancelOnInput, true)
    this.view.destroy()
  }
}
