/**
 * Unified-diff row classification and per-file inner syntax highlighting for read-only `.diff` and `.patch` previews.
 * Each file section tokenizes its old side (context and deletions) and new side (context and additions) separately so an
 * unclosed delimiter on one side cannot corrupt the other and one file's grammar never leaks into the next.
 */
import { type Extension, type Range, StateEffect, StateField, type Text } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { Language, LanguageDescription } from '@codemirror/language'
import { classHighlighter, highlightTree, tagHighlighter, tags } from '@lezer/highlight'
import { languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { grammarFor } from './grammar.ts'

/** Token highlighter for function names, which `classHighlighter` omits and the shared code palette colors. */
export const functionHighlighter = tagHighlighter([
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], class: 'tok-function' },
])

const HIGHLIGHTERS = [classHighlighter, functionHighlighter]
const markCache = new Map<string, Decoration>()

function markFor(style: string): Decoration {
  let mark = markCache.get(style)
  if (mark === undefined) {
    mark = Decoration.mark({ class: style })
    markCache.set(style, mark)
  }
  return mark
}

const added = Decoration.line({ attributes: { 'data-diff-line': 'add' } })
const deleted = Decoration.line({ attributes: { 'data-diff-line': 'del' } })
const metadata = Decoration.line({ attributes: { 'data-diff-line': 'meta' } })
const hunk = Decoration.line({ attributes: { 'data-diff-line': 'hunk' } })
const marker = Decoration.mark({ attributes: { 'data-diff-marker': '' } })

const DIFF_META_HEADERS = [
  'index ', 'old mode ', 'new mode ', 'new file mode ', 'deleted file mode ',
  'similarity index ', 'dissimilarity index ', 'rename from ', 'rename to ', 'copy from ', 'copy to ',
  'Binary files ', 'GIT binary patch',
]

interface DiffRow {
  readonly kind: 'add' | 'del' | 'context'
  readonly docFrom: number
  readonly body: string
}

interface DiffSection {
  readonly from: number
  to: number
  readonly oldGrammar: LanguageDescription
  readonly newGrammar: LanguageDescription
  readonly rows: DiffRow[]
}

interface PendingSection {
  sawOld: boolean
  sawNew: boolean
  oldGrammar: LanguageDescription | null
  newGrammar: LanguageDescription | null
  section: DiffSection | null
}

interface DiffParse {
  readonly remaining: number
  readonly ranges: DecorationSet
  readonly completed: readonly DiffSection[]
  readonly tail: PendingSection
  readonly sections: readonly DiffSection[]
}

function emptyPending(): PendingSection {
  return { sawOld: false, sawNew: false, oldGrammar: null, newGrammar: null, section: null }
}

function cloneTail(previous: PendingSection | undefined): PendingSection {
  if (previous === undefined) return emptyPending()
  const section = previous.section === null
    ? null
    : { ...previous.section, rows: [...previous.section.rows] }
  return { ...previous, section }
}

