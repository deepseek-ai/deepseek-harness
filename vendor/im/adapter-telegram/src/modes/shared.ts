/**
 * Types and helpers both Telegram modes share: media items, buttons, the inline keyboard, drafts and the payloads the
 * send stage publishes.
 *
 * Payload contract with `send.ts`: a payload is plain data. Media carry the Bot API compatible `file_id` the upload
 * stage resolved (`ResolvedResource.key`), callback buttons carry their encoded `callback_data`, and `callbacks`
 * lists the hashed keys the send stage persists before the request.
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/modes/shared
 */

import type { Element } from '@deepseek-ai/satori-element'
import type { RenderContext, ResourceKind, ResourceRef } from '@deepseek-ai/cordis-plugin-im-core'
import type { tl } from '@mtcute/core'
import { encodeCallback } from '../callback.ts'

/** Media kinds of a message: Telegram's photo, video, audio and general document. */
export type TgMediaType = 'photo' | 'video' | 'audio' | 'document'

/** One media item of a draft, before upload. */
export interface TgMediaDraft {
  type: TgMediaType
  ref: ResourceRef
  /** Stable id of the element (report paths). */
  path: string
}

/** One media item of a payload: the uploaded `file_id`. */
export interface TgMedia {
  type: TgMediaType
  file: string
}

/** Button style: Telegram's background colors, and `link` (rich messages only: a borderless link button). */
export type TgButtonStyle = 'primary' | 'danger' | 'success' | 'link'

/** One inline button. */
export type TgButton =
  | { type: 'callback'; text: string; data: string; style?: TgButtonStyle }
  | { type: 'url'; text: string; url: string; style?: TgButtonStyle }
  | { type: 'disabled'; text: string; style?: TgButtonStyle }

/** Hashed callback keys of one message and what they stand for. */
export type TgCallbacks = Record<string, { id: string; data?: string }>

/** An inline keyboard: rows of buttons. */
export interface TgKeyboard {
  rows: TgButton[][]
}

/** Most buttons Telegram shows in one keyboard row. */
export const KEYBOARD_ROW = 8
/** Most rows of one inline keyboard. */
export const KEYBOARD_ROWS = 100

/** Text limit of a text message, in UTF-16 code units. */
export const TEXT_LIMIT = 4096
/** Caption limit of a media message, in UTF-16 code units. */
export const CAPTION_LIMIT = 1024
/** Items of one album. */
export const ALBUM_LIMIT = 10
/** Entities one message carries. */
export const ENTITY_LIMIT = 100
/** How long after publication a bot may still delete its message in a group. */
export const DELETE_WINDOW_MS = 48 * 60 * 60 * 1000

/** Text plus its entities, offsets in UTF-16 code units. */
export interface FormattedText {
  text: string
  entities: tl.TypeMessageEntity[]
}

/** Draft of the `text` mode. */
export type TextDraft =
  | { kind: 'text'; text: string; entities: tl.TypeMessageEntity[]; keyboard?: TgKeyboard; callbacks: TgCallbacks }
  | { kind: 'media'; media: TgMediaDraft; text: string; entities: tl.TypeMessageEntity[]; invert: boolean; keyboard?: TgKeyboard; callbacks: TgCallbacks }
  | { kind: 'album'; items: TgMediaDraft[]; text: string; entities: tl.TypeMessageEntity[]; invert: boolean }

/**
 * A page block of a rich draft. Media blocks name their resource (`file`), which serialization replaces with the
 * uploaded `file_id`; the block's own id field stays zero, and mtcute fills it from the file.
 */
export type RichBlockDraft = tl.TypePageBlock | { block: tl.TypePageBlock; file: ResourceRef }

/** Draft of the `rich` mode: one rich message. */
export interface RichDraft {
  kind: 'rich'
  blocks: RichBlockDraft[]
  callbacks: TgCallbacks
}

export type TgDraft = TextDraft | RichDraft

/** A page block of a rich payload, with media as `{ block, file: <file_id> }`. */
export type RichBlockPayload = tl.TypePageBlock | { block: tl.TypePageBlock; file: string }

