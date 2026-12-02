/**
 * `rich` mode: one Telegram rich message — page blocks (paragraphs, headings, lists, tables, quotes, collapsible
 * sections, code, dividers, media) with inline button rows placed where the content puts them.
 *
 * Native: every `text` mode element plus `h1`–`h6`, `ul`/`ol`/`li` (checked and nested items), `table`/`tr`/`th`/`td`
 * (with alignment), `hr`, `small` (a footer), `title` (the envelope: title and subtitle blocks), inline images
 * (moved into their own block) and inline buttons (a button inside a sentence). `button-group` becomes a button row
 * honoring `align`; a loose block-level button is a row of its own.
 *
 * A rich message is a single platform message: nothing is split, and `check` reports a draft over the bounds this
 * mode knows.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/modes/rich
 */

import { type Element, isPhrasingContainer } from '@deepseek-ai/satori-element'
import {
  defineMode, ElementRegistry, type Envelope, type LimitViolation, type Mode, type Prepared, type RenderContext,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Long, type tl } from '@mtcute/core'
import {
  buttonOf, buttonStyle, DELETE_WINDOW_MS, mediaDraft, type RichBlockDraft, type RichBlockPayload, type RichDraft,
  type TgButton, type TgButtonStyle, type TgCallbacks, type TgPayload,
} from './shared.ts'

/** Inline rich text. */
export interface RichInline {
  kind: 'inline'
  rt: tl.TypeRichText
}

/** One page block. */
export interface RichBlock {
  kind: 'block'
  block: RichBlockDraft
}

export type RichNode = RichInline | RichBlock

export interface RichTypes {
  node: RichNode
  draft: RichDraft
  payload: TgPayload
}

/** Callback type of a button before serialization: the button id it stands for rides along and is removed then. */
interface CallbackType extends tl.RawInlineButtonTypeCallback {
  origin?: { id: string; data?: string }
}

const EMPTY: tl.TypeRichText = { _: 'textEmpty' }

/** Plain rich text. */
export const plain = (text: string): tl.TypeRichText => ({ _: 'textPlain', text })

/** Concatenation of rich texts, merging adjacent plain runs. */
export function concat(texts: readonly tl.TypeRichText[]): tl.TypeRichText {
  const out: tl.TypeRichText[] = []
  for (const text of texts) {
    if (text._ === 'textEmpty') continue
    if (text._ === 'textConcat') {
      out.push(...text.texts)
      continue
    }
    const last = out[out.length - 1]
    if (text._ === 'textPlain' && last?._ === 'textPlain') out[out.length - 1] = plain(last.text + text.text)
    else out.push(text)
  }
  if (!out.length) return EMPTY
  return out.length === 1 ? out[0]! : { _: 'textConcat', texts: out }
}

/** Plain text of rich text (blank detection). */
function richText(text: tl.TypeRichText): string {
  switch (text._) {
    case 'textEmpty':
      return ''
    case 'textPlain':
      return text.text
    case 'textConcat':
      return text.texts.map(richText).join('')
    case 'textImage':
      return ''
    case 'textCustomEmoji':
      return text.alt
    case 'textButton':
      return richText(text.text)
    default:
      return 'text' in text && typeof text.text === 'object' ? richText(text.text as tl.TypeRichText) : ''
  }
}

const inline = (rt: tl.TypeRichText): RichInline => ({ kind: 'inline', rt })
const blockNode = (block: RichBlockDraft): RichBlock => ({ kind: 'block', block })

/** Wrap every inline run in `make`; blocks (media moved out of a sentence) pass through. */
function wrapInline(nodes: readonly RichNode[], make: (rt: tl.TypeRichText) => tl.TypeRichText): RichNode[] {
  const out: RichNode[] = []
  let run: tl.TypeRichText[] = []
  const flush = () => {
    if (run.length) out.push(inline(make(concat(run))))
    run = []
  }
  for (const node of nodes) {
    if (node.kind === 'inline') run.push(node.rt)
    else {
      flush()
      out.push(node)
    }
  }
  flush()
  return out
}

/** One inline run of the nodes (blocks dropped); used where the platform takes rich text only (cells, titles). */
function inlineOf(nodes: readonly RichNode[]): tl.TypeRichText {
  return concat(nodes.flatMap(node => node.kind === 'inline' ? [node.rt] : []))
}

/**
 * Group inline runs into blocks made by `make` (a paragraph, a heading); blocks pass through. Blank runs vanish.
 */