function headerGrammar(raw: string): LanguageDescription | null {
  const tab = raw.indexOf('\t', 4)
  let target = (tab < 0 ? raw.slice(4) : raw.slice(4, tab)).trim()
  if (target.startsWith('"') && target.endsWith('"')) {
    target = target.slice(1, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\')
  }
  if (target === '/dev/null') return null
  const hint = languageForPath(target)
  if (hint === undefined) return null
  // Route through `file.<ext>` so inner headers select the exact grammar subset that tsdown bundles into client.editor.js.
  return grammarFor(`file.${target.slice(target.lastIndexOf('.') + 1)}`, hint)
}

// Context consumes two source lines (old and new), a change consumes one.
// While the hunk has lines left, "--- " and "+++ " can be ordinary changes.
function parseDiff(doc: Text, first = 1, previous?: DiffParse): DiffParse {
  const add: Range<Decoration>[] = []
  let remaining = previous?.remaining ?? 0
  const ranges = previous?.ranges ?? Decoration.none
  const completed = previous === undefined ? [] : [...previous.completed]
  let tail = cloneTail(previous?.tail)

  const flush = (): void => {
    if (tail.section !== null) completed.push(tail.section)
    tail = emptyPending()
  }
  const pushRow = (kind: DiffRow['kind'], docFrom: number, body: string): void => {
    const primary = tail.oldGrammar ?? tail.newGrammar
    if (primary === null) return
    const docTo = docFrom + body.length
    if (tail.section === null) {
      tail.section = {
        from: docFrom,
        to: docTo,
        oldGrammar: tail.oldGrammar ?? primary,
        newGrammar: tail.newGrammar ?? primary,
        rows: [{ kind, docFrom, body }],
      }
    } else {
      tail.section.to = docTo
      tail.section.rows.push({ kind, docFrom, body })
    }
  }

  let from = doc.line(first).from
  for (const line of doc.iterLines(first)) {
    if (line.startsWith('@@')) {
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line)
      remaining = counts === null ? 0 : Number(counts[1] ?? 1) + Number(counts[2] ?? 1)
      add.push(hunk.range(from))
    } else if (line.startsWith('diff --git ')) {
      remaining = 0
      flush()
      add.push(metadata.range(from))
    } else if (remaining <= 0 && line.startsWith('--- ')) {
      if (tail.sawOld || tail.sawNew) flush()
      tail.sawOld = true
      tail.oldGrammar = headerGrammar(line)
      add.push(metadata.range(from))
    } else if (remaining <= 0 && line.startsWith('+++ ')) {
      if (tail.sawNew || tail.section !== null) flush()
      tail.sawNew = true
      tail.newGrammar = headerGrammar(line)
      add.push(metadata.range(from))
    } else if (line.startsWith('\\ No newline') || (remaining <= 0 && DIFF_META_HEADERS.some(prefix => line.startsWith(prefix)))) {
      add.push(metadata.range(from))
    } else if (line[0] === '+' || line[0] === '-') {
      const kind = line[0] === '+' ? 'add' : 'del'
      add.push((kind === 'add' ? added : deleted).range(from), marker.range(from, from + 1))
      pushRow(kind, from + 1, line.slice(1))
      remaining -= 1
    } else if (remaining > 0) {
      const hasMarker = line[0] === ' '
      if (hasMarker) add.push(marker.range(from, from + 1))
      pushRow('context', hasMarker ? from + 1 : from, hasMarker ? line.slice(1) : line)
      remaining -= 2
    }
    from += line.length + 1
  }
  const sections = tail.section === null ? completed : [...completed, tail.section]
  return { remaining, ranges: ranges.update({ add }), completed, tail, sections }
}

const diffState = StateField.define<DiffParse>({
  create: state => parseDiff(state.doc),
  update(value, transaction) {
    if (!transaction.docChanged) return value
    const previous = transaction.startState.doc
    const doc = transaction.newDoc
    // Paged reads append whole lines. Replacing text or extending the last line invalidates the last hunk.
    if (!transaction.changes.touchesRange(0, previous.length - 1)
      && doc.sliceString(previous.length, previous.length + 1) === '\n') {
      return parseDiff(doc, previous.lines + 1, value)
    }
    return parseDiff(doc)
  },
  provide: field => EditorView.decorations.from(field, value => value.ranges),
})

interface StreamRow {
  readonly streamFrom: number
  readonly streamTo: number
  readonly docFrom: number
  readonly emit: boolean
}

function emitStream(
  language: Language,
  sourceRows: readonly { docFrom: number; body: string; emit: boolean }[],
  marks: Range<Decoration>[],
): void {
  const rows: StreamRow[] = []
  let offset = 0
  for (const row of sourceRows) {
    const end = offset + row.body.length
    rows.push({ streamFrom: offset, streamTo: end, docFrom: row.docFrom, emit: row.emit })
    offset = end + 1
  }
  const code = sourceRows.map(row => row.body).join('\n')
  highlightTree(language.parser.parse(code), HIGHLIGHTERS, (from, to, style) => {
    const mark = markFor(style)
    for (const row of rows) {
      if (row.streamTo <= from) continue
      if (row.streamFrom >= to) break
      if (row.emit) {
        marks.push(mark.range(
          row.docFrom + Math.max(from, row.streamFrom) - row.streamFrom,
          row.docFrom + Math.min(to, row.streamTo) - row.streamFrom,
        ))
      }
    }
  })
}

