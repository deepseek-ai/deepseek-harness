/**
 * Find panel of the code viewer: one row of icon controls over CodeMirror's search state and commands. The panel
 * handles no keys itself; the viewer plugin forwards its keys as `keys.ts` lists them.
 */
import type { EditorState } from '@codemirror/state'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'
import {
  SearchCursor, SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, setSearchQuery,
} from '@codemirror/search'
import type { IconSymbolId } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Matches counted for the result label; a larger total shows as this limit followed by a plus sign. */
const COUNT_LIMIT = 1000
const SVG = 'http://www.w3.org/2000/svg'
const OPTIONS = [
  { name: 'case', phrase: 'match case', glyph: 'Aa' },
  { name: 'word', phrase: 'by word', glyph: 'ab' },
  { name: 're', phrase: 'regexp', glyph: '.*' },
] as const

type OptionName = typeof OPTIONS[number]['name']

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

class FindPanel implements Panel {
  readonly dom = document.createElement('div')
  readonly top = true
  private readonly field = document.createElement('input')
  private readonly count = document.createElement('span')
  private readonly options: Record<OptionName, HTMLButtonElement>
  private query: SearchQuery
  /** {@link wordChars} of the query and selection that {@link FindPanel.matches} was collected for. */
  private words: string
  /**
   * The first {@link COUNT_LIMIT} matches the count numbers, collected when the panel opens and whenever the query, the
   * document, or {@link FindPanel.words} changes; any other selection change only looks up the main selection in this
   * list.
   */
  private matches: { readonly from: number; readonly to: number }[] = []
  /** Whether the document holds a counted match beyond {@link FindPanel.matches}. */
  private more = false

  constructor(private readonly view: EditorView) {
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
    this.dom.className = 'cm-search'
    this.dom.append(
      field, this.count,
      button('prev', phrase('previous'), icon('dsw-icon-chevron-up-outline-regular'), () => { findPrevious(view) }),
      button('next', phrase('next'), icon('dsw-icon-chevron-down-outline-regular'), () => { findNext(view) }),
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
   * Collect the matches that the find commands can select. Each overlapping match of a string query counts, since
   * Previous or Next can select any of them; an empty match does not count, since a find command that selects one
   * selects it again instead of moving on.
   */
  private scan(): void {
    const { query, view: { state } } = this
    this.matches = []
    this.more = false
    if (!query.valid) return
    const cursor = query.getCursor(state)
    const overlapping = cursor instanceof SearchCursor
    for (;;) {
      const match = overlapping ? cursor.nextOverlapping() : cursor.next()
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

  /** Show the query in the controls and the position of the main selection among the counted matches. */
  private show(): void {
    const { query, matches, view: { state } } = this
    // Writing an unchanged value would still move the caret of a field the reader is typing in.
    if (this.field.value !== query.search) this.field.value = query.search
    this.options.case.setAttribute('aria-pressed', String(query.caseSensitive))
    this.options.word.setAttribute('aria-pressed', String(query.wholeWord))
    this.options.re.setAttribute('aria-pressed', String(query.regexp))
    if (matches.length === 0) {
      this.count.textContent = state.phrase('no results')
      return
    }
    const { from, to } = state.selection.main
    const current = matches.findIndex(match => match.from === from && match.to === to) + 1
    this.count.textContent = state.phrase('match count', current === 0 ? '?' : current, this.more ? `${COUNT_LIMIT}+` : matches.length)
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
}

/**
 * Build the find panel for CodeMirror's search extension.
 * @param view - editor whose search query, selection, and phrases the panel reads.
 * @returns the panel, shown above the source.
 */
export function findPanel(view: EditorView): Panel {
  return new FindPanel(view)
}