function paragraphs(nodes: readonly RichNode[], make: (rt: tl.TypeRichText) => tl.TypePageBlock): RichNode[] {
  const out: RichNode[] = []
  let run: tl.TypeRichText[] = []
  const flush = () => {
    const rt = concat(run)
    run = []
    if (!richText(rt).trim() && !hasButton(rt)) return
    out.push(blockNode(make(trimRich(rt))))
  }
  for (const node of nodes) {
    if (node.kind === 'inline') run.push(node.rt)
    else {
      flush()
      out.push(node)
    }
  }
  flush()
  return out
}

/** Whether rich text holds an inline button (a paragraph made only of a button is not blank). */
function hasButton(text: tl.TypeRichText): boolean {
  if (text._ === 'textButton') return true
  if (text._ === 'textConcat') return text.texts.some(hasButton)
  return false
}

/** Trim leading and trailing whitespace of the outermost plain runs. */
function trimRich(text: tl.TypeRichText): tl.TypeRichText {
  if (text._ === 'textPlain') return plain(text.text.trim())
  if (text._ !== 'textConcat') return text
  const texts = [...text.texts]
  const first = texts[0]
  if (first?._ === 'textPlain') texts[0] = plain(first.text.trimStart())
  const last = texts[texts.length - 1]
  if (last?._ === 'textPlain') texts[texts.length - 1] = plain(last.text.trimEnd())
  return concat(texts)
}

/** Blocks of rendered flow content (inline runs become paragraphs). */
function blocksOf(nodes: readonly RichNode[]): RichBlockDraft[] {
  return paragraphs(nodes, text => ({ _: 'pageBlockParagraph', text })).map(node => (node as RichBlock).block)
}

const HEADINGS = {
  h1: 'pageBlockHeading1',
  h2: 'pageBlockHeading2',
  h3: 'pageBlockHeading3',
  h4: 'pageBlockHeading4',
  h5: 'pageBlockHeading5',
  h6: 'pageBlockHeading6',
} as const

const caption = (text: tl.TypeRichText = EMPTY): tl.RawPageCaption => ({ _: 'pageCaption', text, credit: EMPTY })

/** The page block of one media element, standing in flow position (moved out of a sentence when inside one). */
function media(el: Element<'img' | 'audio' | 'video' | 'file'>, ctx: RenderContext<RichTypes>): RichNode[] {
  const item = mediaDraft(el, ctx)
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent && isPhrasingContainer(parent.type)) ctx.report.moved.push({ tag: el.type, reason: 'telegram-media-block', path: item.path })
  const attrs = el.attrs as { alt?: string; name?: string }
  const label = attrs.alt ?? (el.type === 'img' ? undefined : attrs.name)
  const cap = caption(label ? plain(label) : EMPTY)
  let block: tl.TypePageBlock
  switch (el.type) {
    case 'img':
      block = { _: 'pageBlockPhoto', photoId: Long.ZERO, caption: cap }
      break
    case 'video':
      block = { _: 'pageBlockVideo', videoId: Long.ZERO, caption: cap }
      break
    case 'audio':
      block = { _: 'pageBlockAudio', audioId: Long.ZERO, caption: cap }
      break
    case 'file':
      block = { _: 'pageBlockDocument', documentId: Long.ZERO, caption: cap }
      break
  }
  return [blockNode({ block, file: item.ref })]
}

/** Rich button style of a Telegram button style. */
function richStyle(style: TgButtonStyle | undefined): tl.RawRichButtonStyle | undefined {
  switch (style) {
    case 'primary':
      return { _: 'richButtonStyle', bgPrimary: true }
    case 'danger':
      return { _: 'richButtonStyle', bgDanger: true }
    case 'success':
      return { _: 'richButtonStyle', bgSuccess: true }
    case 'link':
      return { _: 'richButtonStyle', link: true }
    default:
      return undefined
  }
}

/** The inline button type of a Telegram button; a callback keeps the id it encodes until serialization. */
function buttonType(button: TgButton, callbacks: TgCallbacks): tl.TypeInlineButtonType {
  switch (button.type) {
    case 'callback': {
      const type: CallbackType = { _: 'inlineButtonTypeCallback', data: new TextEncoder().encode(button.data) }
      const hashed = callbacks[button.data]
      if (hashed) type.origin = hashed
      return type
    }
    case 'url':
      return { _: 'inlineButtonTypeUrl', url: button.url }
    case 'disabled':
      return { _: 'inlineButtonTypeDisabled' }
  }
}

/** One page button of a `<button>`. */
function pageButton(el: Element<'button'>, ctx: RenderContext<RichTypes>): tl.RawPageButton {
  const callbacks: TgCallbacks = {}
  const button = buttonOf(el, ctx, callbacks)
  const style = richStyle(button.style ?? buttonStyle(el.attrs))
  return { _: 'pageButton', text: plain(button.text), type: buttonType(button, callbacks), ...style ? { style } : {} }
}

