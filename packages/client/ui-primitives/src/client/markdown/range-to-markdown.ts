/**
 * Best-effort DOM-range-to-Markdown projection for one selectable content container
 * via `mdast-util-to-markdown` and `mdast-util-gfm`, recovering authored link
 * destinations, image targets, and un-truncated code-fence info strings from an
 * element-owned Symbol property. Like `copy-tex.ts`, rendered formulas export as `$…$` / `$$…$$`
 * without escaping literal `$` in prose or reverse-compiling TeX delimiter dialects.
 */

import { createContext, useCallback, useContext, useRef } from 'react'
import type * as Md from 'mdast'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { toMarkdown } from 'mdast-util-to-markdown'
import type { Options as ToMarkdownExtension } from 'mdast-util-to-markdown'
import { parseFileLink } from './file-link.ts'
import type { DisplayMath, InlineMath } from './math.ts'

/** Authored fence source metadata passed from MarkdownText to nested CodeBlocks without extra DOM nodes. */
export interface FenceSourceMeta {
  readonly lang?: string | undefined
  readonly meta?: string | undefined
  readonly code: string
}

/** Internal React context carrying un-truncated authored fence `lang` and `meta` to built-in or delegated CodeBlocks. */
export const FenceSourceContext = createContext<FenceSourceMeta | null>(null)

/**
 * Read the enclosing Markdown fence's authored info string metadata, if rendered inside MarkdownText.
 * @returns authored fence source metadata, or null for standalone CodeBlocks.
 */
export function useFenceSource(): FenceSourceMeta | null {
  return useContext(FenceSourceContext)
}

/** Authored Markdown metadata retained off-DOM for elements whose HTML attributes omit source details. */
export type MarkdownNodeMeta =
  | { readonly kind: 'link'; readonly url: string }
  | { readonly kind: 'image'; readonly alt: string; readonly url: string }
  | ({ readonly kind: 'fence' } & FenceSourceMeta)

const MARKDOWN_NODE_META = Symbol('dsh.markdownNodeMeta')

type AnnotatedElement = Element & { [MARKDOWN_NODE_META]?: MarkdownNodeMeta | undefined }

function getMarkdownNodeMeta(element: Element): MarkdownNodeMeta | undefined {
  return (element as AnnotatedElement)[MARKDOWN_NODE_META]
}

const BLOCK_BOUNDARY_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE',
  'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
  'SECTION', 'TABLE', 'TBODY', 'TFOOT', 'THEAD', 'TR', 'UL',
])

const CELL_TAGS = new Set(['TD', 'TH'])

function formatDisplayMathValue(value: string): string {
  if (value.includes('\n')) {
    return `$$\n${value}\n$$`
  }
  return `$$${value}$$`
}

const mathToMarkdownExtension: ToMarkdownExtension = {
  handlers: {
    inlineMath(node: InlineMath): string {
      return `$${node.value}$`
    },
    math(node: DisplayMath): string {
      return formatDisplayMathValue(node.value)
    },
  },
}

function renderRoot(children: Md.RootContent[]): string | null {
  if (children.length === 0) return null
  return toMarkdown(
    { type: 'root', children },
    {
      extensions: [gfmToMarkdown({ tablePipeAlign: false }), mathToMarkdownExtension],
      bullet: '-',
      rule: '-',
      fences: true,
    },
  ).trim()
}

/**
 * Bind an element's mount/unmount ref lifecycle to authored Markdown metadata,
 * deleting the entry on ref cleanup so detached elements retain no stale metadata.
 * @param meta - authored link destination, image target, or fence specification.
 * @returns React callback ref.
 */
export function useMarkdownNodeRef(meta: MarkdownNodeMeta): (element: Element | null) => void {
  const currentRef = useRef<Element | null>(null)
  return useCallback((element: Element | null) => {
    if (currentRef.current !== null && currentRef.current !== element) {
      (currentRef.current as AnnotatedElement)[MARKDOWN_NODE_META] = undefined
    }
    currentRef.current = element
    if (element !== null) {
      (element as AnnotatedElement)[MARKDOWN_NODE_META] = meta
    }
  }, [meta])
}

function isSelectableContentButton(element: Element): boolean {
  if (element.hasAttribute('data-ref-chip')) return true
  if (element.parentElement?.tagName === 'CODE') return true
  const kind = getMarkdownNodeMeta(element)?.kind
  return kind === 'link' || kind === 'image'
}

function isElementNode(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === Node.TEXT_NODE
}

