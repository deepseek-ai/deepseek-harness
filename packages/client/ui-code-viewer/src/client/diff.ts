/**
 * Unified-diff row classification and per-hunk inner syntax highlighting for read-only `.diff` and `.patch` previews.
 * Each hunk tokenizes its old side (context and deletions) and new side (context and additions) separately up to the
 * configured per-side character limit so an unclosed delimiter on one side cannot corrupt the other, one file's grammar
 * never leaks into the next, and oversized blocks never stall the main thread.
 */
import { type EditorState, type Extension, Facet, type Range, StateEffect, StateField, type Text } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { highlightingFor, type Language, type LanguageDescription } from '@codemirror/language'
import { highlightTree } from '@lezer/highlight'
import { languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH } from '../types.ts'
import { grammarFor } from './grammar.ts'

/** Per-side character ceiling for synchronous inner diff-hunk tokenization; `0` disables inner tokenization. */
export const maxDiffHighlightLengthFacet = Facet.define<number, number>({
  combine: values => values[0] ?? DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH,
})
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

interface DiffHunk {
  readonly from: number
  to: number
  readonly oldGrammar: LanguageDescription
  readonly newGrammar: LanguageDescription
  readonly rows: DiffRow[]
}

interface PendingFile {
  sawOld: boolean
  sawNew: boolean
  oldGrammar: LanguageDescription | null
  newGrammar: LanguageDescription | null
  hunk: DiffHunk | null
}

interface DiffParse {
  readonly remaining: number
  readonly ranges: DecorationSet
  readonly completed: readonly DiffHunk[]
  readonly tail: PendingFile
  readonly hunks: readonly DiffHunk[]
}

function emptyPending(): PendingFile {
  return { sawOld: false, sawNew: false, oldGrammar: null, newGrammar: null, hunk: null }
}