/** A button row block of page buttons. */
function buttonRow(buttons: tl.RawPageButton[], align?: 'left' | 'center' | 'right'): tl.RawPageBlockButtonRow {
  return {
    _: 'pageBlockButtonRow',
    buttons,
    ...align === 'center' ? { alignCenter: true } : align === 'right' ? { alignRight: true } : align === 'left' ? { alignLeft: true } : {},
  }
}

/** A list item: one text item when the item is a single paragraph, else an item of blocks. */
function listItem(el: Element<'li'>, ctx: RenderContext<RichTypes>, ordered: boolean): tl.TypePageListItem | tl.TypePageListOrderedItem {
  const blocks = blocksOf(ctx.render(el.children))
  const check = typeof el.attrs.checked === 'boolean' ? { checkbox: true, checked: el.attrs.checked } : {}
  const only = blocks.length === 1 ? blocks[0] : undefined
  const text = only && '_' in only && only._ === 'pageBlockParagraph' ? only.text : undefined
  if (ordered) {
    return text !== undefined
      ? { _: 'pageListOrderedItemText', ...check, text }
      : { _: 'pageListOrderedItemBlocks', ...check, blocks: blocks as tl.TypePageBlock[] }
  }
  return text !== undefined
    ? { _: 'pageListItemText', ...check, text }
    : { _: 'pageListItemBlocks', ...check, blocks: blocks as tl.TypePageBlock[] }
}

/**
 * One table cell. The cell goes through the engine (`ctx.render([cell])`), so a cell holding more than one block is
 * lowered to one paragraph first (`td[block]` is not native: a rich table cell takes inline text only); the cell's
 * paragraphs become its lines.
 */
function cell(el: Element<'th' | 'td'>, ctx: RenderContext<RichTypes>): tl.RawPageTableCell {
  const lines: tl.TypeRichText[] = []
  let run: tl.TypeRichText[] = []
  const push = (text: tl.TypeRichText) => {
    if (lines.length) lines.push(plain('\n'))
    lines.push(text)
  }
  for (const node of ctx.render([el])) {
    if (node.kind === 'inline') {
      run.push(node.rt)
      continue
    }
    if (run.length) push(concat(run))
    run = []
    const block = node.block
    if ('_' in block && block._ === 'pageBlockParagraph') push(block.text)
  }
  if (run.length) push(concat(run))
  const text = trimRich(concat(lines))
  const align = el.attrs.align
  return {
    _: 'pageTableCell',
    ...el.type === 'th' ? { header: true } : {},
    ...align === 'center' ? { alignCenter: true } : align === 'right' ? { alignRight: true } : {},
    ...text._ === 'textEmpty' ? {} : { text },
  }
}

/**
 * Build the `rich` mode.
 *
 * @param options - whether this account may send interactive buttons (`true` for bots, `false` for user accounts).
 * @returns the `rich` mode.
 */
