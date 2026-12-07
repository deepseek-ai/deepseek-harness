/** Read-only CodeMirror instance; React owns its lifetime and the document owner owns file loading. */
import { Compartment, EditorSelection, EditorState, StateEffect, StateField } from '@codemirror/state'
import { standardKeymap } from '@codemirror/commands'
import { Decoration, EditorView, drawSelection, keymap, lineNumbers } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { closeSearchPanel, openSearchPanel, search, searchKeymap, searchPanelOpen, getSearchQuery, setSearchQuery } from '@codemirror/search'
import { classHighlighter, tagHighlighter, tags } from '@lezer/highlight'
import { languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Selected matches beyond this count would make selection drawing and later transactions unresponsive. */
export const SELECTED_MATCH_LIMIT = 100_000
/** Duration of the `reveal-line` animation in SourceBody.module.css. */
const MARK_FADE_MS = 2000
// classHighlighter has no class for function names, which the shared code palette colors.
const functionHighlighter = tagHighlighter([{ tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: 'tok-function' }])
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

/** Initial source, localized chrome, and the optional grammar's failure reporter. */
interface PreviewEditorOptions {
  readonly text: string
  readonly wrap: boolean
  readonly phrases: Record<string, string>
  readonly label: string
  readonly path: string
  readonly onHighlightFailure: () => void
  /** Report whether the current selection is a select-all that stopped at the selected-match limit. */
  readonly onSelectAll: (limited: boolean) => void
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
  private readonly onSelectAll: (limited: boolean) => void
  private cancelScrollRestore: (() => void) | undefined
  private readonly cancelOnInput = (): void => { this.cancelScrollRestore?.() }
  private readonly inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

  /** @param parent - mounted container. @param options - initial source and localized controls. */
  constructor(parent: HTMLElement, options: PreviewEditorOptions) {
    this.text = options.text
    this.wrap = options.wrap
    this.phrases = options.phrases
    this.onSelectAll = options.onSelectAll
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: options.text,
        extensions: [
          EditorState.readOnly.of(true), EditorView.editable.of(false), EditorState.allowMultipleSelections.of(true),
          lineNumbers(), drawSelection(), lineMark,
          // Any other selection, query, document, or panel change ends a limited select-all.
          EditorView.updateListener.of((update) => {
            if (update.docChanged || searchPanelOpen(update.startState) !== searchPanelOpen(update.state)
              || update.transactions.some(tr => tr.effects.some(effect => effect.is(setSearchQuery))
                || (tr.selection !== undefined && !tr.isUserEvent('select.search.matches')))) this.onSelectAll(false)
          }), syntaxHighlighting(classHighlighter), syntaxHighlighting(functionHighlighter),
          search({ top: true }), keymap.of([...searchKeymap.filter(binding => binding.scope !== undefined), ...standardKeymap]),
          this.wrapping.of(options.wrap ? EditorView.lineWrapping : []),
          this.locale.of(this.localized(options.phrases, options.label)),
          this.language.of([]),
        ],
      }),
    })
    for (const event of this.inputEvents) this.view.dom.addEventListener(event, this.cancelOnInput, { capture: true, passive: true })
    this.view.dom.addEventListener('click', this.selectAllMatches, true)
    const language = LanguageDescription.matchLanguageName(languages, languageForPath(options.path) ?? '', false)
      ?? LanguageDescription.matchFilename(languages, options.path)
      ?? LanguageDescription.matchFilename(languages, options.path.toLowerCase())
    if (language !== null) {
      void language.load().then((support) => {
        if (!this.destroyed) this.view.dispatch({ effects: this.language.reconfigure(support) })
      }, (_error: unknown) => {
        // Source and search remain usable without the optional grammar.
        if (!this.destroyed) options.onHighlightFailure()
      })
    }
  }

  /** The panel's own command selects nothing past 1,000 matches; the preview selects loaded matches up to its own limit. */
  private readonly selectAllMatches = (event: MouseEvent): void => {
    if (!(event.target instanceof Element) || event.target.closest('.cm-search button[name="select"]') === null) return
    event.stopPropagation()
    const query = getSearchQuery(this.view.state)
    if (!query.valid) {
      this.onSelectAll(false)
      return
    }
    const ranges: { from: number; to: number }[] = []
    let limited = false
    for (let cursor = query.getCursor(this.view.state), next = cursor.next(); next.done !== true; next = cursor.next()) {
      if (next.value.to === next.value.from) continue
      if (ranges.length === SELECTED_MATCH_LIMIT) {
        limited = true
        break
      }
      ranges.push(next.value)
    }
    this.onSelectAll(limited)
    if (ranges.length === 0) return
    this.view.dispatch({
      selection: EditorSelection.create(ranges.map(range => EditorSelection.range(range.from, range.to))),
      userEvent: 'select.search.matches',
    })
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
    const appended = options.text.startsWith(previous)
    if (previous !== options.text || effects.length > 0) {
      this.view.dispatch({
        changes: appended
          ? { from: state.doc.length, insert: options.text.slice(previous.length) }
          : { from: 0, to: state.doc.length, insert: options.text },
        // A replaced document no longer holds the marked line.
        effects: appended ? effects : [...effects, markLine.of(-1)],
      })
    }
    this.text = options.text
    this.wrap = options.wrap
    this.phrases = options.phrases
    if (reopen) {
      const query = getSearchQuery(this.view.state)
      openSearchPanel(this.view)
      this.view.dispatch({ effects: setSearchQuery.of(query) })
    }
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
    this.view.dom.removeEventListener('click', this.selectAllMatches, true)
    this.view.destroy()
  }
}