function cloneTail(previous: PendingFile | undefined): PendingFile {
  if (previous === undefined) return emptyPending()
  const openHunk = previous.hunk === null
    ? null
    : { ...previous.hunk, rows: [...previous.hunk.rows] }
  return { ...previous, hunk: openHunk }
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

  const flushHunk = (): void => {
    if (tail.hunk !== null) {
      completed.push(tail.hunk)
      tail.hunk = null
    }
  }
  const flushFile = (): void => {
    flushHunk()
    tail = emptyPending()
  }
  const pushRow = (kind: DiffRow['kind'], docFrom: number, body: string): void => {
    const primary = tail.oldGrammar ?? tail.newGrammar
    if (primary === null) return
    const docTo = docFrom + body.length
    if (tail.hunk === null) {
      tail.hunk = {
        from: docFrom,
        to: docTo,
        oldGrammar: tail.oldGrammar ?? primary,
        newGrammar: tail.newGrammar ?? primary,
        rows: [{ kind, docFrom, body }],
      }
    } else {
      tail.hunk.to = docTo
      tail.hunk.rows.push({ kind, docFrom, body })
    }
  }

  let from = doc.line(first).from
  for (const line of doc.iterLines(first)) {
    if (line.startsWith('@@')) {
      flushHunk()
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line)
      remaining = counts === null ? 0 : Number(counts[1] ?? 1) + Number(counts[2] ?? 1)
      add.push(hunk.range(from))
    } else if (line.startsWith('diff --git ')) {
      remaining = 0
      flushFile()
      add.push(metadata.range(from))
    } else if (remaining <= 0 && line.startsWith('--- ')) {
      if (tail.sawOld || tail.sawNew) flushFile()
      tail.sawOld = true
      tail.oldGrammar = headerGrammar(line)
      add.push(metadata.range(from))
    } else if (remaining <= 0 && line.startsWith('+++ ')) {
      if (tail.sawNew || tail.hunk !== null) flushFile()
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
  const hunks = tail.hunk === null ? completed : [...completed, tail.hunk]
  return { remaining, ranges: ranges.update({ add }), completed, tail, hunks }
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
  next: StreamRow | undefined
}

function streamLength(rows: readonly DiffRow[]): number {
  let total = -1
  for (const row of rows) total += row.body.length + 1
  return total
}

function emitStream(
  state: EditorState,
  language: Language,
  sourceRows: readonly DiffRow[],
  shouldEmit: (row: DiffRow) => boolean,
  marks: Range<Decoration>[],
): void {
  let first: StreamRow | undefined
  let tail: StreamRow | undefined
  let offset = 0
  for (const row of sourceRows) {
    const end = offset + row.body.length
    const entry: StreamRow = {
      streamFrom: offset,
      streamTo: end,
      docFrom: row.docFrom,
      emit: shouldEmit(row),
      next: undefined,
    }
    if (tail === undefined) first = entry
    else tail.next = entry
    tail = entry
    offset = end + 1
  }
  const tree = language.parser.parse(sourceRows.map(row => row.body).join('\n'))
  let head = first
  highlightTree(tree, { style: tags => highlightingFor(state, tags, tree.type) }, (from, to, style) => {
    const mark = markFor(style)
    for (let row = head; row !== undefined && row.streamFrom < to; row = row.next) {
      if (row.streamTo <= from) {
        head = row.next
        continue
      }
      const start = Math.max(from, row.streamFrom)
      const end = Math.min(to, row.streamTo)
      if (row.emit && start < end) {
        marks.push(mark.range(row.docFrom + start - row.streamFrom, row.docFrom + end - row.streamFrom))
      }
    }
  })
}

function tokenizeHunk(
  state: EditorState,
  target: DiffHunk,
  loaded: ReadonlyMap<LanguageDescription, Language>,
  maxLength: number,
): readonly Range<Decoration>[] {
  const oldLang = loaded.get(target.oldGrammar)
  const newLang = loaded.get(target.newGrammar)
  const marks: Range<Decoration>[] = []
  const oldRows = target.rows.filter(row => row.kind !== 'add')
  const newRows = target.rows.filter(row => row.kind !== 'del')
  const hasDel = target.rows.some(row => row.kind === 'del')
  const hasAdd = target.rows.some(row => row.kind === 'add')
  const canRunOld = oldLang !== undefined && streamLength(oldRows) <= maxLength
  const canRunNew = newLang !== undefined && streamLength(newRows) <= maxLength
  // When the new side cannot run (oversized insertion or unloaded grammar), let the old side highlight shared context.
  const runOld = canRunOld && (hasDel || !hasAdd || !canRunNew)
  if (runOld) {
    emitStream(state, oldLang, oldRows, () => true, marks)
  }
  if (canRunNew && (hasAdd || !runOld)) {
    emitStream(state, newLang, newRows, row => !runOld || row.kind === 'add', marks)
  }
  return marks
}

const diffGrammarLoaded = StateEffect.define<LanguageDescription>()

interface CachedTokens {
  readonly dark: boolean
  readonly maxLength: number
  readonly oldLang: Language | undefined
  readonly newLang: Language | undefined
  readonly marks: readonly Range<Decoration>[]
}

/**
 * Row decorations and lazy per-hunk syntax highlighting for unified `.diff` and `.patch` files.
 * @param onHighlightFailure - reports an inner grammar load failure without disabling row coloring or search.
 * @returns CodeMirror extensions for diff previews.
 */
export function diffExtensions(onHighlightFailure: () => void): Extension {
  const highlighter = ViewPlugin.fromClass(class {
    decorations: DecorationSet
    private destroyed = false
    private readonly loaded = new Map<LanguageDescription, Language>()
    private readonly attempted = new Set<LanguageDescription>()
    private readonly cache = new WeakMap<DiffHunk, CachedTokens>()
    private readonly view: EditorView

    constructor(view: EditorView) {
      this.view = view
      this.decorations = this.build(view)
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged
        || update.startState.facet(EditorView.darkTheme) !== update.state.facet(EditorView.darkTheme)
        || update.startState.facet(maxDiffHighlightLengthFacet) !== update.state.facet(maxDiffHighlightLengthFacet)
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
      const maxLength = view.state.facet(maxDiffHighlightLengthFacet)
      if (maxLength <= 0) return Decoration.none
      const { hunks } = view.state.field(diffState)
      const dark = view.state.facet(EditorView.darkTheme)
      const marks: Range<Decoration>[] = []
      for (const target of hunks) {
        if (!view.visibleRanges.some(range => target.to >= range.from && target.from <= range.to)) continue
        this.requestLoad(target.oldGrammar)
        this.requestLoad(target.newGrammar)
        const oldLang = this.loaded.get(target.oldGrammar)
        const newLang = this.loaded.get(target.newGrammar)
        let cached = this.cache.get(target)
        if (cached === undefined || cached.dark !== dark || cached.maxLength !== maxLength
          || cached.oldLang !== oldLang || cached.newLang !== newLang) {
          cached = { dark, maxLength, oldLang, newLang, marks: tokenizeHunk(view.state, target, this.loaded, maxLength) }
          this.cache.set(target, cached)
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
