/**
 * `text` mode: an ordinary Telegram message — text with entities, a photo/video/audio/document with a caption, or an
 * album — plus an inline keyboard.
 *
 * Native: `b i u s spoiler code a pre[lang] blockquote details summary br p`, `at[user]` (a mention by user id, a
 * `text_mention`), `emoji` (a custom emoji by document id), the four media elements, `button[action|link|theme|inline]`
 * and `button-group`. Headings, lists, tables, `hr`, `small` and colors take the core fallback; lists are kept as one
 * paragraph with a line per item instead of a paragraph per item.
 *
 * `assemble` turns the node stream into messages:
 * - paragraphs are separated by a blank line, entity offsets count UTF-16 code units;
 * - text longer than 4096 units is split at a paragraph, line or word boundary, entities clipped to each part;
 * - consecutive media of one album class (photo+video, audio, document) form albums of at most 10 items, a single
 *   media item is one media message;
 * - the text right before a media message or album becomes its caption shown above the media when it fits in 1024
 *   units; the text right after it becomes its caption when nothing precedes it and it is the end of the message;
 * - the keyboard goes onto the last part that can carry one (an album cannot), else onto an extra text message.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/modes/text
 */

import { type Element, h, isPhrasingContainer } from '@deepseek-ai/satori-element'
import {
  coreFallbacks, defineMode, ElementRegistry, type LimitViolation, type Mode, type Prepared, type RenderContext,
} from '@deepseek-ai/cordis-plugin-im-core'
import { Long, type tl } from '@mtcute/core'
import {
  ALBUM_LIMIT, buttonOf, CAPTION_LIMIT, DELETE_WINDOW_MS, ENTITY_LIMIT, type FormattedText, KEYBOARD_ROW, KEYBOARD_ROWS,
  mediaDraft, TEXT_LIMIT, type TextDraft, type TgButton, type TgCallbacks, type TgKeyboard, type TgMedia,
  type TgMediaDraft, type TgPayload,
} from './shared.ts'

/** A run of text with entities whose offsets are relative to `text`. */
export interface Seg {
  kind: 'seg'
  text: string
  entities: tl.TypeMessageEntity[]
}

/** A paragraph boundary. */
export interface BlockMark {
  kind: 'block'
}

/** One media element. */
export interface MediaNode {
  kind: 'media'
  media: TgMediaDraft
}

/** One button, hoisted into the keyboard. */
export interface ButtonNode {
  kind: 'button'
  button: TgButton
  /** Row key: the enclosing `button-group`'s stable id, or the button's own for a loose button. */
  row: string
  callbacks: TgCallbacks
}

export type TextNode = Seg | BlockMark | MediaNode | ButtonNode

export interface TextTypes {
  node: TextNode
  draft: TextDraft
  payload: TgPayload
}

const BLOCK: BlockMark = Object.freeze({ kind: 'block' }) as BlockMark

/** A text node with optional entities. */
export function seg(text: string, entities: tl.TypeMessageEntity[] = []): Seg {
  return { kind: 'seg', text, entities }
}

const shift = (entity: tl.TypeMessageEntity, by: number): tl.TypeMessageEntity => ({ ...entity, offset: entity.offset + by })

/** Concatenate text runs, shifting the entities of each run by the text before it. */
export function joinSegs(segs: readonly Seg[]): Seg {
  if (segs.length === 1) return segs[0]!
  let text = ''
  const entities: tl.TypeMessageEntity[] = []
  for (const part of segs) {
    for (const entity of part.entities) entities.push(shift(entity, text.length))
    text += part.text
  }
  return seg(text, entities)
}

/** Apply `fn` to every maximal run of text nodes; other nodes pass through and end the run. */
function mapRuns(nodes: readonly TextNode[], fn: (run: Seg) => TextNode[]): TextNode[] {
  const out: TextNode[] = []
  let run: Seg[] = []
  const flush = () => {
    if (run.length) out.push(...fn(joinSegs(run)))
    run = []
  }
  for (const node of nodes) {
    if (node.kind === 'seg') run.push(node)
    else {
      flush()
      out.push(node)
    }
  }
  flush()
  return out
}

/** Wrap every text run in one entity covering its non-blank span. */
function wrap(nodes: readonly TextNode[], make: (offset: number, length: number) => tl.TypeMessageEntity): TextNode[] {
  return mapRuns(nodes, (run) => {
    const start = run.text.length - run.text.trimStart().length
    const end = run.text.trimEnd().length
    if (end <= start) return [run]
    return [seg(run.text, [make(start, end - start), ...run.entities])]
  })
}

