/**
 * Renders parsed Markdown directly so streaming can reuse settled blocks. Keep raw HTML literal, disable
 * trusted KaTeX commands and require absolute HTTP(S) images. Unknown extension nodes render nothing.
 * @see [Rendering agent output](../../../README.md#rendering-agent-output)
 */

import type { HTMLAttributes, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { Fragment, createElement, useCallback, useMemo, useRef, useState } from 'react'
import type { Key, ReactNode } from 'react'
import clsx from 'clsx'
import type * as Md from 'mdast'
import { normalizeUri } from 'micromark-util-sanitize-uri'
import type { CodeToolbarLabels } from '../CodeToolbar.tsx'
import { FenceCodeBlock, FenceMathBlock } from './FenceBlocks.tsx'
import { isExplicitFilePath, parseFileLink } from './file-link.ts'
import { renderTexToReact } from './katex.tsx'
import type {} from './math.ts'
import { LinkIconMedium, classifyLinkPath } from '../LinkIcon.tsx'
import { useMarkdownDelegate } from './MarkdownDelegate.tsx'
import { HoverCard } from '../HoverCard.tsx'
import { DraggableImage } from '../DraggableImage.tsx'
import { ImageLightbox } from '../ImageLightbox.tsx'
import { ImagePreview } from '../ImagePreview.tsx'
import type { PositionedBlock } from './incremental.ts'
import {
  FenceSourceContext,
  useMarkdownNodeRef,
  type FenceSourceMeta,
  type MarkdownNodeMeta,
} from './range-to-markdown.ts'
import css from './MarkdownText.module.css'

/** Copy-button labels forwarded to fence CodeBlocks (this package is cordis-free, so copy arrives via props). */
export interface MarkdownCodeLabels {
  /** Copy-button idle label. */
  copyLabel: string
  /** Copy-button label during the post-copy confirmation window. */
  copiedLabel: string
  /** Shared card controls; omitted for custom toolbar layouts. */
  toolbarLabels?: CodeToolbarLabels | undefined
}

/** Localized chrome for a Markdown document. */
export interface MarkdownLabels {
  code: MarkdownCodeLabels
  footnotes: string
}

function sanitizeUrl(url: string): string {
  if (isExplicitFilePath(url)) return ''
  try {
    switch (new URL(url).protocol) {
      case 'javascript:':
      case 'vbscript:':
      case 'data:':
      case 'blob:':
        return ''
      default:
        return url
    }
  } catch {
    // Relative and otherwise unparsable destinations are disallowed alongside
    // disallowed protocols; new URL() has no other failure mode for strings.
    return ''
  }
}

function remoteImageUrl(url: string): string | undefined {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:' ? url : undefined
  } catch {
    // Same single failure mode as above: not an absolute URL.
    return undefined
  }
}

/** Authenticated Host media routes as the Desktop application addresses them. */
const DESKTOP_MEDIA_ROUTES = [
  'dsh-app://app/api/file?', 'dsh-app://app/api/plugin-market/detail-file?', 'dsh-app://app/api/plugin-manager/detail-file?',
]

/** Rewritten images may use Web media protocols or the Desktop application's media routes. */
function vocabularyImageUrl(url: string): string | undefined {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:' || protocol === 'blob:' || protocol === 'data:'
      || DESKTOP_MEDIA_ROUTES.some(route => url.startsWith(route))
      ? url
      : undefined
  } catch {
    // A vocabulary result must be an absolute URL; anything else stays a miss.
    return undefined
  }
}

/**
 * The displayable source for one image destination: absolute HTTP(S) as
 * authored, otherwise the context's local-path vocabulary when it vouches for
 * the destination. Either miss leaves the authored fallback (alt text) to the
 * caller.
 * @param url - The authored markdown destination.
 * @param pathImages - Rewriting vocabulary, when the render pass has one.
 * @param load - The mounted image's load number for rewritten URLs.
 * @returns The displayable image URL, or undefined.
 */
function imageSource(url: string, pathImages: MarkdownPathImages | undefined, load: number): string | undefined {
  const remote = remoteImageUrl(sanitizeUrl(normalizeUri(url)))
  if (remote !== undefined) return remote
  const rewritten = pathImages?.resolve(url)
  const allowed = rewritten === undefined ? undefined : vocabularyImageUrl(rewritten)
  return allowed === undefined ? undefined : freshImageUrl(allowed, load)
}

// A module counter, not useId: useId derives from tree position, so images at
// the same position in two sessions would share a URL.
let imageLoads = 0
const nextImageLoad = (): number => ++imageLoads

/**
 * Tag a Host file-route image URL with its mount's load number. Browsers reuse
 * a same-URL image within one document despite `no-store`, so without the tag
 * a newly rendered image of a rewritten file would show the earlier bytes.
 * @param url - Absolute resolved image URL; URLs outside the `api/file` route stay unchanged.
 * @param load - Number allocated once per mounted image or file link.
 * @returns The URL with a `load` query parameter, or the unchanged URL.
 */