function isBlockBoundaryNode(node: Node | null): boolean {
  if (node === null || !isElementNode(node)) return false
  const tag = node.tagName
  if (BLOCK_BOUNDARY_TAGS.has(tag) || tag === 'LI' || CELL_TAGS.has(tag)) return true
  if (node.classList.contains('katex-display')) return true
  return getMarkdownNodeMeta(node)?.kind === 'fence'
}

function isExcludedElement(element: Element): boolean {
  if (element.matches('[data-text-interaction-exclude], [data-code-block-banner], [hidden], [inert], .sr-only')) {
    return true
  }
  const view = element.ownerDocument.defaultView
  if (view !== null) {
    const style = view.getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return true
  }
  if (element.matches('.katex-mathml')) return true
  if (element.getAttribute('aria-hidden') === 'true' && !element.matches('.katex-html') && element.closest('.katex') === null) {
    return true
  }
  return element.tagName === 'BUTTON' && !isSelectableContentButton(element)
}

function rangeOverlapsNode(range: Range, node: Node): boolean {
  const doc = node.ownerDocument
  /* v8 ignore if -- Nodes inside an element tree always belong to a Document. */
  if (doc === null) return false
  const nodeRange = doc.createRange()
  nodeRange.selectNode(node)
  return range.compareBoundaryPoints(Range.START_TO_END, nodeRange) > 0
    && range.compareBoundaryPoints(Range.END_TO_START, nodeRange) < 0
}

function elementOf(node: Node): Element | null {
  if (isElementNode(node)) return node
  return node.parentElement
}

function isLinkElement(element: Element): boolean {
  if (element.tagName === 'A') return true
  return getMarkdownNodeMeta(element)?.kind === 'link'
}

function isFenceElement(element: Element): boolean {
  if (element.tagName === 'PRE') return true
  return getMarkdownNodeMeta(element)?.kind === 'fence'
}

function findAtomicInlineRoot(node: Node, source: Element): Element | null {
  let cursor = elementOf(node)
  let match: Element | null = null
  while (cursor !== null && cursor !== source && source.contains(cursor)) {
    if (cursor.classList.contains('katex-display') || cursor.classList.contains('katex')) {
      match = cursor
    } else if (cursor.hasAttribute('data-ref-chip')) {
      match = cursor
    } else if (isLinkElement(cursor)) {
      const parent = cursor.parentElement
      if (parent !== null && parent !== source && parent.tagName === 'CODE' && parent.closest('pre') === null) {
        match = parent
      } else {
        match = cursor
      }
    } else if (cursor.tagName === 'CODE' && cursor.closest('pre') === null && cursor.querySelector('button, a') !== null) {
      match = cursor
    }
    cursor = cursor.parentElement
  }
  return match
}

function isElementFullyWrapped(element: Element, range: Range): boolean {
  const nodeRange = element.ownerDocument.createRange()
  nodeRange.selectNode(element)
  return range.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0
    && range.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0
}

function elementHasSelectedContent(element: Element, range: Range): boolean {
  if (extractPlainVisible(element, range).trim() !== '') return true
  if ((element.classList.contains('katex') || element.classList.contains('katex-display')) && isElementFullyWrapped(element, range)) {
    return true
  }
  for (const katex of element.querySelectorAll('.katex, .katex-display')) {
    if (!isExcludedElement(katex) && isElementFullyWrapped(katex, range)) return true
  }
  for (const img of element.querySelectorAll('img')) {
    if (!isExcludedElement(img) && rangeOverlapsNode(range, img)) return true
  }
  return false
}

function expandAtomicEndpoints(source: HTMLElement, range: Range): Range {
  const expanded = range.cloneRange()
  const startAtomic = findAtomicInlineRoot(range.startContainer, source)
  if (startAtomic !== null && elementHasSelectedContent(startAtomic, range)) {
    expanded.setStartBefore(startAtomic)
    if (startAtomic.contains(range.endContainer)) {
      expanded.setEndAfter(startAtomic)
      return expanded
    }
  }
  const endAtomic = findAtomicInlineRoot(range.endContainer, source)
  if (endAtomic !== null && elementHasSelectedContent(endAtomic, range)) {
    expanded.setEndAfter(endAtomic)
  }
  return expanded
}

function preservesLineBreaks(parent: Element | null): boolean {
  /* v8 ignore if -- Text nodes inside `source` always have an Element parent. */
  if (parent === null) return false
  const view = parent.ownerDocument.defaultView
  if (view === null) return false
  const whiteSpace = view.getComputedStyle(parent).whiteSpace
  return whiteSpace === 'pre' || whiteSpace === 'pre-wrap' || whiteSpace === 'pre-line' || whiteSpace === 'break-spaces'
}