/**
 * Join paragraphs into one text run: block marks become a blank line between content, leading and trailing marks
 * vanish. Media and buttons pass through.
 */
function flatten(nodes: readonly TextNode[], separator = '\n\n'): TextNode[] {
  const out: TextNode[] = []
  let pending = false
  let run: Seg[] = []
  const flush = () => {
    if (run.length) out.push(joinSegs(run))
    run = []
    pending = false
  }
  for (const node of nodes) {
    if (node.kind === 'block') {
      if (run.length) pending = true
    } else if (node.kind === 'seg') {
      if (!node.text) continue
      if (pending) {
        run.push(seg(separator))
        pending = false
      }
      run.push(node)
    } else {
      flush()
      out.push(node)
    }
  }
  flush()
  return out
}

/** A block: paragraph marks around the children. */
function block(nodes: readonly TextNode[]): TextNode[] {
  return [BLOCK, ...nodes, BLOCK]
}

/** `[mark, content…, mark]` around `children` flattened and wrapped in one entity (quotes, code blocks). */
function blockEntity(nodes: readonly TextNode[], make: (offset: number, length: number) => tl.TypeMessageEntity): TextNode[] {
  return block(wrap(flatten(nodes), make))
}

/**
 * One list lowered by the core fallback, with its item paragraphs merged into one paragraph joined by line breaks:
 * a chat reads a list as consecutive lines, not as paragraphs separated by blank lines.
 */
function tightList(el: Element<'ul' | 'ol'>, ctx: Parameters<NonNullable<typeof coreFallbacks.ul>>[1]) {
  const lowered = coreFallbacks[el.type]!(el as never, ctx)
  const blocks = (Array.isArray(lowered) ? lowered : [lowered]) as (string | Element)[]
  const out: (string | Element)[] = []
  let lines: (string | Element)[] = []
  const flush = () => {
    if (lines.length) out.push(h('p', ...lines))
    lines = []
  }
  for (const item of blocks) {
    if (typeof item !== 'string' && item.type === 'p') {
      if (lines.length) lines.push(h('br'))
      lines.push(...item.children)
    } else {
      flush()
      out.push(item)
    }
  }
  flush()
  return out
}

const entity = <T extends tl.TypeMessageEntity['_']>(type: T) =>
  (offset: number, length: number) => ({ _: type, offset, length }) as Extract<tl.TypeMessageEntity, { _: T }>

/** The media node of a media element; one that stood inside a sentence is reported as moved out of it. */
function media(el: Element<'img' | 'audio' | 'video' | 'file'>, ctx: RenderContext<TextTypes>): TextNode[] {
  const node: MediaNode = { kind: 'media', media: mediaDraft(el, ctx) }
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (parent && isPhrasingContainer(parent.type)) ctx.report.moved.push({ tag: el.type, reason: 'telegram-media-split', path: node.media.path })
  return [node]
}

/** A button: hoisted into the keyboard. */
function button(el: Element<'button'>, ctx: RenderContext<TextTypes>, row?: string): ButtonNode {
  const callbacks: TgCallbacks = {}
  const path = ctx.stableId(el)
  const parent = ctx.ancestors[ctx.ancestors.length - 1]
  if (row === undefined && parent && isPhrasingContainer(parent.type)) {
    ctx.report.moved.push({ tag: 'button', reason: 'telegram-keyboard', path })
  }
  return { kind: 'button', button: buttonOf(el, ctx, callbacks), row: row ?? path, callbacks }
}