function freshImageUrl(url: string, load: number): string {
  let fresh: URL
  try { fresh = new URL(url) }
  catch { return url } // Only an unparsable owner-supplied URL throws; it is emitted as before.
  if (!fresh.pathname.endsWith('/api/file')) return url
  // Appending preserves the resolver's existing query encoding.
  fresh.search = `${fresh.search === '' ? '?' : `${fresh.search}&`}load=${load}`
  return fresh.href
}

/** Link/image reference targets collected from a document (first definition per identifier wins, as in CommonMark). */
export interface ReferenceTargets {
  /** Link/image definitions keyed by upper-cased identifier. */
  definitions: Map<string, Md.Definition>
  /** Footnote definitions keyed by upper-cased identifier. */
  footnotes: Map<string, Md.FootnoteDefinition>
}

/**
 * Create an empty {@link ReferenceTargets}.
 * @returns Fresh empty maps.
 */
export function createReferenceTargets(): ReferenceTargets {
  return { definitions: new Map(), footnotes: new Map() }
}

/**
 * Record every definition and footnote definition under `nodes` into
 * `targets`, depth-first, keeping the first definition per identifier.
 * @param nodes - Subtrees to walk (top-level blocks or any nested children).
 * @param targets - Accumulator, typically shared across incremental segments.
 */
export function collectReferenceTargets(
  nodes: readonly Md.RootContent[],
  targets: ReferenceTargets,
): void {
  for (const node of nodes) {
    if (node.type === 'definition') {
      const id = node.identifier.toUpperCase()
      if (!targets.definitions.has(id)) targets.definitions.set(id, node)
    } else if (node.type === 'footnoteDefinition') {
      const id = node.identifier.toUpperCase()
      if (!targets.footnotes.has(id)) targets.footnotes.set(id, node)
    }
    if ('children' in node) collectReferenceTargets(node.children, targets)
  }
}

/**
 * Local-path image vocabulary for image destinations: the owner maps an
 * authored destination that fails the remote-URL allowlist (an absolute local
 * file path, for example) to a displayable URL it can vouch for. Absent
 * wherever no such vocabulary exists, authored local destinations keep their
 * documented fallback (the image's alt text). Rewritten destinations must be
 * absolute; the renderer re-checks their protocol before emitting them.
 */
export interface MarkdownPathImages {
  /**
   * Resolve one authored image destination.
   * @param value - The destination exactly as the markdown author wrote it.
   * @returns A displayable absolute URL, or undefined when the destination
   * names no displayable image — it then stays inert alt text. The renderer
   * appends a per-mount `load` query parameter to `api/file` route results.
   */
  resolve(value: string): string | undefined
}

/**
 * File-mention affordance for inline code: the owner resolves an authored
 * token to the file it names, using its own vocabulary of real files — the
 * renderer never guesses at what looks like a path.
 */
export interface MarkdownFileMentions {
  /**
   * Resolve one inline-code token.
   * @param value - The authored token, exactly as written.
   * @returns The opener with its accessible label and full-path title, or
   * undefined when the token names no known file — it then stays inert code.
   */
  resolve(value: string): {
    open: () => void
    contextMenuProps?: Pick<HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'tabIndex'>
    label: string
    title: string
  } | undefined
}

/**
 * One render pass's state: immutable options and targets plus the footnote
 * numbering accumulated in document order while references render.
 */
export interface MarkdownRenderContext {
  /** Streaming arm: fences highlight incrementally as they grow; TeX (including ```math fences) stays literal until the settled pass. */
  readonly streaming: boolean
  /** Localized fence copy-button labels. */
  readonly labels: MarkdownLabels
  /** Inside a blockquote's children: tables there always fill the quote's width. */
  readonly inBlockquote?: boolean
  /** Inline-code file mentions; absent wherever no opener vocabulary exists. */
  readonly fileMentions: MarkdownFileMentions | undefined
  /** Local-path image vocabulary; absent wherever no rewriting owner exists. */
  readonly pathImages: MarkdownPathImages | undefined
  /** Raw HTML renders nothing instead of literal text. */
  readonly omitHtml: boolean
  /** Settled root opted into text selection interactions, retaining off-DOM local-link metadata even without openFile. */
  readonly textInteractionSource?: boolean
  /** Inside an anchor's children: interactive mentions must not nest there. */
  readonly inLink?: boolean
  /** Rendering an image that is alone on its source line in a paragraph with other content. */
  readonly imageLine?: ImageLine
  /** Reference targets visible to this pass. */
  readonly targets: ReferenceTargets
  /** Footnote identifiers in first-reference order; a footnote's number is its 1-based index here. */
  readonly footnoteOrder: string[]
  /** References rendered per identifier; drives the section's back-reference count. */
  readonly footnoteCounts: Map<string, number>
}

/**
 * Render top-level blocks. Nodes that render nothing (definitions, unmapped
 * types) are dropped rather than kept as null placeholders, matching the
 * replaced pipeline's child lists so separator newlines land identically.
 * @param blocks - Blocks with their stream-stable render keys.
 * @param context - The pass state; footnote numbering mutates in document order.
 * @returns One React node per rendered block.
 */
