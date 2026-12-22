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
/** Regex tokens that make `@codemirror/search` switch from line-by-line `RegExpCursor` to `MultilineRegExpCursor`. */
const MULTILINE_RE = /\\[sWDnr]|\n|\r|\[\^/u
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

interface MatchWindow {
  readonly from: number
  readonly to: number
  readonly eof: boolean
  readonly items: readonly MatchRange[]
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

/**
 * Pick the highest offset in `[floor, target]` from which `query.getCursor(state, offset)` produces the exact same
 * non-overlapping match sequence at and after `offset` as a canonical forward scan from `0`.
 */
function syncStart(state: EditorState, query: SearchQuery, floor: number, target: number): number {
  if (query.regexp) {
    if (MULTILINE_RE.test(query.search)) return floor
    return Math.max(floor, state.doc.lineAt(target).from)
  }
  const maxLen = query.search.normalize('NFKD').length
  if (maxLen === 1) return target
  const probeFrom = target - (maxLen * 3 + 2)
  if (probeFrom <= floor) return floor
  const cursor = query.getCursor(state, probeFrom)
  let prevEnd = probeFrom
  let safe: number | undefined
  for (;;) {
    const next = cursor.next()
    const nextFrom = next.done ? state.doc.length : next.value.from
    const clamped = Math.min(nextFrom, target)
    if (clamped - prevEnd >= Math.max(maxLen - 1, probeFrom + maxLen - prevEnd)) safe = clamped
    if (next.done || nextFrom >= target) return safe ?? floor
    prevEnd = next.value.to
  }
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
  /** Canonical match-end boundaries beyond {@link FindPanel.matches}, recorded every {@link COUNT_LIMIT} scanned matches. */
  private checkpoints: number[] = []
  /** Most recently scanned contiguous window of canonical matches beyond {@link FindPanel.matches}. */
  private window: MatchWindow | undefined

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
    this.checkpoints = []
    this.window = undefined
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
    let tail = first
    for (const match of matches) {
      if (match.from >= after) return match
      tail = match
    }
    if (!more) return first
    const cached = this.window
    if (cached && after >= cached.from) {
      const hit = cached.items.find(match => match.from >= after)
      if (hit !== undefined) return hit
      if (cached.eof) return first
    }
    const floor = this.checkpointBefore(after + 1, tail.to)
    for (let pos = syncStart(state, query, floor, after); ;) {
      const win = this.loadWindow(state, query, pos)
      const hit = win.items.find(match => match.from >= after)
      if (hit !== undefined) return hit
      if (win.eof) return first
      pos = win.to
    }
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
    const limit = before < first.to ? state.doc.length : before
    const cached = this.window
    if (cached && limit >= cached.from && (cached.eof || limit <= cached.to)) {
      let hit: MatchRange | undefined
      for (const item of cached.items) {
        if (item.to <= limit) hit = item
      }
      if (hit !== undefined) return hit
      if (cached.from === tail.to) return tail
    }
    let upper = limit
    for (let span = PREV_CHUNK; ; span *= 2) {
      const floor = this.checkpointBefore(upper, tail.to)
      const raw = upper - span
      const start = raw <= floor ? floor : syncStart(state, query, floor, raw)
      const hit = this.lastMatchBetween(state, query, start, upper)
      if (hit !== undefined) return hit
      if (start === tail.to) return tail
      upper = start
    }
  }

  private lastMatchBetween(state: EditorState, query: SearchQuery, start: number, limit: number): MatchRange | undefined {
    let chosen: MatchRange | undefined
    for (let pos = start; ;) {
      const win = this.loadWindow(state, query, pos)
      for (const item of win.items) {
        if (item.to <= limit) chosen = item
      }
      if (win.eof || win.to >= limit) return chosen
      pos = win.to
    }
  }

  private loadWindow(state: EditorState, query: SearchQuery, start: number): MatchWindow {
    const items: MatchRange[] = []
    const cursor = query.getCursor(state, start)
    for (;;) {
      const next = cursor.next()
      if (next.done) {
        const win: MatchWindow = { from: start, to: state.doc.length, eof: true, items }
        this.window = win
        return win
      }
      const { from, to } = next.value
      if (from === to) continue
      items.push({ from, to })
      if (items.length === COUNT_LIMIT) {
        this.recordCheckpoint(to)
        const win: MatchWindow = { from: start, to, eof: false, items }
        this.window = win
        return win
      }
    }
  }

  private recordCheckpoint(offset: number): void {
    if (!this.checkpoints.includes(offset)) {
      this.checkpoints.push(offset)
      this.checkpoints.sort((a, b) => a - b)
    }
  }

  private checkpointBefore(bound: number, tailTo: number): number {
    let best = tailTo
    for (const point of this.checkpoints) {
      if (point < bound) best = point
    }
    return best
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