/** Build the `text` mode. */
export function createTextMode(options: { buttons: boolean }): Mode<TextTypes> {
  const elements = new ElementRegistry<TextTypes>()
    .register('text', el => seg(el.attrs.content))
    .register('p', (el, ctx) => block(ctx.render(el.children)))
    .register('br', () => seg('\n'))
    .register('b', (el, ctx) => wrap(ctx.render(el.children), entity('messageEntityBold')))
    .register('i', (el, ctx) => wrap(ctx.render(el.children), entity('messageEntityItalic')))
    .register('u', (el, ctx) => wrap(ctx.render(el.children), entity('messageEntityUnderline')))
    .register('s', (el, ctx) => wrap(ctx.render(el.children), entity('messageEntityStrike')))
    .register('spoiler', (el, ctx) => wrap(ctx.render(el.children), entity('messageEntitySpoiler')))
    .register('code', (el, ctx) => {
      const text = ctx.text(el.children).replace(/\s*\n\s*/g, ' ')
      return text ? seg(text, [{ _: 'messageEntityCode', offset: 0, length: text.length }]) : []
    })
    .register('a', (el, ctx) => {
      const url = el.attrs.href
      const nodes = ctx.text(el.children).trim() ? ctx.render(el.children) : [seg(url)]
      return wrap(nodes, (offset, length) => ({ _: 'messageEntityTextUrl', offset, length, url }))
    })
    .register('at', (el) => {
      const { id, name } = el.attrs
      const label = name ? `@${name}` : id?.startsWith('@') ? id : `@${id ?? ''}`
      const userId = id !== undefined && /^\d+$/.test(id) ? Number(id) : undefined
      if (userId === undefined) return seg(label)
      return seg(label, [{ _: 'messageEntityMentionName', offset: 0, length: label.length, userId }])
    }, { variants: ['user'] })
    .register('emoji', (el) => {
      const alt = el.attrs.name && [...el.attrs.name].length <= 2 ? el.attrs.name : '⭐'
      if (!/^\d+$/.test(el.attrs.id)) return seg(el.attrs.name ?? el.attrs.id)
      return seg(alt, [{ _: 'messageEntityCustomEmoji', offset: 0, length: alt.length, documentId: Long.fromString(el.attrs.id) }])
    })
    .register('pre', (el, ctx) => {
      const body = ctx.text(el.children).replace(/\n+$/, '')
      if (!body.trim()) return []
      return block([seg(body, [{ _: 'messageEntityPre', offset: 0, length: body.length, language: el.attrs.lang ?? '' }])])
    }, { variants: ['lang'] })
    .register('blockquote', (el, ctx) => blockEntity(ctx.render(el.children), entity('messageEntityBlockquote')))
    .register('details', (el, ctx) => {
      const summary = el.children.find(child => child.type === 'summary')
      const rest = el.children.filter(child => child !== summary)
      const head = summary ? wrap(ctx.render(summary.children), entity('messageEntityBold')) : []
      const body = flatten([...head, BLOCK, ...ctx.render(rest)])
      return block(wrap(body, (offset, length) => ({ _: 'messageEntityBlockquote', offset, length, collapsed: !el.attrs.open })))
    })
    .register('summary', (el, ctx) => block(wrap(ctx.render(el.children), entity('messageEntityBold'))))
    .register('img', media, { variants: ['inline'] })
    .register('audio', media)
    .register('video', media)
    .register('file', media)
    .fallback('ul', tightList)
    .fallback('ol', tightList)
  if (options.buttons) {
    elements
      .register('button', (el, ctx) => button(el, ctx), { variants: ['action', 'link', 'theme', 'inline'] })
      .register('button-group', (el, ctx) => {
        const row = ctx.stableId(el)
        return el.children.filter(child => child.type === 'button').map(child => button(child as Element<'button'>, ctx, row))
      })
  }

  return defineMode<TextTypes>()({
    id: 'text',
    elements,
    limits: {
      'limit.text.chars': TEXT_LIMIT,
      'limit.buttons.row': KEYBOARD_ROW,
      'limit.buttons.rows': KEYBOARD_ROWS,
      'limit.delete.window': DELETE_WINDOW_MS,
    },
    assemble: (nodes, _envelope, ctx) => assembleText(nodes, ctx),
    serialize: msg => serializeText(msg),
    check: checkText,
  })
}

// ---------------------------------------------------------------------------------------------------------------
// assemble

type Item = { kind: 'text'; text: FormattedText } | { kind: 'media'; media: TgMediaDraft }

/** Paragraphs of one text run, joined into message text; `undefined` when nothing visible is left. */
export function finishText(nodes: readonly (Seg | BlockMark)[]): FormattedText | undefined {
  const flat = flatten(nodes).filter((node): node is Seg => node.kind === 'seg')
  if (!flat.length) return undefined
  const joined = joinSegs(flat)
  return trimFormatted(joined.text, joined.entities)
}