function sliceTextNode(node: Text, range: Range, rawPreformatted: boolean): string {
  let start = 0
  let end = node.data.length
  if (range.startContainer === node) {
    start = range.startOffset
  } else if (!rangeOverlapsNode(range, node)) {
    return ''
  }
  if (range.endContainer === node) {
    end = range.endOffset
  }
  if (start >= end) return ''
  const preserve = rawPreformatted || preservesLineBreaks(node.parentElement)
  if (!preserve && /^[\t\n\f\r ]*$/u.test(node.data)) {
    const prevBlock = isBlockBoundaryNode(node.previousSibling)
    const nextBlock = isBlockBoundaryNode(node.nextSibling)
    if (prevBlock || nextBlock) return ''
  }
  let adjustedStart = start
  const prevElement = node.previousSibling
  if (
    !preserve
    && adjustedStart === 0
    && prevElement !== null
    && isElementNode(prevElement)
    && prevElement.tagName === 'BR'
    && node.data.startsWith('\n')
  ) {
    adjustedStart = 1
  }
  if (adjustedStart >= end) return ''
  const slice = node.data.slice(adjustedStart, end)
  if (preserve) return slice.replace(/\r\n?/gu, '\n')
  return slice.replace(/[ \t]*[\r\n]+[ \t]*/gu, ' ')
}

function extractPlainVisible(root: Node, range: Range, rawPreformatted = false): string {
  if (isTextNode(root)) return sliceTextNode(root, range, rawPreformatted)
  if (!isElementNode(root) || isExcludedElement(root) || !rangeOverlapsNode(range, root)) return ''
  if (root.tagName === 'BR') return '\n'
  let out = ''
  const inPre = rawPreformatted || root.tagName === 'PRE'
  for (const child of root.childNodes) {
    out += extractPlainVisible(child, range, inPre)
  }
  return out
}

function isFullElementSelected(element: Element, range: Range): boolean {
  const fullRange = element.ownerDocument.createRange()
  fullRange.selectNodeContents(element)
  if (
    range.compareBoundaryPoints(Range.START_TO_START, fullRange) <= 0
    && range.compareBoundaryPoints(Range.END_TO_END, fullRange) >= 0
  ) {
    return true
  }
  const fullText = extractPlainVisible(element, fullRange).trim()
  if (fullText === '') return true
  return extractPlainVisible(element, range).trim() === fullText
}

function makeTextLikeNode(value: string, literalText: boolean): Md.Text | Md.Html {
  if (literalText) return { type: 'html', value }
  return { type: 'text', value }
}

function mergeAdjacentTextNodes(nodes: readonly Md.PhrasingContent[]): Md.PhrasingContent[] {
  const merged: Md.PhrasingContent[] = []
  for (const node of nodes) {
    const prev = merged[merged.length - 1]
    if (node.type === 'text' && prev?.type === 'text') {
      merged[merged.length - 1] = { type: 'text', value: prev.value + node.value }
    } else if (node.type === 'html' && prev?.type === 'html') {
      merged[merged.length - 1] = { type: 'html', value: prev.value + node.value }
    } else {
      merged.push(node)
    }
  }
  return merged
}

function detachEdgeWhitespace(nodes: readonly Md.PhrasingContent[]): {
  readonly leading: Md.PhrasingContent[]
  readonly core: Md.PhrasingContent[]
  readonly trailing: Md.PhrasingContent[]
} {
  const core = mergeAdjacentTextNodes(nodes)
  const leading: Md.PhrasingContent[] = []
  const trailing: Md.PhrasingContent[] = []

  for (let first = core[0]; first !== undefined; first = core[0]) {
    if (first.type === 'break') {
      leading.push(first)
      core.shift()
      continue
    }
    if (first.type === 'text' || first.type === 'html') {
      const trimmed = first.value.replace(/^[ \t\r\n]+/u, '')
      const prefix = first.value.slice(0, first.value.length - trimmed.length)
      if (prefix !== '') leading.push({ type: first.type, value: prefix })
      if (trimmed === '') {
        core.shift()
        continue
      }
      core[0] = { type: first.type, value: trimmed }
    }
    break
  }

  for (let last = core[core.length - 1]; last !== undefined; last = core[core.length - 1]) {
    if (last.type === 'break') {
      trailing.unshift(last)
      core.pop()
      continue
    }
    if (last.type === 'text' || last.type === 'html') {
      const trimmed = last.value.replace(/[ \t\r\n]+$/u, '')
      const suffix = last.value.slice(trimmed.length)
      if (suffix !== '') trailing.unshift({ type: last.type, value: suffix })
      if (trimmed === '') {
        core.pop()
        continue
      }
      core[core.length - 1] = { type: last.type, value: trimmed }
    }
    break
  }

  return { leading, core, trailing }
}