export function createRichMode(options: { buttons: boolean } = { buttons: true }): Mode<RichTypes> {
  const wrap = (type: 'textBold' | 'textItalic' | 'textUnderline' | 'textStrike' | 'textSpoiler') =>
    (el: Element, ctx: RenderContext<RichTypes>) => wrapInline(ctx.render(el.children), text => ({ _: type, text }) as tl.TypeRichText)
  const heading = (tag: keyof typeof HEADINGS) =>
    (el: Element, ctx: RenderContext<RichTypes>) => paragraphs(ctx.render(el.children), text => ({ _: HEADINGS[tag], text }) as tl.TypePageBlock)

  const elements = new ElementRegistry<RichTypes>()
    .register('text', el => inline(plain(el.attrs.content)))
    .register('p', (el, ctx) => paragraphs(ctx.render(el.children), text => ({ _: 'pageBlockParagraph', text })))
    .register('br', () => inline(plain('\n')))
    .register('b', wrap('textBold'))
    .register('i', wrap('textItalic'))
    .register('u', wrap('textUnderline'))
    .register('s', wrap('textStrike'))
    .register('spoiler', wrap('textSpoiler'))
    .register('code', (el, ctx) => {
      const text = ctx.text(el.children).replace(/\s*\n\s*/g, ' ')
      return text ? inline({ _: 'textFixed', text: plain(text) }) : []
    })
    .register('a', (el, ctx) => {
      const url = el.attrs.href
      const nodes = ctx.text(el.children).trim() ? ctx.render(el.children) : [inline(plain(url))]
      return wrapInline(nodes, text => ({ _: 'textUrl', text, url, webpageId: Long.ZERO }))
    })
    .register('at', (el) => {
      const { id, name } = el.attrs
      const label = plain(name ? `@${name}` : id?.startsWith('@') ? id : `@${id ?? ''}`)
      if (id === undefined || !/^\d+$/.test(id)) return inline(label)
      return inline({ _: 'textMentionName', text: label, userId: Number(id) })
    }, { variants: ['user'] })
    .register('emoji', (el) => {
      if (!/^\d+$/.test(el.attrs.id)) return inline(plain(el.attrs.name ?? el.attrs.id))
      const alt = el.attrs.name && [...el.attrs.name].length <= 2 ? el.attrs.name : '⭐'
      return inline({ _: 'textCustomEmoji', documentId: Long.fromString(el.attrs.id), alt })
    })
    .register('h1', heading('h1'))
    .register('h2', heading('h2'))
    .register('h3', heading('h3'))
    .register('h4', heading('h4'))
    .register('h5', heading('h5'))
    .register('h6', heading('h6'))
    .register('ul', (el, ctx) => [blockNode({
      _: 'pageBlockList',
      items: el.children.filter(child => child.type === 'li').map(child => listItem(child as Element<'li'>, ctx, false) as tl.TypePageListItem),
    })])
    .register('ol', (el, ctx) => {
      const start = (el.attrs as { start?: number }).start
      return [blockNode({
        _: 'pageBlockOrderedList',
        ...start !== undefined && start !== 1 ? { start } : {},
        items: el.children.filter(child => child.type === 'li').map(child => listItem(child as Element<'li'>, ctx, true) as tl.TypePageListOrderedItem),
      })]
    })
    .register('li', (el, ctx) => ctx.render(el.children), { variants: ['checked', 'nested'] })
    .register('blockquote', (el, ctx) => [blockNode({
      _: 'pageBlockBlockquoteBlocks',
      blocks: blocksOf(ctx.render(el.children)) as tl.TypePageBlock[],
      caption: EMPTY,
    })])
    .register('pre', (el, ctx) => {
      const body = ctx.text(el.children).replace(/\n+$/, '')
      if (!body.trim()) return []
      return [blockNode({ _: 'pageBlockPreformatted', text: plain(body), language: el.attrs.lang ?? '' })]
    }, { variants: ['lang'] })
    .register('hr', () => [blockNode({ _: 'pageBlockDivider' })])
    .register('small', (el, ctx) => paragraphs(ctx.render(el.children), text => ({ _: 'pageBlockFooter', text })))
    .register('table', (el, ctx) => [blockNode({
      _: 'pageBlockTable',
      bordered: true,
      title: EMPTY,
      rows: el.children.filter(row => row.type === 'tr').map(row => ({
        _: 'pageTableRow',
        cells: row.children.filter(child => child.type === 'th' || child.type === 'td').map(child => cell(child as Element<'th' | 'td'>, ctx)),
      })),
    })], { variants: ['align'] })
    .register('tr', (el, ctx) => ctx.render(el.children))
    .register('th', (el, ctx) => ctx.render(el.children))
    .register('td', (el, ctx) => ctx.render(el.children))
    .register('details', (el, ctx) => {
      const summary = el.children.find(child => child.type === 'summary')
      const rest = el.children.filter(child => child !== summary)
      return [blockNode({
        _: 'pageBlockDetails',
        ...el.attrs.open ? { open: true } : {},
        title: summary ? trimRich(inlineOf(ctx.render(summary.children))) : EMPTY,
        blocks: blocksOf(ctx.render(rest)) as tl.TypePageBlock[],
      })]
    })
    .register('summary', (el, ctx) => paragraphs(ctx.render(el.children), text => ({ _: 'pageBlockParagraph', text: { _: 'textBold', text } })))
    .register('img', media, { variants: ['inline'] })
    .register('audio', media)
    .register('video', media)
    .register('file', media)
    .envelope('title')
  if (options.buttons) {
    elements
      .register('button', (el, ctx) => {
        const button = pageButton(el, ctx)
        const parent = ctx.ancestors[ctx.ancestors.length - 1]
        if (parent && isPhrasingContainer(parent.type)) {
          return inline({ _: 'textButton', text: button.text, type: button.type, ...button.style ? { style: button.style } : {} })
        }
        return [blockNode(buttonRow([button]))]
      }, { variants: ['action', 'link', 'theme', 'inline'] })
      .register('button-group', (el, ctx) => {
        const buttons = el.children.filter(child => child.type === 'button').map(child => pageButton(child as Element<'button'>, ctx))
        return buttons.length ? [blockNode(buttonRow(buttons, el.attrs.align))] : []
      })
  }

  return defineMode<RichTypes>()({
    id: 'rich',
    elements,
    limits: {
      'limit.delete.window': DELETE_WINDOW_MS,
    },
    assemble: (nodes, envelope) => [assembleRich(nodes, envelope)],
    serialize: msg => serializeRich(msg),
    check: checkRich,
  })
}