export function renderBlocks(
  blocks: readonly PositionedBlock[],
  context: MarkdownRenderContext,
): ReactNode[] {
  return blocks
    .map(block => renderNode(block.node, block.key, context))
    .filter(element => element !== null)
}

/**
 * Interleave the newline text nodes the replaced pipeline emitted between
 * block-level children. They are invisible between elements but coalesce
 * into adjacent literal raw-HTML text, where the DOM parity fixtures pin
 * them.
 * @param elements - Rendered block children with empty renders already dropped.
 * @param edges - Also emit the leading and trailing newline (hast's loose wrap).
 * @returns The interleaved children.
 */
export function wrapBlockChildren(elements: readonly ReactNode[], edges: boolean): ReactNode[] {
  const wrapped: ReactNode[] = []
  for (const element of elements) {
    if (edges || wrapped.length > 0) wrapped.push('\n')
    wrapped.push(element)
  }
  if (edges && elements.length > 0) wrapped.push('\n')
  return wrapped
}

/**
 * A block child rendered for a parent that must tell paragraphs apart from
 * other blocks (list items unwrap them when tight; footnote bodies receive
 * their back-references inside the trailing paragraph).
 */
type BlockEntry = { paragraph: ReactNode[] } | { element: ReactNode }

/** Render container children into {@link BlockEntry} values, dropping empty renders. */
function renderBlockEntries(
  blocks: readonly Md.RootContent[],
  context: MarkdownRenderContext,
): BlockEntry[] {
  const entries: BlockEntry[] = []
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'paragraph') {
      entries.push({ paragraph: renderParagraph(block.children, context) })
    } else {
      const element = renderNode(block, index, context)
      if (element !== null) entries.push({ element })
    }
  }
  return entries
}

function renderChildren(
  nodes: readonly Md.RootContent[],
  context: MarkdownRenderContext,
): ReactNode[] {
  return nodes.map((node, index) => renderNode(node, index, context))
}

/** The sides on which an image on a line of its own meets other content of its paragraph. */
interface ImageLine {
  readonly above: boolean
  readonly below: boolean
}

function imageLineClass(line: ImageLine | undefined): string | undefined {
  return line && clsx(css.imageLine, line.above && css.contentAbove, line.below && css.contentBelow)
}

function isImage(node: Md.PhrasingContent | undefined): boolean {
  return node?.type === 'image' || node?.type === 'imageReference'
}

/** Whether the image at `index` shares its source line with no other content of the paragraph. */
function aloneOnLine(nodes: readonly Md.PhrasingContent[], index: number): boolean {
  const before = nodes[index - 1]
  const after = nodes[index + 1]
  return (before === undefined || before.type === 'break' || (before.type === 'text' && /\n[^\S\n]*$/u.test(before.value)))
    && (after === undefined || after.type === 'break' || (after.type === 'text' && /^[^\S\n]*\n/u.test(after.value)))
}

/**
 * Render a paragraph's children. Beside text or other content, an image alone on its source line
 * renders as a block, so the caption on the next line sits under it; the block ends its line, which
 * replaces a hard break after it. A paragraph of images only keeps them side by side.
 */
function renderParagraph(nodes: readonly Md.PhrasingContent[], context: MarkdownRenderContext): ReactNode[] {
  const imagesOnly = nodes.every(node => isImage(node) || node.type === 'break'
    || (node.type === 'text' && node.value.trim() === ''))
  if (imagesOnly) return renderChildren(nodes, context)
  const ownLine = (index: number) => isImage(nodes[index]) && aloneOnLine(nodes, index)
  return nodes.map((node, index) => {
    if (node.type === 'break' && ownLine(index - 1)) return '\n'
    if (!ownLine(index)) return renderNode(node, index, context)
    return renderNode(node, index, { ...context, imageLine: { above: index > 0, below: index < nodes.length - 1 } })
  })
}