function trimPhrasing(nodes: readonly Md.PhrasingContent[]): Md.PhrasingContent[] {
  return detachEdgeWhitespace(nodes).core
}

function phrasingHasMultiline(nodes: readonly Md.PhrasingContent[]): boolean {
  for (const node of nodes) {
    if (node.type === 'break') return true
    if ((node.type === 'text' || node.type === 'html') && node.value.includes('\n')) return true
    if ('children' in node && phrasingHasMultiline(node.children)) return true
  }
  return false
}

function wrapFormattingNodes(
  type: 'strong' | 'emphasis' | 'delete',
  rawChildren: readonly Md.PhrasingContent[],
): Md.PhrasingContent[] {
  const { leading, core, trailing } = detachEdgeWhitespace(rawChildren)
  if (core.length === 0) return [...leading, ...trailing]
  return [...leading, { type, children: core }, ...trailing]
}

function extractKatexInfo(element: Element): { readonly display: boolean; readonly tex: string | undefined; readonly fallback: string } {
  const display = element.classList.contains('katex-display') || element.closest('.katex-display') !== null
  const annotation = element.querySelector('annotation[encoding="application/x-tex"]')
  const tex = annotation?.textContent.trim()
  const fallback = (element.querySelector('.katex-html') ?? element).textContent
  return { display, tex: tex === '' ? undefined : tex, fallback }
}

function nonEmptyOrNull(value: string | null | undefined): string | null {
  if (value !== undefined && value !== null && value !== '') return value
  return null
}