/**
 * `assemble` of the `rich` mode: the envelope title first, then every block in order (inline runs at the top level
 * become paragraphs).
 *
 * @param nodes - rendered nodes.
 * @param envelope - the root `<title>`, when there is one.
 * @returns the one draft.
 */
export function assembleRich(nodes: readonly RichNode[], envelope: Envelope): RichDraft {
  const blocks: RichBlockDraft[] = []
  const title = envelope.title
  if (title) {
    const text = plainTitle(title)
    if (text) blocks.push({ _: 'pageBlockTitle', text: plain(text) })
    if (title.attrs.subtitle) blocks.push({ _: 'pageBlockSubtitle', text: plain(title.attrs.subtitle) })
  }
  blocks.push(...blocksOf(nodes))
  return { kind: 'rich', blocks, callbacks: {} }
}

/** Text of a `<title>` element. */
function plainTitle(title: Element<'title'>): string {
  const walk = (nodes: readonly Element[]): string => nodes.map(node => node.type === 'text' ? node.attrs.content : walk(node.children)).join('')
  return walk(title.children).replace(/\s+/g, ' ').trim()
}

/**
 * Copy a block tree for the request: media wrappers take the uploaded `file_id`, callback types lose the id they
 * carried (which goes to `callbacks`). Long values and byte arrays are kept by reference.
 */
function materialize(value: unknown, msg: Prepared<RichDraft>, callbacks: TgCallbacks): unknown {
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Uint8Array || Long.isLong(value)) return value
  if (Array.isArray(value)) return value.map(item => materialize(item, msg, callbacks))
  if (value instanceof ResourceRef) {
    const resolved = msg.resolved.get(value)
    if (!resolved) throw new Error(`telegram: ${value.kind} ${value.src} was not uploaded`)
    return resolved.key
  }
  const record = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    if (key === 'origin' && record._ === 'inlineButtonTypeCallback') continue
    out[key] = materialize(item, msg, callbacks)
  }
  if (record._ === 'inlineButtonTypeCallback' && record.origin) {
    callbacks[new TextDecoder().decode(record.data as Uint8Array)] = record.origin as { id: string; data?: string }
  }
  return out
}

/** `serialize` of the `rich` mode. */
export function serializeRich(msg: Prepared<RichDraft>): TgPayload {
  const callbacks: TgCallbacks = { ...msg.draft.callbacks }
  const blocks = msg.draft.blocks.map(block => materialize(block, msg, callbacks)) as RichBlockPayload[]
  return { kind: 'rich', blocks, callbacks }
}

/** Blocks one rich message carries at most (a bound this mode enforces before the platform does). */
export const RICH_BLOCK_LIMIT = 500
/** Characters of text one rich message carries at most. */
export const RICH_TEXT_LIMIT = 32_768

/** `check` of the `rich` mode: an empty message, and the block and text bounds. */
export function checkRich(draft: RichDraft): LimitViolation[] {
  const out: LimitViolation[] = []
  if (!draft.blocks.length) out.push({ kind: 'shape', message: 'telegram: empty rich message' })
  let blocks = 0
  let chars = 0
  const walk = (value: unknown) => {
    if (value === null || typeof value !== 'object' || value instanceof Uint8Array || Long.isLong(value) || value instanceof ResourceRef) return
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    const record = value as Record<string, unknown>
    if (typeof record._ === 'string' && record._.startsWith('pageBlock')) blocks++
    if (record._ === 'textPlain' && typeof record.text === 'string') chars += record.text.length
    Object.values(record).forEach(walk)
  }
  walk(draft.blocks)
  if (blocks > RICH_BLOCK_LIMIT) out.push({ kind: 'size', key: 'limit.elements', limit: RICH_BLOCK_LIMIT, actual: blocks, message: `telegram: ${blocks} blocks exceed ${RICH_BLOCK_LIMIT}` })
  if (chars > RICH_TEXT_LIMIT) out.push({ kind: 'size', key: 'limit.text.chars', limit: RICH_TEXT_LIMIT, actual: chars, message: `telegram: ${chars} characters exceed ${RICH_TEXT_LIMIT}` })
  return out
}