function tokenizeSection(
  section: DiffSection,
  loaded: ReadonlyMap<LanguageDescription, Language>,
): readonly Range<Decoration>[] {
  const oldLang = loaded.get(section.oldGrammar)
  const newLang = loaded.get(section.newGrammar)
  const marks: Range<Decoration>[] = []
  const hasDel = section.rows.some(row => row.kind === 'del')
  const hasAdd = section.rows.some(row => row.kind === 'add')
  const runOld = oldLang !== undefined && (hasDel || !hasAdd)
  if (runOld) {
    emitStream(oldLang, section.rows.filter(row => row.kind !== 'add').map(row => ({ ...row, emit: true })), marks)
  }
  if (newLang !== undefined && (hasAdd || !runOld)) {
    emitStream(newLang, section.rows.filter(row => row.kind !== 'del').map(row => ({
      ...row, emit: !runOld || row.kind === 'add',
    })), marks)
  }
  return marks
}

const diffGrammarLoaded = StateEffect.define<LanguageDescription>()

interface CachedTokens {
  readonly oldLang: Language | undefined
  readonly newLang: Language | undefined
  readonly marks: readonly Range<Decoration>[]
}

/**
 * Row decorations and lazy per-section syntax highlighting for unified `.diff` and `.patch` files.
 * @param onHighlightFailure - reports an inner grammar load failure without disabling row coloring or search.
 * @returns CodeMirror extensions for diff previews.
 */
export function diffExtensions(onHighlightFailure: () => void): Extension {
  const highlighter = ViewPlugin.fromClass(class {
    decorations: DecorationSet
    private destroyed = false
    private readonly loaded = new Map<LanguageDescription, Language>()
    private readonly attempted = new Set<LanguageDescription>()
    private readonly cache = new WeakMap<DiffSection, CachedTokens>()
    private readonly view: EditorView

    constructor(view: EditorView) {
      this.view = view
      this.decorations = this.build(view)
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged
        || update.transactions.some(tr => tr.effects.some(effect => effect.is(diffGrammarLoaded)))) {
        this.decorations = this.build(update.view)
      }
    }

    destroy(): void {
      this.destroyed = true
    }

    private requestLoad(grammar: LanguageDescription): void {
      if (this.attempted.has(grammar)) return
      this.attempted.add(grammar)
      void grammar.load().then((support) => {
        if (this.destroyed) return
        this.loaded.set(grammar, support.language)
        this.view.dispatch({ effects: diffGrammarLoaded.of(grammar) })
      }, (_error: unknown) => {
        if (!this.destroyed) onHighlightFailure()
      })
    }

    private build(view: EditorView): DecorationSet {
      const { sections } = view.state.field(diffState)
      const marks: Range<Decoration>[] = []
      for (const section of sections) {
        if (!view.visibleRanges.some(range => section.to >= range.from && section.from <= range.to)) continue
        this.requestLoad(section.oldGrammar)
        this.requestLoad(section.newGrammar)
        const oldLang = this.loaded.get(section.oldGrammar)
        const newLang = this.loaded.get(section.newGrammar)
        let cached = this.cache.get(section)
        if (cached === undefined || cached.oldLang !== oldLang || cached.newLang !== newLang) {
          cached = { oldLang, newLang, marks: tokenizeSection(section, this.loaded) }
          this.cache.set(section, cached)
        }
        for (const mark of cached.marks) marks.push(mark)
      }
      return marks.length === 0 ? Decoration.none : Decoration.set(marks, true)
    }
  }, {
    decorations: plugin => plugin.decorations,
  })
  return [diffState, highlighter]
}