function renderNode(node: Md.RootContent, key: Key, context: MarkdownRenderContext): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value
    case 'paragraph':
      return <p key={key}>{renderParagraph(node.children, context)}</p>
    case 'heading':
      return createElement(`h${node.depth}`, { key }, ...renderChildren(node.children, context))
    case 'blockquote':
      return (
        <blockquote key={key}>
          {wrapBlockChildren(
            renderChildren(node.children, { ...context, inBlockquote: true }).filter(child => child !== null),
            true,
          )}
        </blockquote>
      )
    case 'thematicBreak':
      return <hr key={key} />
    case 'break':
      // The replaced pipeline emitted a newline text node after each <br>.
      return <Fragment key={key}><br />{'\n'}</Fragment>
    case 'strong':
      return <strong key={key}>{renderChildren(node.children, context)}</strong>
    case 'emphasis':
      return <em key={key}>{renderChildren(node.children, context)}</em>
    case 'delete':
      return <del key={key}>{renderChildren(node.children, context)}</del>
    case 'inlineCode': {
      // Parity with mdast-util-to-hast: inline code renders line endings as spaces.
      const value = node.value.replace(/\r?\n|\r/g, ' ')
      // An inline-code token that is entirely an absolute HTTP(S) URL keeps
      // its code chrome and gains the same safe external anchor as a link;
      // commands, partial URLs, and other schemes stay inert. The value is
      // authored text, not a parsed destination, so no normalizeUri: port,
      // path, and query render unchanged.
      const href = inlineCodeHttpUrl(value)
      if (href !== undefined) {
        return <code key={key}>{renderSafeLink(href, [value], 'link', true, href, context.textInteractionSource === true)}</code>
      }
      // A token the owner's file-mention vocabulary recognizes opens that
      // file; the resolver, not this renderer, decides what names a file.
      // Inside an anchor the token stays inert — a button cannot nest there.
      const mention = context.inLink === true ? undefined : context.fileMentions?.resolve(value)
      if (mention !== undefined) {
        return (
          <code key={key}>
            <InlineCodeFileMention value={value} mention={mention} />
          </code>
        )
      }
      return <code key={key}>{value}</code>
    }
    case 'html':
      // No HTML parser enters the pipeline: raw HTML is literal text, or nothing where the owner omits it.
      return context.omitHtml ? null : node.value
    case 'code':
      return renderCode(node, key, context)
    case 'math':
      return <Fragment key={key}>{renderTexToReact(node.value, true)}</Fragment>
    case 'inlineMath':
      return <Fragment key={key}>{renderTexToReact(node.value, false)}</Fragment>
    case 'list':
      return renderList(node, key, context)
    case 'listItem':
      // Reachable only in hand-built trees: the grammar emits items inside lists.
      return renderListItem(node, listItemLoose(node), key, context)
    case 'table':
      return renderTable(node, key, context)
    case 'link':
      return renderAnchor(
        node.url, renderChildren(node.children, { ...context, inLink: true }), key,
        !anchorWrapsOnlyImages(node.children), context.streaming, context.textInteractionSource === true,
      )
    case 'linkReference':
      return renderLinkReference(node, key, context)
    case 'image':
      return renderImage(node.url, node.alt ?? '', key, context)
    case 'imageReference':
      return renderImageReference(node, key, context)
    case 'footnoteReference':
      return renderFootnoteReference(node, key, context)
    case 'definition':
    case 'footnoteDefinition':
      // Targets render elsewhere: definitions resolve references in place;
      // footnote bodies render in the trailing section.
      return null
    default:
      // Documented default for the merge-extensible union: node types without
      // a mapping (tableRow/tableCell outside a table, frontmatter, future
      // grammar contributions) render nothing.
      return null
  }
}

function EmptyFencePre({ authoredLang, meta }: {
  readonly authoredLang: string | undefined
  readonly meta: string | undefined
}): ReactNode {
  const nodeMeta = useMemo((): MarkdownNodeMeta => ({ kind: 'fence', lang: authoredLang, meta, code: '' }), [authoredLang, meta])
  const preRef = useMarkdownNodeRef(nodeMeta)
  return (
    <pre ref={preRef}>
      <code className={authoredLang === undefined ? undefined : `language-${authoredLang}`} />
    </pre>
  )
}

function renderCode(node: Md.Code, key: Key, context: MarkdownRenderContext): ReactNode {
  const language = node.lang ?? undefined
  const meta = node.meta ?? undefined
  if (node.value === '') {
    // Parity: the replaced pipeline kept the stock <pre> for an empty fence.
    return <EmptyFencePre key={key} authoredLang={language} meta={meta} />
  }
  // The replaced pipeline recovered the grammar id from the hast class with
  // /language-([\w-]+)/, which truncates at the first non-word character.
  const lang = language === undefined ? undefined : /^[\w-]+/.exec(language)?.[0]
  // Streaming keys are source offsets, stable while the fence grows, so the
  // block instance (and its incremental highlight session) survives every
  // chunk. A fence whose info string is still mid-chunk has no content yet and
  // took the empty-fence arm above, so `lang` here is final.
  if (lang === undefined) {
    return (
      <FenceSourceContext.Provider key={key} value={{ lang: language, meta, code: node.value }}>
        <FenceCodeBlock code={node.value} streaming={context.streaming} labels={context.labels.code} />
      </FenceSourceContext.Provider>
    )
  }
  return (
    <MarkdownFenceSeat
      key={key}
      lang={lang}
      authoredLang={language}
      meta={meta}
      code={node.value}
      streaming={context.streaming}
      labels={context.labels.code}
    />
  )
}

/**
 * One fence whose language is final: the delegate's renderer when the owner
 * supplies one, otherwise the built-in math and code blocks. Reading the
 * delegate in this Component rather than in the render pass lets cached
 * streaming elements follow a provider change.
 */
