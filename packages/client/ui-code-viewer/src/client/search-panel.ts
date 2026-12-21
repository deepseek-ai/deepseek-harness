/**
 * Find panel of the code viewer: one docked row of icon controls over CodeMirror's search state and non-empty,
 * non-overlapping match navigation. The panel handles no keys itself; the viewer plugin forwards its keys as `keys.ts`
 * lists them.
 */
import { EditorSelection, type EditorState, type StateEffect } from '@codemirror/state'
import { EditorView, type Command, type Panel, type ViewUpdate } from '@codemirror/view'
import { SearchQuery, closeSearchPanel, getSearchQuery, setSearchQuery } from '@codemirror/search'
import type { IconSymbolId } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Matches counted for the result label; a larger total shows as this limit followed by a plus sign. */
const COUNT_LIMIT = 1000
/** Initial character window scanned backward when stepping before the buffered {@link COUNT_LIMIT} prefix. */
const PREV_CHUNK = 1024
/** Context characters included on each side of an announced search match. */
const ANNOUNCE_MARGIN = 30
const SVG = 'http://www.w3.org/2000/svg'
const OPTIONS = [
  { name: 'case', phrase: 'match case', glyph: 'Aa' },
  { name: 'word', phrase: 'by word', glyph: 'ab' },
  { name: 're', phrase: 'regexp', glyph: '.*' },
] as const

type OptionName = typeof OPTIONS[number]['name']

interface MatchRange {
  readonly from: number
  readonly to: number
}

const openPanels = new WeakMap<EditorView, FindPanel>()

/** Reference a symbol of the document icon sprite, as the shared React icons do. */
function icon(id: IconSymbolId): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-icon', id)
  const use = document.createElementNS(SVG, 'use')
  use.setAttribute('href', `#${id}`)
  svg.append(use)
  return svg
}

function button(name: string, label: string, content: string | SVGSVGElement, onClick: () => void): HTMLButtonElement {
  const control = document.createElement('button')
  control.type = 'button'
  control.name = name
  control.title = label
  control.setAttribute('aria-label', label)
  control.append(content)
  control.addEventListener('click', onClick)
  return control
}

/**
 * Word characters that decide the matches of a whole-word query, or an empty string for any other query. CodeMirror
 * reads them from the language at the main selection head, so in a file that embeds another language they change
 * when the selection enters that language.
 */
function wordChars(query: SearchQuery, state: EditorState): string {
  return query.wholeWord ? state.languageDataAt<string>('wordChars', state.selection.main.head).join('\n') : ''
}

function announceMatch(state: EditorState, { from, to }: MatchRange): StateEffect<string> {
  const line = state.doc.lineAt(from)
  const lineEnd = state.doc.lineAt(to).to
  const text = state.sliceDoc(Math.max(line.from, from - ANNOUNCE_MARGIN), Math.min(lineEnd, to + ANNOUNCE_MARGIN))
  return EditorView.announce.of(`${state.phrase('current match')}. ${text} ${state.phrase('on line')} ${line.number}.`)
}

class FindPanel implements Panel {
  readonly dom = document.createElement('div')
  readonly top = true
  private readonly field = document.createElement('input')
  private readonly count = document.createElement('span')
  private readonly prevButton: HTMLButtonElement
  private readonly nextButton: HTMLButtonElement
  private readonly options: Record<OptionName, HTMLButtonElement>
  private query: SearchQuery
  /** {@link wordChars} of the query and selection that {@link FindPanel.matches} was collected for. */
  private words: string
  /**
   * The first {@link COUNT_LIMIT} matches the count numbers, collected when the panel opens and whenever the query, the
   * document, or {@link FindPanel.words} changes; any other selection change only looks up the main selection in this
   * list.
   */
  private matches: MatchRange[] = []
  /** Whether the document holds a counted match beyond {@link FindPanel.matches}. */
  private more = false

  constructor(private readonly view: EditorView) {
    openPanels.set(view, this)
    const phrase = (key: string): string => view.state.phrase(key)
    this.query = getSearchQuery(view.state)
    this.words = wordChars(this.query, view.state)
    this.field.name = 'search'
    this.field.placeholder = phrase('Find')
    this.field.setAttribute('aria-label', phrase('Find'))
    this.field.setAttribute('main-field', 'true')
    this.field.addEventListener('input', this.commit)
    const option = ({ name, phrase: label, glyph }: typeof OPTIONS[number]): HTMLButtonElement => {
      const control = button(name, phrase(label), glyph, () => {
        control.setAttribute('aria-pressed', String(control.getAttribute('aria-pressed') !== 'true'))
        this.commit()
      })
      return control
    }
    this.options = { case: option(OPTIONS[0]), word: option(OPTIONS[1]), re: option(OPTIONS[2]) }
    const field = document.createElement('div')
    field.setAttribute('data-search-field', '')
    field.append(this.field, ...Object.values(this.options))
    this.count.setAttribute('data-search-count', '')
    this.prevButton = button('prev', phrase('previous'), icon('dsw-icon-chevron-up-outline-regular'), () => { this.step(-1) })
    this.nextButton = button('next', phrase('next'), icon('dsw-icon-chevron-down-outline-regular'), () => { this.step(1) })
    this.dom.className = 'cm-search'
    this.dom.append(
      field, this.count,
      this.prevButton,
      this.nextButton,
      button('close', phrase('close'), icon('dsw-icon-close-outline-regular'), () => { closeSearchPanel(view) }),
    )
    this.scan()
    this.show()
  }