/** Trim surrounding whitespace and drop entities left empty, keeping every offset in step. */
function trimFormatted(text: string, entities: readonly tl.TypeMessageEntity[]): FormattedText | undefined {
  const start = text.length - text.trimStart().length
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return { text: trimmed, entities: clip(entities, start, start + trimmed.length) }
}

/** Entities clipped to `[from, to)` of the text and re-based onto `from`. */
function clip(entities: readonly tl.TypeMessageEntity[], from: number, to: number): tl.TypeMessageEntity[] {
  const out: tl.TypeMessageEntity[] = []
  for (const item of entities) {
    const start = Math.max(item.offset, from)
    const end = Math.min(item.offset + item.length, to)
    if (end <= start) continue
    out.push({ ...item, offset: start - from, length: end - start })
  }
  return out
}

/** Whether `index` falls between the two halves of a surrogate pair. */
const insidePair = (text: string, index: number) => {
  const code = text.charCodeAt(index - 1)
  return code >= 0xD800 && code <= 0xDBFF
}

/**
 * Split formatted text into parts of at most `limit` UTF-16 units, at the last paragraph break, line break or space
 * that fits, else at `limit` (never inside a surrogate pair).
 *
 * @param input - the text.
 * @param limit - the most units of one part.
 * @returns the parts, each trimmed.
 */
export function splitFormatted(input: FormattedText, limit: number): FormattedText[] {
  const out: FormattedText[] = []
  let rest = input
  while (rest.text.length > limit) {
    const window = rest.text.slice(0, limit + 1)
    let cut = -1
    for (const separator of ['\n\n', '\n', ' ']) {
      const at = window.lastIndexOf(separator)
      if (at > limit / 4) {
        cut = at
        break
      }
    }
    if (cut < 0) cut = insidePair(rest.text, limit) ? limit - 1 : limit
    const head = trimFormatted(rest.text.slice(0, cut), clip(rest.entities, 0, cut))
    if (head) out.push(head)
    const tail = trimFormatted(rest.text.slice(cut), clip(rest.entities, cut, rest.text.length))
    if (!tail) return out
    rest = tail
  }
  out.push(rest)
  return out
}

/** Album class of a media type: photos and videos mix, audio and documents each group with their own kind. */
const albumClass = (type: TgMediaDraft['type']) => type === 'photo' || type === 'video' ? 'visual' : type

/**
 * `assemble` of the `text` mode (see the module documentation for the rules).
 *
 * @param nodes - rendered nodes.
 * @param ctx - render context (report).
 * @returns the drafts, in send order.
 */
export function assembleText(nodes: readonly TextNode[], ctx: RenderContext<TextTypes>): TextDraft[] {
  const items: Item[] = []
  const buttons: ButtonNode[] = []
  let run: (Seg | BlockMark)[] = []
  const flush = () => {
    const text = finishText(run)
    if (text) items.push({ kind: 'text', text })
    run = []
  }
  for (const node of nodes) {
    if (node.kind === 'seg' || node.kind === 'block') run.push(node)
    else if (node.kind === 'media') {
      flush()
      items.push({ kind: 'media', media: node.media })
    } else buttons.push(node)
  }
  flush()

  const drafts: TextDraft[] = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!
    if (item.kind === 'text') {
      const next = items[index + 1]
      // Text right before media becomes its caption (shown above it) when it fits.
      if (next?.kind === 'media' && item.text.text.length <= CAPTION_LIMIT) continue
      for (const part of splitFormatted(item.text, TEXT_LIMIT)) drafts.push({ kind: 'text', ...part, callbacks: {} })
      continue
    }
    // A group of consecutive media of one album class.
    const group: TgMediaDraft[] = [item.media]
    while (items[index + 1]?.kind === 'media' && albumClass((items[index + 1] as { media: TgMediaDraft }).media.type) === albumClass(item.media.type)) {
      group.push((items[++index] as { media: TgMediaDraft }).media)
    }
    const before = items[index - group.length]
    let caption: FormattedText | undefined
    let invert = false
    if (before?.kind === 'text' && before.text.text.length <= CAPTION_LIMIT) {
      caption = before.text
      invert = true
    } else {
      const after = items[index + 1]
      if (after?.kind === 'text' && index + 2 === items.length && after.text.text.length <= CAPTION_LIMIT) {
        caption = after.text
        index++
      }
    }
    const text = caption?.text ?? ''
    const entities = caption?.entities ?? []
    for (let start = 0; start < group.length; start += ALBUM_LIMIT) {
      const chunk = group.slice(start, start + ALBUM_LIMIT)
      // The caption goes with the first chunk; later chunks of a long group carry none.
      const first = start === 0
      const chunkText = first ? text : ''
      const chunkEntities = first ? entities : []
      if (chunk.length === 1) drafts.push({ kind: 'media', media: chunk[0]!, text: chunkText, entities: chunkEntities, invert: first && invert, callbacks: {} })
      else drafts.push({ kind: 'album', items: chunk, text: chunkText, entities: chunkEntities, invert: first && invert })
    }
  }

  if (buttons.length) attachKeyboard(drafts, buttons, ctx)
  if (drafts.length > 1) ctx.report.split += drafts.length - 1
  return drafts
}

