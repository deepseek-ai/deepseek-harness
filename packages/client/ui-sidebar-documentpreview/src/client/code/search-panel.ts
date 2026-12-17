/** Find panel of the code preview: one row of icon controls over CodeMirror's search state and commands. */
import { runScopeHandlers } from '@codemirror/view'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, setSearchQuery } from '@codemirror/search'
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

class FindPanel implements Panel {
  readonly dom = document.createElement('div')
  readonly top = true
  private readonly field = document.createElement('input')
  private readonly count = document.createElement('span')
  private readonly options: Record<OptionName, HTMLButtonElement>
  private query: SearchQuery

  constructor(private readonly view: EditorView) {
    const phrase = (key: string): string => view.state.phrase(key)
    this.query = getSearchQuery(view.state)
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
    this.dom.addEventListener('keydown', (event) => {
      if (runScopeHandlers(view, event, 'search-panel')) {
        event.preventDefault()
      } else if (event.key === 'Enter' && event.target === this.field) {
        event.preventDefault()
        ;(event.shiftKey ? findPrevious : findNext)(view)
      }
    })
    this.show()
  }

  private readonly commit = (): void => {
    const pressed = (name: OptionName): boolean => this.options[name].getAttribute('aria-pressed') === 'true'
    const query = new SearchQuery({
      search: this.field.value, caseSensitive: pressed('case'), wholeWord: pressed('word'), regexp: pressed('re'),
    })
    if (!query.eq(this.query)) this.view.dispatch({ effects: setSearchQuery.of(query) })
  }

  /** Show the query in the controls and count its matches around the main selection. */
  private show(): void {
    const { query, view: { state } } = this
    // Writing an unchanged value would still move the caret of a field the reader is typing in.
    if (this.field.value !== query.search) this.field.value = query.search
    this.options.case.setAttribute('aria-pressed', String(query.caseSensitive))
    this.options.word.setAttribute('aria-pressed', String(query.wholeWord))
    this.options.re.setAttribute('aria-pressed', String(query.regexp))
    const { from, to } = state.selection.main
    let total = 0
    let current = 0
    let more = false
    if (query.valid) {
      const cursor = query.getCursor(state)
      for (let match = cursor.next(); !match.done; match = cursor.next()) {
        if (total === COUNT_LIMIT) {
          more = true
          break
        }
        total += 1
        if (match.value.from === from && match.value.to === to) current = total
      }
    }
    if (total === 0) {
      this.count.textContent = state.phrase('no results')
      return
    }
    this.count.textContent = state.phrase('match count', current === 0 ? '?' : current, more ? `${COUNT_LIMIT}+` : total)
  }

  update(update: ViewUpdate): void {
    const query = getSearchQuery(update.state)
    const changed = !query.eq(this.query)
    this.query = query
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