  private readonly commit = (): void => {
    const pressed = (name: OptionName): boolean => this.options[name].getAttribute('aria-pressed') === 'true'
    const query = new SearchQuery({
      search: this.field.value, caseSensitive: pressed('case'), wholeWord: pressed('word'), regexp: pressed('re'),
    })
    if (!query.eq(this.query)) this.view.dispatch({ effects: setSearchQuery.of(query) })
  }

  /**
   * Collect the non-empty, non-overlapping matches shared by highlighting, match numbering, and Next/Previous navigation.
   */
  private scan(): void {
    const { query, view: { state } } = this
    this.matches = []
    this.more = false
    if (!query.valid) return
    const cursor = query.getCursor(state)
    for (;;) {
      const match = cursor.next()
      if (match.done) return
      const { from, to } = match.value
      if (from === to) continue
      if (this.matches.length === COUNT_LIMIT) {
        this.more = true
        return
      }
      this.matches.push({ from, to })
    }
  }

  /** Show the query in the controls, enable navigation only while matches exist, and number the active match. */
  private show(): void {
    const { query, matches, view: { state } } = this
    // Writing an unchanged value would still move the caret of a field the reader is typing in.
    if (this.field.value !== query.search) this.field.value = query.search
    this.options.case.setAttribute('aria-pressed', String(query.caseSensitive))
    this.options.word.setAttribute('aria-pressed', String(query.wholeWord))
    this.options.re.setAttribute('aria-pressed', String(query.regexp))
    const empty = matches.length === 0
    this.prevButton.disabled = empty
    this.nextButton.disabled = empty
    if (empty) {
      this.count.textContent = state.phrase('no results')
      return
    }
    const { from, to } = state.selection.main
    const current = matches.findIndex(match => match.from === from && match.to === to) + 1
    this.count.textContent = state.phrase('match count', current === 0 ? '?' : current, this.more ? `${COUNT_LIMIT}+` : matches.length)
  }

  /**
   * Move the main selection to the next or previous non-empty, non-overlapping match, wrapping around document ends.
   * Empty or invalid queries return `false` without reopening the panel or overwriting the query field.
   */
  step(direction: 1 | -1): boolean {
    const { matches, more, query, view } = this
    const [first] = matches
    if (!first) return false
    const { state } = view
    const { from, to } = state.selection.main
    const target = direction === 1
      ? this.nextMatch(state, query, matches, first, more, to)
      : this.previousMatch(state, query, matches, first, more, from)
    const selection = EditorSelection.single(target.from, target.to)
    view.dispatch({
      selection,
      effects: [announceMatch(state, target), EditorView.scrollIntoView(selection.main)],
      userEvent: 'select.search',
    })
    return true
  }

  private nextMatch(
    state: EditorState,
    query: SearchQuery,
    matches: readonly MatchRange[],
    first: MatchRange,
    more: boolean,
    after: number,
  ): MatchRange {
    const buffered = matches.find(match => match.from >= after)
    if (buffered !== undefined) return buffered
    if (more) {
      const cursor = query.getCursor(state, after)
      for (;;) {
        const next = cursor.next()
        if (next.done) break
        const { from, to } = next.value
        if (from < to) return { from, to }
      }
    }
    return first
  }

  private previousMatch(
    state: EditorState,
    query: SearchQuery,
    matches: readonly MatchRange[],
    first: MatchRange,
    more: boolean,
    before: number,
  ): MatchRange {
    let tail = first
    let withinBuffer: MatchRange | undefined
    for (const candidate of matches) {
      tail = candidate
      if (candidate.to <= before) withinBuffer = candidate
    }
    if (withinBuffer && (!more || before <= tail.to)) return withinBuffer
    if (!more) return tail
    const floor = tail.to
    const limit = before < first.to ? state.doc.length : before
    for (let span = PREV_CHUNK; ; span *= 2) {
      const raw = limit - span
      const start = raw <= floor ? floor : Math.max(floor, state.doc.lineAt(raw).from)
      let chosen: MatchRange | undefined
      const cursor = query.getCursor(state, start, limit)
      for (;;) {
        const next = cursor.next()
        if (next.done) break
        if (next.value.from < next.value.to) chosen = { from: next.value.from, to: next.value.to }
      }
      if (chosen !== undefined) return chosen
      if (start === floor) return tail
    }
  }

  update(update: ViewUpdate): void {
    const query = getSearchQuery(update.state)
    const words = wordChars(query, update.state)
    const changed = !query.eq(this.query) || words !== this.words
    this.query = query
    this.words = words
    if (changed || update.docChanged) this.scan()
    if (changed || update.docChanged || update.selectionSet) this.show()
  }

  mount(): void {
    this.field.select()
  }

  destroy(): void {
    openPanels.delete(this.view)
  }
}

/**
 * Select the next counted non-empty match in an open viewer find panel, wrapping at EOF.
 * @param view - editor whose open find panel owns the match list.
 * @returns whether a match was selected.
 */
export const findViewerNext: Command = view => openPanels.get(view)?.step(1) ?? false

/**
 * Select the previous counted non-empty match in an open viewer find panel, wrapping at BOF.
 * @param view - editor whose open find panel owns the match list.
 * @returns whether a match was selected.
 */
export const findViewerPrevious: Command = view => openPanels.get(view)?.step(-1) ?? false

/**
 * Build the find panel for CodeMirror's search extension.
 * @param view - editor whose search query, selection, and phrases the panel reads.
 * @returns the panel, docked above the source scroller.
 */
export function findPanel(view: EditorView): Panel {
  return new FindPanel(view)
}