/** Invisible text of a message that exists only to carry a keyboard. */
export const KEYBOARD_CARRIER = '\u2063'

/** Lay the buttons out (one row per group, at most {@link KEYBOARD_ROW} per row) and put them on a part. */
function attachKeyboard(drafts: TextDraft[], buttons: readonly ButtonNode[], ctx: RenderContext<TextTypes>) {
  const rows: TgButton[][] = []
  const callbacks: TgCallbacks = {}
  let key: string | undefined
  for (const node of buttons) {
    Object.assign(callbacks, node.callbacks)
    const last = rows[rows.length - 1]
    if (last && key === node.row && last.length < KEYBOARD_ROW) last.push(node.button)
    else rows.push([node.button])
    key = node.row
  }
  if (rows.length > KEYBOARD_ROWS) {
    ctx.report.dropped.push({ what: `${rows.length - KEYBOARD_ROWS} keyboard rows`, reason: 'telegram-keyboard-rows' })
    rows.length = KEYBOARD_ROWS
  }
  const keyboard: TgKeyboard = { rows }
  for (let index = drafts.length - 1; index >= 0; index--) {
    const draft = drafts[index]!
    if (draft.kind === 'album') continue
    draft.keyboard = keyboard
    Object.assign(draft.callbacks, callbacks)
    return
  }
  drafts.push({ kind: 'text', text: KEYBOARD_CARRIER, entities: [], keyboard, callbacks })
}

// ---------------------------------------------------------------------------------------------------------------
// serialize / check

/** The uploaded `file_id` of a media item. */
function uploaded(msg: Prepared<TextDraft>, media: TgMediaDraft): TgMedia {
  const resolved = msg.resolved.get(media.ref)
  if (!resolved) throw new Error(`telegram: ${media.ref.kind} ${media.ref.src} was not uploaded`)
  return { type: media.type, file: resolved.key }
}

/** `serialize` of the `text` mode. */
export function serializeText(msg: Prepared<TextDraft>): TgPayload {
  const draft = msg.draft
  switch (draft.kind) {
    case 'text':
      return { kind: 'text', text: draft.text, entities: draft.entities, ...draft.keyboard ? { keyboard: draft.keyboard } : {}, callbacks: draft.callbacks }
    case 'media':
      return {
        kind: 'media',
        media: uploaded(msg, draft.media),
        text: draft.text,
        entities: draft.entities,
        invert: draft.invert,
        ...draft.keyboard ? { keyboard: draft.keyboard } : {},
        callbacks: draft.callbacks,
      }
    case 'album':
      return { kind: 'album', items: draft.items.map(item => uploaded(msg, item)), text: draft.text, entities: draft.entities, invert: draft.invert }
  }
}

/** `check` of the `text` mode: text and caption length, entity count, album size. */
export function checkText(draft: TextDraft): LimitViolation[] {
  const out: LimitViolation[] = []
  const limit = draft.kind === 'text' ? TEXT_LIMIT : CAPTION_LIMIT
  if (draft.text.length > limit) {
    out.push({ kind: 'size', key: 'limit.text.chars', limit, actual: draft.text.length, message: `telegram: text of ${draft.text.length} units exceeds ${limit}` })
  }
  if (draft.entities.length > ENTITY_LIMIT) {
    out.push({ kind: 'size', limit: ENTITY_LIMIT, actual: draft.entities.length, message: `telegram: ${draft.entities.length} entities exceed ${ENTITY_LIMIT}` })
  }
  if (draft.kind === 'text' && !draft.text.trim()) out.push({ kind: 'shape', message: 'telegram: empty message text' })
  return out
}