function MarkdownFenceSeat({ lang, authoredLang, meta, code, streaming, labels }: {
  readonly lang: string
  readonly authoredLang: string | undefined
  readonly meta: string | undefined
  readonly code: string
  readonly streaming: boolean
  readonly labels: MarkdownCodeLabels
}): ReactNode {
  const { renderCode } = useMarkdownDelegate()
  const sourceMeta = useMemo(
    (): FenceSourceMeta => ({ lang: authoredLang, meta, code }),
    [authoredLang, meta, code],
  )
  const fenceNodeMeta = useMemo(
    (): MarkdownNodeMeta => ({ kind: 'fence', lang: authoredLang, meta, code }),
    [authoredLang, meta, code],
  )
  const fenceRef = useMarkdownNodeRef(fenceNodeMeta)
  if (renderCode !== undefined) {
    // The seat box spaces the fence among its siblings, so the delegate's blocks carry no margins of their own.
    return (
      <FenceSourceContext.Provider value={sourceMeta}>
        <div ref={fenceRef} className={css.fenceSeat}>{renderCode({ lang: lang.toLowerCase(), code, streaming, meta })}</div>
      </FenceSourceContext.Provider>
    )
  }
  // ```math fences render as display TeX once settled; while streaming they stay literal.
  if (!streaming && lang === 'math') return <FenceMathBlock code={code} />
  return (
    <FenceSourceContext.Provider value={sourceMeta}>
      <FenceCodeBlock lang={lang} code={code} streaming={streaming} labels={labels} />
    </FenceSourceContext.Provider>
  )
}

/** A list is loose when it or any of its items is spread; every item then keeps its paragraphs. */
function listLoose(list: Md.List): boolean {
  return (list.spread ?? false) || list.children.some(listItemLoose)
}

function listItemLoose(item: Md.ListItem): boolean {
  return item.spread ?? item.children.length > 1
}

function renderList(node: Md.List, key: Key, context: MarkdownRenderContext): ReactNode {
  const loose = listLoose(node)
  const properties: { start?: number; className?: string; 'data-loose'?: '' } = {}
  if (typeof node.start === 'number' && node.start !== 1) properties.start = node.start
  // Styles key loose-item spacing on this marker; CSS cannot read looseness from the items cheaply.
  if (loose) properties['data-loose'] = ''
  if (node.children.some(item => typeof item.checked === 'boolean')) {
    properties.className = 'contains-task-list'
  }
  return createElement(
    node.ordered === true ? 'ol' : 'ul',
    { key, ...properties },
    ...node.children.map((item, index) => renderListItem(item, loose, index, context)),
  )
}

function renderListItem(
  item: Md.ListItem,
  loose: boolean,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const entries = renderBlockEntries(item.children, context)
  const task = typeof item.checked === 'boolean'
  if (task) {
    const checkbox = <input key="task-checkbox" type="checkbox" checked={item.checked === true} disabled />
    const head = entries[0]
    if (head !== undefined && 'paragraph' in head) {
      head.paragraph = head.paragraph.length > 0 ? [checkbox, ' ', ...head.paragraph] : [checkbox]
    } else {
      entries.unshift({ paragraph: [checkbox] })
    }
  }
  // Newline placement and tight-paragraph unwrapping mirror
  // mdast-util-to-hast's list-item handler: a newline before every child
  // except a tight leading paragraph, and after a trailing non-paragraph
  // (or any trailing child when loose).
  const parts: ReactNode[] = []
  for (const [index, entry] of entries.entries()) {
    const isParagraph = 'paragraph' in entry
    if (loose || index !== 0 || !isParagraph) parts.push('\n')
    if (!isParagraph) parts.push(entry.element)
    else if (loose) parts.push(<p key={`p-${index}`}>{entry.paragraph}</p>)
    else parts.push(<Fragment key={`p-${index}`}>{entry.paragraph}</Fragment>)
  }
  const tail = entries[entries.length - 1]
  if (tail !== undefined && (loose || !('paragraph' in tail))) parts.push('\n')
  return (
    <li key={key} className={task ? 'task-list-item' : undefined}>
      {parts}
    </li>
  )
}

function renderTable(node: Md.Table, key: Key, context: MarkdownRenderContext): ReactNode {
  const align = node.align ?? null
  const [headRow, ...bodyRows] = node.children
  const columns = align === null ? headRow?.children.length ?? 0 : align.length
  // The stable `md-table-wide` hook lets hosts style comparison tables.
  // Narrower tables and tables inside blockquotes use the fill layout.
  const wide = columns >= 4 && context.inBlockquote !== true
  return (
    // On hover-capable inputs, wide tables rest with overflow-x hidden (the
    // hover-revealed bar in MarkdownText.module.css), dropping Chromium's implicit scroller
    // focusability — the explicit tabindex keeps them keyboard-reachable,
    // and :focus-visible restores scrolling.
    <div
      key={key}
      className={clsx(css.tableScroll, wide ? 'md-table-wide' : css.tableFill)}
      tabIndex={wide ? 0 : undefined}
    >
      <table>
        {headRow !== undefined && <thead>{renderTableRow(headRow, 'th', align, 0, context)}</thead>}
        {bodyRows.length > 0 && (
          <tbody>
            {bodyRows.map((row, index) => renderTableRow(row, 'td', align, index + 1, context))}
          </tbody>
        )}
      </table>
    </div>
  )
}