function encodeLocalFileDestination(url: string): string {
  if (parseFileLink(url) === undefined) return url
  const hash = url.indexOf('#')
  const pathPart = hash < 0 ? url : url.slice(0, hash)
  const fragment = hash < 0 ? '' : url.slice(hash)
  const safePath = pathPart
    .replaceAll('&', '%26')
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('<', '%3C')
    .replaceAll('>', '%3E')
    .replaceAll('[', '%5B')
    .replaceAll(']', '%5D')
    .replaceAll('|', '%7C')
    .replace(/\\(?=[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/gu, '%5C')
  return safePath + fragment
}

function isSlotWrapperElement(element: Element): boolean {
  return element.hasAttribute('data-slot')
    || element.hasAttribute('data-slot-children')
    || element.hasAttribute('data-slot-item')
}

function hasRenderedFenceContent(container: Element, range: Range): boolean {
  for (const child of container.childNodes) {
    if (isTextNode(child)) {
      if (sliceTextNode(child, range, false).trim() !== '') return true
      continue
    }
    /* v8 ignore if -- React only mounts Element or Text nodes inside a fence seat. */
    if (!isElementNode(child)) continue
    if (isExcludedElement(child) || !rangeOverlapsNode(range, child)) continue
    if (isSlotWrapperElement(child)) {
      if (hasRenderedFenceContent(child, range)) return true
      continue
    }
    return true
  }
  return false
}

function resolveFenceDetails(element: Element, range: Range): {
  readonly code: string
  readonly full: boolean
  readonly lang: string | undefined
  readonly meta: string | undefined
} {
  let metaOwner: Element | null = element
  let fenceMeta: Extract<MarkdownNodeMeta, { kind: 'fence' }> | undefined
  while (metaOwner !== null) {
    const candidate = getMarkdownNodeMeta(metaOwner)
    if (candidate?.kind === 'fence') {
      fenceMeta = candidate
      if (candidate.meta !== undefined || candidate.lang !== undefined) break
    }
    metaOwner = metaOwner.parentElement
  }
  const pre = element.tagName === 'PRE' ? element : element.querySelector('pre')
  let lang = fenceMeta?.lang
  if (lang === undefined && pre !== null) {
    const codeChild = pre.querySelector('code')
    const classMatch = /language-([^\s]+)/u.exec(codeChild?.className ?? '')
    lang = classMatch?.[1]
  }
  if (pre === null) {
    // Preserve custom-rendered fences (e.g. Mermaid SVG, Canvas, Artifact iframe) even without DOM text,
    // while suppressing unrendered fences whose delegate returned null (such as hidden action-card blocks).
    if (!hasRenderedFenceContent(element, range)) {
      return { code: '', full: false, lang, meta: fenceMeta?.meta }
    }
    /* v8 ignore next -- Non-<pre> fence elements always carry registered fence metadata. */
    const delegatedCode = fenceMeta?.code ?? ''
    return { code: delegatedCode, full: true, lang, meta: fenceMeta?.meta }
  }
  for (let cursor: Element | null = pre; cursor !== null && cursor !== element; cursor = cursor.parentElement) {
    if (isExcludedElement(cursor)) {
      return { code: '', full: false, lang, meta: fenceMeta?.meta }
    }
  }
  const fullRange = pre.ownerDocument.createRange()
  fullRange.selectNodeContents(pre)
  const fullCode = extractPlainVisible(pre, fullRange, true)
  const selectedCode = extractPlainVisible(pre, range, true)
  const full = fullCode === '' || selectedCode === fullCode
  let code = selectedCode
  if (full && fenceMeta !== undefined) {
    code = fenceMeta.code
  }
  return { code, full, lang, meta: fenceMeta?.meta }
}

function buildImageNodes(element: Element, literalText: boolean): Md.PhrasingContent[] {
  const meta = getMarkdownNodeMeta(element)
  if (meta?.kind === 'image') {
    return [{ type: 'image', alt: meta.alt, url: encodeLocalFileDestination(meta.url) }]
  }
  const alt = element.getAttribute('alt') ?? ''
  const src = element.getAttribute('src') ?? ''
  if (src === '') {
    return alt === '' ? [] : [makeTextLikeNode(alt, literalText)]
  }
  return [{ type: 'image', alt, url: encodeLocalFileDestination(src) }]
}

function buildLinkNodes(element: Element, range: Range, literalText: boolean): Md.PhrasingContent[] {
  if (!elementHasSelectedContent(element, range)) return []
  const meta = getMarkdownNodeMeta(element)
  let url = element.getAttribute('href') ?? ''
  if (meta?.kind === 'link') {
    url = meta.url
  }
  const fullRange = element.ownerDocument.createRange()
  fullRange.selectNodeContents(element)
  const children = trimPhrasing(buildInlineChildren(element, fullRange, literalText))
  if (url === '') return children
  return [{ type: 'link', url: encodeLocalFileDestination(url), children }]
}

function buildInlineNodes(node: Node, range: Range, literalText: boolean): Md.PhrasingContent[] {
  if (isTextNode(node)) {
    const text = sliceTextNode(node, range, false)
    if (text === '') return []
    const inLiteralQuote = literalText || node.parentElement?.closest('[data-quote-preview]') !== null
    return [makeTextLikeNode(text, inLiteralQuote)]
  }
  if (!isElementNode(node) || isExcludedElement(node) || !rangeOverlapsNode(range, node)) return []

  const meta = getMarkdownNodeMeta(node)
  if (meta?.kind === 'image' || node.tagName === 'IMG') {
    return buildImageNodes(node, literalText)
  }
  if (node.classList.contains('katex-display') || node.classList.contains('katex')) {
    if (!elementHasSelectedContent(node, range)) return []
    const info = extractKatexInfo(node)
    if (info.tex === undefined) {
      return info.fallback === '' ? [] : [makeTextLikeNode(info.fallback, literalText)]
    }
    if (info.display) {
      return [{ type: 'html', value: formatDisplayMathValue(info.tex) }]
    }
    return [{ type: 'inlineMath', value: info.tex }]
  }
  if (node.hasAttribute('data-ref-chip')) {
    if (!elementHasSelectedContent(node, range)) return []
    const raw = nonEmptyOrNull(node.getAttribute('title')) ?? node.textContent
    return raw === '' ? [] : [{ type: 'html', value: raw }]
  }
  if (node.tagName === 'BR') return [{ type: 'break' }]
  if (node.tagName === 'CODE' && node.closest('pre') === null) {
    const text = extractPlainVisible(node, range, false).replace(/\r?\n|\r/gu, ' ')
    return text === '' ? [] : [{ type: 'inlineCode', value: text }]
  }
  if (isLinkElement(node)) {
    return buildLinkNodes(node, range, literalText)
  }
  const localLiteral = literalText || node.hasAttribute('data-quote-preview')
  const inner = buildInlineChildren(node, range, localLiteral)
  if (inner.length === 0) return []
  const tag = node.tagName
  if (tag === 'STRONG' || tag === 'B') return wrapFormattingNodes('strong', inner)
  if (tag === 'EM' || tag === 'I') return wrapFormattingNodes('emphasis', inner)
  if (tag === 'DEL' || tag === 'S') return wrapFormattingNodes('delete', inner)
  return inner
}

function buildInlineChildren(parent: Element, range: Range, literalText: boolean): Md.PhrasingContent[] {
  const out: Md.PhrasingContent[] = []
  for (const child of parent.childNodes) {
    out.push(...buildInlineNodes(child, range, literalText))
  }
  return out
}

function parseTableAlign(align: string): Md.AlignType {
  if (align === 'left' || align === 'center' || align === 'right') return align
  return null
}

function buildTableNode(table: Element, range: Range, literalText: boolean): Md.Table | null {
  const doc = table.ownerDocument
  const headRow = table.querySelector('thead tr')
  const allRows = [...table.querySelectorAll('tr')]
  const touchedRows: Array<{ readonly row: Element; readonly isHead: boolean; readonly cells: readonly Element[] }> = []
  const touchedCols = new Set<number>()

  for (const row of allRows) {
    if (!rangeOverlapsNode(range, row)) continue
    const cells = [...row.children].filter(child => CELL_TAGS.has(child.tagName))
    let rowTouched = false
    for (const [colIndex, cell] of cells.entries()) {
      if (!rangeOverlapsNode(range, cell)) continue
      const cellRange = doc.createRange()
      cellRange.selectNodeContents(cell)
      const selectedPhrasing = trimPhrasing(buildInlineChildren(cell, range, literalText))
      const fullPhrasing = trimPhrasing(buildInlineChildren(cell, cellRange, literalText))
      if (selectedPhrasing.length > 0 || fullPhrasing.length === 0) {
        touchedCols.add(colIndex)
        rowTouched = true
      }
    }
    if (rowTouched) {
      touchedRows.push({ row, isHead: row === headRow, cells })
    }
  }

  const firstTouched = touchedRows[0]
  if (firstTouched === undefined) return null
  const orderedCols = [...touchedCols].sort((a, b) => a - b)

  const alignSourceRow = headRow ?? firstTouched.row
  const alignSourceCells = [...alignSourceRow.children].filter(child => CELL_TAGS.has(child.tagName))
  const align: Md.AlignType[] = orderedCols.map((colIndex) => {
    const cell = alignSourceCells[colIndex] as HTMLElement | undefined
    return parseTableAlign(cell?.style.textAlign ?? '')
  })

  const buildRow = (cells: readonly Element[], cellRange: Range): Md.TableRow => ({
    type: 'tableRow',
    children: orderedCols.map((colIndex): Md.TableCell => {
      const cell = cells[colIndex]
      if (cell === undefined) return { type: 'tableCell', children: [] }
      return {
        type: 'tableCell',
        children: trimPhrasing(buildInlineChildren(cell, cellRange, literalText)),
      }
    }),
  })

  const rows: Md.TableRow[] = []
  const fullTableRange = doc.createRange()
  fullTableRange.selectNodeContents(table)

  if (headRow !== null) {
    const headEntry = touchedRows.find(entry => entry.isHead)
    const headCells = [...headRow.children].filter(child => CELL_TAGS.has(child.tagName))
    rows.push(buildRow(headCells, headEntry === undefined ? fullTableRange : range))
    for (const entry of touchedRows) {
      if (!entry.isHead) rows.push(buildRow(entry.cells, range))
    }
    return { type: 'table', align, children: rows }
  }

  const [, ...restRows] = touchedRows
  rows.push(buildRow(firstTouched.cells, range))
  for (const entry of restRows) {
    rows.push(buildRow(entry.cells, range))
  }
  return { type: 'table', align, children: rows }
}

function resolveOrderedStart(list: Element, firstItem: Element): number {
  const rawStart = list.getAttribute('start')
  const parsed = rawStart === null ? 1 : Number.parseInt(rawStart, 10)
  const base = Number.isFinite(parsed) ? parsed : 1
  const items = [...list.children].filter(child => child.tagName === 'LI')
  const index = Math.max(0, items.indexOf(firstItem))
  return base + index
}

function buildListItemNode(item: Element, range: Range, literalText: boolean): Md.ListItem | null {
  const looseItem = [...item.children].some(child => child.tagName === 'P')
  const children = buildContainerBlocks(item, range, literalText)
  if (children.length === 0) return null
  const isTask = item.classList.contains('task-list-item')
  const checkbox = isTask ? item.querySelector<HTMLInputElement>('input[type="checkbox"]') : null
  const checked = isTask ? checkbox?.checked === true : null
  return {
    type: 'listItem',
    checked,
    spread: looseItem,
    children,
  }
}

function buildListNode(list: Element, range: Range, literalText: boolean): Md.List | null {
  const ordered = list.tagName === 'OL'
  const items: Md.ListItem[] = []
  let firstElement: Element | null = null
  let loose = false
  for (const child of list.children) {
    if (child.tagName !== 'LI' || !rangeOverlapsNode(range, child)) continue
    if ([...child.children].some(grand => grand.tagName === 'P')) loose = true
    const built = buildListItemNode(child, range, literalText)
    if (built !== null) {
      firstElement ??= child
      items.push(built)
    }
  }
  if (firstElement === null) return null
  return {
    type: 'list',
    ordered,
    start: ordered ? resolveOrderedStart(list, firstElement) : null,
    spread: loose,
    children: items,
  }
}

function isBlockElement(element: Element): boolean {
  if (BLOCK_BOUNDARY_TAGS.has(element.tagName)) return true
  if (element.classList.contains('katex-display')) return true
  return isFenceElement(element)
}

const HEADING_DEPTHS = [1, 2, 3, 4, 5, 6] as const

function toHeadingDepth(tag: string): 1 | 2 | 3 | 4 | 5 | 6 {
  /* v8 ignore next -- Callers guard with `/^H[1-6]$/u.test(tag)` before converting. */
  return HEADING_DEPTHS[Number(tag.slice(1)) - 1] ?? 1
}

function buildCodeFenceNode(lang: string | undefined, meta: string | undefined, value: string): Md.Code {
  return {
    type: 'code',
    lang: nonEmptyOrNull(lang),
    meta: nonEmptyOrNull(meta),
    value: value.replace(/\r\n?/gu, '\n'),
  }
}

function buildDisplayMathBlockNodes(element: Element, range: Range, literalText: boolean): Md.BlockContent[] {
  if (!elementHasSelectedContent(element, range)) return []
  const info = extractKatexInfo(element)
  if (info.tex !== undefined) {
    return [{ type: 'math', value: info.tex }]
  }
  const fallback = info.fallback.trim()
  return fallback === '' ? [] : [{ type: 'paragraph', children: [makeTextLikeNode(fallback, literalText)] }]
}

function buildBlockNodes(element: Element, range: Range, literalText: boolean): Md.BlockContent[] {
  if (isFenceElement(element)) {
    const mathDisplay = element.querySelector('.katex-display')
    if (mathDisplay !== null && element.tagName !== 'PRE' && element.querySelector('pre') === null) {
      return buildDisplayMathBlockNodes(mathDisplay, range, literalText)
    }
    const fence = resolveFenceDetails(element, range)
    if (fence.code.trim() === '' && !fence.full) return []
    return [buildCodeFenceNode(fence.lang, fence.meta, fence.code)]
  }
  if (element.classList.contains('katex-display')) {
    return buildDisplayMathBlockNodes(element, range, literalText)
  }
  const tag = element.tagName
  if (tag === 'HR') return [{ type: 'thematicBreak' }]
  if (/^H[1-6]$/u.test(tag)) {
    const children = trimPhrasing(buildInlineChildren(element, range, literalText))
    if (children.length === 0) return []
    const depth = toHeadingDepth(tag)
    return [{ type: 'heading', depth, children }]
  }
  if (tag === 'P') {
    const children = trimPhrasing(buildInlineChildren(element, range, literalText))
    return children.length === 0 ? [] : [{ type: 'paragraph', children }]
  }
  if (tag === 'BLOCKQUOTE') {
    const children = buildContainerBlocks(element, range, literalText)
    return children.length === 0 ? [] : [{ type: 'blockquote', children }]
  }
  if (tag === 'UL' || tag === 'OL') {
    const list = buildListNode(element, range, literalText)
    return list === null ? [] : [list]
  }
  if (tag === 'TABLE') {
    const table = buildTableNode(element, range, literalText)
    return table === null ? [] : [table]
  }
  return buildContainerBlocks(element, range, literalText)
}

function buildContainerBlocks(container: Element, range: Range, literalText: boolean): Md.BlockContent[] {
  const blocks: Md.BlockContent[] = []
  let inlineBuffer: Md.PhrasingContent[] = []
  const flushInline = (): void => {
    const trimmed = trimPhrasing(inlineBuffer)
    if (trimmed.length > 0) {
      blocks.push({ type: 'paragraph', children: trimmed })
    }
    inlineBuffer = []
  }

  for (const child of container.childNodes) {
    if (isElementNode(child)) {
      if (isExcludedElement(child) || !rangeOverlapsNode(range, child)) continue
      if (isBlockElement(child)) {
        flushInline()
        blocks.push(...buildBlockNodes(child, range, literalText))
        continue
      }
    }
    inlineBuffer.push(...buildInlineNodes(child, range, literalText))
  }
  flushInline()
  return blocks
}

function degradeSingleParagraph(
  container: Element,
  range: Range,
  literalText: boolean,
): string | null | undefined {
  const innerBlocks = buildContainerBlocks(container, range, literalText)
  if (innerBlocks.length === 0) return null
  const firstBlock = innerBlocks[0]
  if (
    innerBlocks.length === 1
    && firstBlock?.type === 'paragraph'
    && !phrasingHasMultiline(firstBlock.children)
  ) {
    return renderRoot([firstBlock])
  }
  return undefined
}

function serializeSingleBlockInterior(source: HTMLElement, range: Range, literalText: boolean): string | null | undefined {
  const common = elementOf(range.commonAncestorContainer)
  /* v8 ignore if -- Ranges inside `source` always have an Element common ancestor. */
  if (common === null) return undefined

  for (let ancestor: Element | null = common; ancestor !== null && ancestor !== source; ancestor = ancestor.parentElement) {
    if (isExcludedElement(ancestor)) return null
  }

  for (let cursor: Element | null = common; cursor !== null && cursor !== source; cursor = cursor.parentElement) {
    const tag = cursor.tagName
    // Nested paragraphs still need the enclosing list, quote or table rules.
    if (isFenceElement(cursor) || (tag === 'P' && cursor.parentElement === source)) {
      return renderRoot(buildBlockNodes(cursor, range, literalText))
    }
    if (CELL_TAGS.has(tag)) {
      const phrasing = trimPhrasing(buildInlineChildren(cursor, range, literalText))
      return renderRoot(phrasing.length === 0 ? [] : [{ type: 'paragraph', children: phrasing }])
    }
    if (/^H[1-6]$/u.test(tag)) {
      const phrasing = trimPhrasing(buildInlineChildren(cursor, range, literalText))
      if (phrasing.length === 0) return null
      if (!isFullElementSelected(cursor, range)) {
        return renderRoot([{ type: 'paragraph', children: phrasing }])
      }
      const depth = toHeadingDepth(tag)
      return renderRoot([{ type: 'heading', depth, children: phrasing }])
    }
    if (tag === 'TABLE' || tag === 'UL' || tag === 'OL') {
      return renderRoot(buildBlockNodes(cursor, range, literalText))
    }
    if (tag === 'BLOCKQUOTE') {
      if (!isFullElementSelected(cursor, range)) {
        const degraded = degradeSingleParagraph(cursor, range, literalText)
        if (degraded !== undefined) return degraded
      }
      return renderRoot(buildBlockNodes(cursor, range, literalText))
    }
    if (tag === 'LI') {
      if (!isFullElementSelected(cursor, range)) {
        const degraded = degradeSingleParagraph(cursor, range, literalText)
        if (degraded !== undefined) return degraded
      }
      const listParent = cursor.parentElement
      const ordered = listParent !== null && listParent.tagName === 'OL'
      const itemNode = buildListItemNode(cursor, range, literalText)
      if (itemNode === null) return null
      return renderRoot([{
        type: 'list',
        ordered,
        start: ordered ? resolveOrderedStart(listParent, cursor) : null,
        spread: false,
        children: [itemNode],
      }])
    }
  }

  return undefined
}

/**
 * Serialize a validated DOM range within one selection source into GFM + TeX Markdown,
 * preserving authored link destinations, fenced code languages, list markers, table
 * headers, formulas, and atomic UserText reference tokens.
 * @param source - enclosing `[data-text-interaction-source]` root element.
 * @param range - non-collapsed range contained in `source`.
 * @returns trimmed Markdown excerpt, or null when the selection contains no selectable content.
 */
export function rangeToMarkdown(source: HTMLElement, range: Range): string | null {
  if (range.collapsed || isExcludedElement(source)) return null
  if (!source.contains(range.startContainer) || !source.contains(range.endContainer)) return null

  const literalText = source.hasAttribute('data-message-bubble')
  const expanded = expandAtomicEndpoints(source, range)
  const interior = serializeSingleBlockInterior(source, expanded, literalText)
  if (interior !== undefined) return interior

  return renderRoot(buildContainerBlocks(source, expanded, literalText))
}