/** The request one draft becomes. */
export type TgPayload =
  | { kind: 'text'; text: string; entities: tl.TypeMessageEntity[]; keyboard?: TgKeyboard; callbacks: TgCallbacks }
  | { kind: 'media'; media: TgMedia; text: string; entities: tl.TypeMessageEntity[]; invert: boolean; keyboard?: TgKeyboard; callbacks: TgCallbacks }
  | { kind: 'album'; items: TgMedia[]; text: string; entities: tl.TypeMessageEntity[]; invert: boolean }
  | { kind: 'rich'; blocks: RichBlockPayload[]; callbacks: TgCallbacks }

/** Resource kind of a media element. */
export const MEDIA_KIND: Record<'img' | 'audio' | 'video' | 'file', ResourceKind> = { img: 'image', audio: 'audio', video: 'video', file: 'file' }

/** Telegram media type of a media element. */
export const MEDIA_TYPE: Record<'img' | 'audio' | 'video' | 'file', TgMediaType> = { img: 'photo', audio: 'audio', video: 'video', file: 'document' }

/**
 * The resource placeholder of one media element.
 *
 * @param el - the media element.
 * @param ctx - render context.
 * @returns the draft media item.
 */
export function mediaDraft(el: Element<'img' | 'audio' | 'video' | 'file'>, ctx: RenderContext<any>): TgMediaDraft {
  const attrs = el.attrs as { src: string; alt?: string; name?: string; duration?: number; width?: number; height?: number }
  const meta: { name?: string; duration?: number; width?: number; height?: number } = {}
  if (attrs.name !== undefined) meta.name = attrs.name
  if (attrs.duration !== undefined) meta.duration = attrs.duration
  if (attrs.width !== undefined) meta.width = attrs.width
  if (attrs.height !== undefined) meta.height = attrs.height
  return { type: MEDIA_TYPE[el.type], ref: ctx.resource(MEDIA_KIND[el.type], attrs.src, meta), path: ctx.stableId(el) }
}

/** Button style of a `button`'s `variant` / `theme`; `undefined` for the default look. */
export function buttonStyle(attrs: { variant?: string; theme?: string }): TgButtonStyle | undefined {
  switch (attrs.variant) {
    case 'primary':
    case 'primary_filled':
    case 'laser':
      return 'primary'
    case 'danger':
    case 'danger_filled':
      return 'danger'
    case 'text':
    case 'primary_text':
    case 'danger_text':
      return 'link'
    case 'default':
      return undefined
  }
  switch (attrs.theme) {
    case 'info':
      return 'primary'
    case 'success':
      return 'success'
    case 'warning':
    case 'danger':
      return 'danger'
    default:
      return undefined
  }
}

/** Label shown on a button whose label is blank: an ideographic space, never the internal action id. */
const BLANK_LABEL = '\u3000'

/**
 * The Telegram button of one `<button>` (types `action` and `link`; `input` has no Telegram equivalent).
 *
 * @param el - the button.
 * @param ctx - render context, for the label.
 * @param callbacks - receives the hashed callback keys the button needs.
 * @returns the button.
 */
export function buttonOf(el: Element<'button'>, ctx: RenderContext<any>, callbacks: TgCallbacks): TgButton {
  const attrs = el.attrs
  const text = ctx.text(el.children).replace(/\s+/g, ' ').trim() || BLANK_LABEL
  const style = buttonStyle(attrs)
  const styled = style === undefined ? {} : { style }
  if (attrs.disabled) return { type: 'disabled', text, ...styled }
  switch (attrs.type) {
    case 'link':
      return { type: 'url', text, url: attrs.href, ...styled }
    case 'action': {
      const encoded = encodeCallback(attrs.id, attrs.data)
      if (encoded.hashed) callbacks[encoded.data] = encoded.hashed
      return { type: 'callback', text, data: encoded.data, ...styled }
    }
    default:
      // `input` is never declared by the modes, so the engine lowers it before a handler runs.
      return { type: 'disabled', text, ...styled }
  }
}

/** Length of a string in UTF-16 code units: the unit of Telegram entity offsets and text limits. */
export const utf16 = (text: string) => text.length