function renderTableRow(
  row: Md.TableRow,
  cellTag: 'th' | 'td',
  align: readonly Md.AlignType[] | null,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  // With column alignment present, every row renders exactly one cell per
  // column, padding or truncating the row (mdast-util-to-hast parity).
  const length = align === null ? row.children.length : align.length
  const cells: ReactNode[] = []
  for (let index = 0; index < length; index++) {
    const cell = row.children[index]
    const alignValue = align?.[index]
    cells.push(createElement(
      cellTag,
      // hast-util-to-jsx-runtime's default tableCellAlignToStyle turned the
      // deprecated align attribute into an inline style; keep that DOM.
      { key: index, style: alignValue == null ? undefined : { textAlign: alignValue } },
      ...(cell === undefined ? [] : renderChildren(cell.children, context)),
    ))
  }
  return <tr key={key}>{cells}</tr>
}

/**
 * True when an anchor's markdown children are all images, so the anchor is a
 * clickable picture (badge, thumbnail): the leading URL glyph would dangle
 * beside the image instead of leading link text, so those anchors skip it.
 */
function anchorWrapsOnlyImages(children: Md.PhrasingContent[]): boolean {
  return children.length > 0 && children.every(child => child.type === 'image' || child.type === 'imageReference')
}

function useSelectionClickGuard(): {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  readonly shouldSuppressClick: (element: HTMLElement, event: ReactMouseEvent<HTMLElement>) => boolean
} {
  const originRef = useRef<{ readonly x: number; readonly y: number } | null>(null)
  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    originRef.current = event.button === 0 ? { x: event.clientX, y: event.clientY } : null
  }, [])
  const shouldSuppressClick = useCallback((element: HTMLElement, event: ReactMouseEvent<HTMLElement>): boolean => {
    const origin = originRef.current
    originRef.current = null
    if (event.detail > 1) return true
    if (event.detail === 0) return false
    if (origin !== null && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 4) return true
    return element.ownerDocument.getSelection()?.isCollapsed === false
  }, [])
  return { onPointerDown, shouldSuppressClick }
}

function InlineCodeFileMention({ value, mention }: {
  readonly value: string
  readonly mention: NonNullable<ReturnType<MarkdownFileMentions['resolve']>>
}): ReactNode {
  const { onPointerDown, shouldSuppressClick } = useSelectionClickGuard()
  return (
    <button
      type="button"
      className={css.fileMention}
      title={mention.title}
      aria-label={mention.label}
      onPointerDown={onPointerDown}
      onClick={(event) => {
        if (shouldSuppressClick(event.currentTarget, event)) return
        mention.open()
      }}
      {...mention.contextMenuProps}
    >
      <LinkIconMedium kind={classifyLinkPath(value)} className={css.linkIcon} />
      {value}
    </button>
  )
}

/** Anchor over a safe absolute href, with optional owner navigation for HTTP(S). */
function renderSafeLink(
  href: string,
  children: ReactNode[],
  key: Key,
  glyph: boolean,
  authoredUrl: string,
  textInteractionSource: boolean,
): ReactNode {
  const safeHref = sanitizeUrl(href)
  if (safeHref === '') return <Fragment key={key}>{children}</Fragment>
  return (
    <MarkdownAnchor key={key} href={safeHref} authoredUrl={authoredUrl} glyph={glyph} textInteractionSource={textInteractionSource}>
      {children}
    </MarkdownAnchor>
  )
}

