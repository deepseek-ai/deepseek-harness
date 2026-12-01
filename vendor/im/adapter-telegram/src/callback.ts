/**
 * `callback_data` of a `button[type=action]`.
 *
 * The platform carries 1–64 bytes per callback button. A button whose `id` (plus `data`) fits is sent as it is —
 * `<id>` without data, `<id>\n<data>` with it — so a click decodes without any stored state. Anything longer, or an id
 * that begins with the hash marker, is sent as `~<22 base64url characters of SHA-256>` and the adapter persists what
 * the hash stands for before the message is published (`TelegramStorage.rememberCallbacks`).
 *
 * @module @deepseek-ai/cordis-plugin-im-adapter-telegram/callback
 */

import { createHash } from 'node:crypto'

/** Most bytes the platform takes as `callback_data`. */
export const CALLBACK_DATA_BYTES = 64

/** First character of a hashed key; never the first character of a key sent as is. */
const HASH_MARK = '~'

/** One encoded button. */
export interface EncodedCallback {
  /** What goes into the button. */
  data: string
  /** Present when `data` is a hashed key: the record the adapter must persist before publication. */
  hashed?: { id: string; data?: string }
}

/**
 * Encode the id and payload of an action button.
 *
 * @param id - the button id.
 * @param data - the optional payload.
 * @returns the callback data and, for a hashed key, the record to persist.
 */
export function encodeCallback(id: string, data?: string): EncodedCallback {
  const plain = data === undefined ? id : `${id}\n${data}`
  if (!plain.startsWith(HASH_MARK) && !id.includes('\n') && Buffer.byteLength(plain) <= CALLBACK_DATA_BYTES && plain.length > 0) {
    return { data: plain }
  }
  const digest = createHash('sha256').update(id).update('\u0000').update(data ?? '').update(data === undefined ? '0' : '1').digest('base64url')
  return { data: `${HASH_MARK}${digest.slice(0, 22)}`, hashed: data === undefined ? { id } : { id, data } }
}

/** A decoded click. */
export type DecodedCallback =
  | { kind: 'plain'; id: string; data?: string }
  | { kind: 'hashed'; key: string }

/**
 * Decode the `callback_data` of a click.
 *
 * @param raw - the data the platform delivered, as UTF-8 text.
 * @returns the button id and payload, or the hashed key to look up.
 */
export function decodeCallback(raw: string): DecodedCallback {
  if (raw.startsWith(HASH_MARK)) return { kind: 'hashed', key: raw }
  const newline = raw.indexOf('\n')
  if (newline < 0) return { kind: 'plain', id: raw }
  return { kind: 'plain', id: raw.slice(0, newline), data: raw.slice(newline + 1) }
}