function MarkdownAnchor({ href, authoredUrl, glyph, textInteractionSource, children }: {
  readonly href: string
  readonly authoredUrl: string
  readonly glyph: boolean
  readonly textInteractionSource: boolean
  readonly children: ReactNode[]
}): ReactNode {
  const { openExternalLink, getTriggerProps } = useMarkdownDelegate()
  const external = ['http:', 'https:'].includes(new URL(href).protocol)
  const open = external ? openExternalLink : undefined
  const linkMeta = useMemo((): MarkdownNodeMeta => ({ kind: 'link', url: authoredUrl }), [authoredUrl])
  const anchorRef = useMarkdownNodeRef(linkMeta)
  const preventLinkDrag = textInteractionSource && glyph
  const { onPointerDown, shouldSuppressClick } = useSelectionClickGuard()
  return (
    <a
      ref={anchorRef}
      href={href}
      draggable={preventLinkDrag ? false : undefined}
      {...external ? getTriggerProps?.({ kind: 'url', url: href }) : {}}
      {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      onPointerDown={onPointerDown}
      onDragStart={(event) => {
        if (event.target instanceof HTMLImageElement) return
        event.preventDefault()
      }}
      onClick={(event) => {
        if (shouldSuppressClick(event.currentTarget, event)) {
          event.preventDefault()
          return
        }
        if (open === undefined || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        open(href)
      }}
    >
      {glyph && <LinkIconMedium kind="url" href={href} className={css.linkIcon} />}
      {children}
    </a>
  )
}

/** Local destinations use the scoped file delegate after settlement. */
function renderAnchor(
  url: string,
  children: ReactNode[],
  key: Key,
  glyph = true,
  streaming = false,
  textInteractionSource = false,
): ReactNode {
  const file = parseFileLink(url)
  if (file !== undefined) {
    if (streaming) return <Fragment key={key}>{children}</Fragment>
    return (
      <MarkdownFileLink key={key} file={file} destination={url} glyph={glyph} textInteractionSource={textInteractionSource}>
        {children}
      </MarkdownFileLink>
    )
  }
  return renderSafeLink(normalizeUri(url), children, key, glyph, url, textInteractionSource)
}

function MarkdownFileLink({ file, destination, glyph, textInteractionSource, children }: {
  readonly file: { path: string; line?: number }
  readonly destination: string
  readonly glyph: boolean
  readonly textInteractionSource: boolean
  readonly children: ReactNode[]
}): ReactNode {
  const { openFile, fileImages, getTriggerProps } = useMarkdownDelegate()
  const [load] = useState(nextImageLoad)
  const linkMeta = useMemo((): MarkdownNodeMeta => ({ kind: 'link', url: destination }), [destination])
  const linkRef = useMarkdownNodeRef(linkMeta)
  const { onPointerDown, shouldSuppressClick } = useSelectionClickGuard()
  if (openFile === undefined) {
    return textInteractionSource ? <span ref={linkRef}>{children}</span> : <>{children}</>
  }
  // Pure-image anchors already contain their preview and keep one navigation target.
  const preview = glyph && classifyLinkPath(file.path) === 'image' ? fileImages : undefined
  const resolved = preview?.resolve(file.path)
  const src = resolved === undefined ? undefined : freshImageUrl(resolved, load)
  const anchor = (
    <button
      ref={linkRef}
      type="button"
      className={clsx(css.fileMention, css.fileLink)}
      title={src === undefined ? file.path : undefined}
      {...getTriggerProps?.({ kind: 'file', ...file })}
      onPointerDown={onPointerDown}
      onClick={(event) => {
        if (shouldSuppressClick(event.currentTarget, event)) return
        openFile(file.path, file.line === undefined ? undefined : { line: file.line })
      }}
    >
      {glyph && <LinkIconMedium kind={classifyLinkPath(file.path)} className={css.linkIcon} />}
      {children}
    </button>
  )
  if (src === undefined || preview === undefined) return anchor
  return <HoverCard inline anchor={anchor}
    content={<>
      <ImagePreview src={src} alt={file.path} loadingLabel={preview.labels.loading} failedLabel={preview.labels.failed} />
      <span className={css.previewName}>{file.path.split(/[\\/]/u).pop()}</span>
    </>} />
}

/**
 * The complete inline-code value when it is exactly an absolute HTTP(S) URL
 * (no surrounding whitespace); anything else stays inert code.
 */
function inlineCodeHttpUrl(value: string): string | undefined {
  if (value.trim() !== value) return undefined
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:' ? value : undefined
  } catch {
    // Not an absolute URL at all — the only way new URL() rejects a string.
    return undefined
  }
}

function renderImage(url: string, alt: string, key: Key, context: MarkdownRenderContext): ReactNode {
  return <MarkdownImage key={`${key}:${url}`} destination={url} alt={alt}
    pathImages={context.pathImages} streaming={context.streaming} inLink={context.inLink === true}
    line={context.imageLine} />
}

function MarkdownImage({ destination, alt, pathImages, streaming, inLink, line }: {
  destination: string
  alt: string
  pathImages: MarkdownPathImages | undefined
  streaming: boolean
  inLink: boolean
  line: ImageLine | undefined
}): ReactNode {
  const { fileImages } = useMarkdownDelegate()
  const [load] = useState(nextImageLoad)
  const imageMeta = useMemo((): MarkdownNodeMeta => ({ kind: 'image', alt, url: destination }), [alt, destination])
  const fallbackRef = useMarkdownNodeRef(imageMeta)
  const query = destination.indexOf('?')
  const filePath = parseFileLink(query < 0 ? destination : destination.slice(0, query))?.path
  const resolved = streaming || filePath === undefined ? undefined : fileImages?.resolve(filePath)
  // `fileImages` knows the execution host; `pathImages` would read the same path on the local host.
  const fallbackPathImages = fileImages === undefined ? pathImages : undefined
  const src = resolved === undefined
    ? imageSource(destination, fallbackPathImages, load)
    : freshImageUrl(resolved, load)
  if (src === undefined) return <span ref={fallbackRef} className={clsx(css.imageAlt, imageLineClass(line))}>{alt}</span>
  return <LoadedMarkdownImage key={src} src={src} alt={alt} destination={destination} filePath={filePath}
    line={line} preview={inLink ? undefined : fileImages} />
}

function LoadedMarkdownImage({ src, alt, destination, filePath, line, preview }: {
  src: string
  alt: string
  destination: string
  filePath: string | undefined
  line: ImageLine | undefined
  preview: ReturnType<typeof useMarkdownDelegate>['fileImages']
}): ReactNode {
  const { getTriggerProps } = useMarkdownDelegate()
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const imageMeta = useMemo((): MarkdownNodeMeta => ({ kind: 'image', alt, url: destination }), [alt, destination])
  const imageRef = useMarkdownNodeRef(imageMeta)
  if (failed) return <span ref={imageRef} className={clsx(css.imageAlt, imageLineClass(line))}>{preview === undefined ? '' : `${preview.labels.failed} · `}{alt || destination}</span>
  const contextMenuProps = getTriggerProps?.({ kind: 'image', url: src, ...(filePath === undefined ? {} : { path: filePath }) })
  const imageProps = { className: css.image, src, alt, onError: () => { setFailed(true) },
    loading: 'lazy' as const, decoding: 'async' as const, referrerPolicy: 'no-referrer' as const }
  if (preview === undefined) {
    return <img ref={imageRef} {...imageProps} className={clsx(css.image, imageLineClass(line))} {...contextMenuProps} />
  }
  const localFileName = filePath?.split(/[\\/]/u).at(-1)
  const urlFileName = destination.split('/').at(-1)?.split(/[?#]/u)[0]
  const exportName = localFileName || urlFileName || 'image'
  const img = <DraggableImage
    fileDrag={preview.fileDrag}
    {...imageProps}
    resourceAddress={filePath === undefined ? undefined : preview.resourceAddress?.(filePath)}
    name={exportName}
  />
  return <>
    <button ref={imageRef} type="button" className={imageLineClass(line) ?? css.imageButton} title={preview.labels.open}
      {...contextMenuProps}
      aria-label={alt ? `${preview.labels.open}: ${alt}` : preview.labels.open}
      onClick={() => { setOpen(true) }}>{img}</button>
    {open && <ImageLightbox src={src} alt={alt} labels={preview.labels} onClose={close} contextMenuProps={contextMenuProps} />}
  </>
}

/** The bracketed source text a reference reverts to when its definition is missing. */
function referenceSuffix(node: Md.LinkReference | Md.ImageReference): string {
  if (node.referenceType === 'collapsed') return '][]'
  if (node.referenceType === 'full') return `][${node.label ?? node.identifier}]`
  return ']'
}

function renderLinkReference(
  node: Md.LinkReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const definition = context.targets.definitions.get(node.identifier.toUpperCase())
  if (definition === undefined) {
    // The grammar only emits references whose definitions exist somewhere in
    // the same parse, but incremental segments and hand-built trees may still
    // present unresolved ones: revert to the bracketed source text — which is
    // not an anchor, so mentions inside it stay live.
    return <Fragment key={key}>{'['}{renderChildren(node.children, context)}{referenceSuffix(node)}</Fragment>
  }
  const rendered = renderChildren(node.children, { ...context, inLink: true })
  return renderAnchor(
    definition.url, rendered, key, !anchorWrapsOnlyImages(node.children),
    context.streaming, context.textInteractionSource === true,
  )
}

function renderImageReference(
  node: Md.ImageReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const definition = context.targets.definitions.get(node.identifier.toUpperCase())
  if (definition === undefined) return `![${node.alt ?? ''}${referenceSuffix(node)}`
  return renderImage(definition.url, node.alt ?? '', key, context)
}

function renderFootnoteReference(
  node: Md.FootnoteReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const id = node.identifier.toUpperCase()
  const seen = context.footnoteCounts.get(id)
  if (seen === undefined) context.footnoteOrder.push(id)
  context.footnoteCounts.set(id, (seen ?? 0) + 1)
  // The in-page anchor is not an absolute URL, so only the numbered
  // superscript renders (matching the replaced pipeline's unwrapped link).
  return <sup key={key}>{String(context.footnoteOrder.indexOf(id) + 1)}</sup>
}

/**
 * Render the trailing footnote section for every footnote referenced during
 * the pass, in first-reference order, with one plain-text back-reference
 * marker per rendered reference.
 * @param context - The pass state after all blocks rendered.
 * @returns The section, or null when no referenced footnote has a definition.
 */
export function renderFootnoteSection(context: MarkdownRenderContext): ReactNode | null {
  const items: ReactNode[] = []
  for (const id of context.footnoteOrder) {
    const definition = context.targets.footnotes.get(id)
    if (definition === undefined) continue
    const count = context.footnoteCounts.get(id) ?? 0
    const backrefs: ReactNode[] = []
    for (let reference = 1; reference <= count; reference++) {
      if (backrefs.length > 0) backrefs.push(' ')
      backrefs.push('↩')
      if (reference > 1) backrefs.push(<sup key={`re-${reference}`}>{String(reference)}</sup>)
    }
    const entries = renderBlockEntries(definition.children, context)
    const tail = entries[entries.length - 1]
    const body: ReactNode[] = entries.map((entry, index) => (
      'paragraph' in entry
        ? (
          <p key={`p-${index}`}>
            {entry.paragraph}
            {entry === tail && <>{' '}{backrefs}</>}
          </p>
        )
        : entry.element
    ))
    // Without a trailing paragraph the back-references join the block list
    // itself (and pick up the wrap newlines), as in the replaced pipeline.
    if (tail === undefined || !('paragraph' in tail)) body.push(...backrefs)
    items.push(
      <li key={id} id={`user-content-fn-${normalizeUri(id.toLowerCase())}`}>
        {wrapBlockChildren(body, true)}
      </li>,
    )
  }
  if (items.length === 0) return null
  return (
    <section key="footnotes" data-footnotes className="footnotes">
      <h2 id="footnote-label" className="sr-only">{context.labels.footnotes}</h2>
      <ol>{items}</ol>
    </section>
  )
}
