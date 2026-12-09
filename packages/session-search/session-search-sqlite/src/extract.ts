/**
 * Semantic field extraction from Session event payloads, shared by both index sources.
 * @module @deepseek-ai/dsh-session-search-sqlite/extract
 */

import { zstdDecompressSync } from 'node:zlib'
import type { SessionSearchField } from '@deepseek-ai/dsh-session-search'
import { cleanText } from './text.ts'

/** Field switches and byte caps that decide what text enters the index. */
export interface ExtractionConfig {
  /** Whether `assistant/message` reasoning blocks are extracted. */
  readonly indexThinking: boolean
  /** Whether `tool/result` text payloads are extracted. */
  readonly indexToolResults: boolean
  /** Maximum UTF-8 bytes retained per `tool/call` argument string (`0` disables truncation). */
  readonly maxToolCallBytes: number
  /** Maximum UTF-8 bytes retained per `tool/result` text payload (`0` disables truncation). */
  readonly maxToolResultBytes: number
  /** Maximum UTF-8 bytes retained per prompt, response, or reasoning text (`0` disables truncation). */
  readonly maxMessageBytes: number
}

/** Stored text of each searchable field one event carries, in field order. */
export type ExtractedEventFields = ReadonlyArray<{ readonly field: SessionSearchField; readonly text: string }>

/** Event types that carry searchable text. */
const INDEXED_EVENT_TYPES: readonly string[] = ['session/title', 'user/message', 'assistant/message', 'tool/call', 'tool/result']

/**
 * Event types whose fields the configuration indexes: `tool/result` only when tool results are indexed.
 * @param config - field switches.
 * @returns the event types a source reads or buffers.
 */
export function indexedEventTypes(config: ExtractionConfig): string[] {
  return INDEXED_EVENT_TYPES.filter(type => type !== 'tool/result' || config.indexToolResults)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Truncate a string to at most `maxBytes` UTF-8 bytes on a valid Unicode scalar boundary.
 * @param text - input string.
 * @param maxBytes - byte ceiling (`0` keeps the complete string).
 * @returns bounded string.
 */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let used = 0
  let end = 0
  for (const ch of text) {
    const bytes = Buffer.byteLength(ch, 'utf8')
    if (used + bytes > maxBytes) break
    used += bytes
    end += ch.length
  }
  return text.slice(0, end)
}

/**
 * Decode a stored SQLite event `data` column (`codec = 0` JSON text or `codec = 1` Zstandard frame).
 * @param codec - stored row codec.
 * @param data - stored text or compressed bytes.
 * @returns parsed JSON payload, or `undefined` when undecodable.
 */
export function decodeStoredEventData(codec: number, data: unknown): unknown {
  try {
    if (codec === 0 && typeof data === 'string') return JSON.parse(data)
    if (codec === 1 && data instanceof Uint8Array) {
      return JSON.parse(zstdDecompressSync(data).toString('utf8'))
    }
    return undefined
  } catch (_corruptEventData) {
    return undefined
  }
}

/**
 * Extract the searchable fields of one decoded event payload as stored text.
 *
 * Only `session/title`, `user/message` from the user (`source.kind` `user`, not
 * harness-injected context), `assistant/message` (`text` and, when configured,
 * `reasoning` blocks), `tool/call`, and, when configured, `tool/result` contribute text.
 * @param type - Session event type.
 * @param data - decoded JSON event payload.
 * @param config - field switches and byte caps.
 * @returns non-empty fields in field order.
 */
export function extractEventFields(type: string, data: unknown, config: ExtractionConfig): ExtractedEventFields {
  if (!isRecord(data)) return []
  switch (type) {
    case 'session/title':
      return stored('title', typeof data.title === 'string' ? data.title : '', 0)
    case 'user/message':
      if (!isRecord(data.source) || data.source.kind !== 'user') return []
      return stored('prompt', textBlocks(data.content, 'text').join('\n'), config.maxMessageBytes)
    case 'assistant/message': {
      const content = isRecord(data.message) ? data.message.content : undefined
      return [
        ...stored('response', textBlocks(content, 'text').join('\n'), config.maxMessageBytes),
        ...config.indexThinking ? stored('thinking', textBlocks(content, 'reasoning').join('\n'), config.maxMessageBytes) : [],
      ]
    }
    case 'tool/call': {
      const name = typeof data.name === 'string' ? data.name.trim() : ''
      const args = typeof data.arguments === 'string' ? truncateUtf8(data.arguments.trim(), config.maxToolCallBytes) : ''
      return stored('tool-call', [name, args].filter(Boolean).join('\n'), 0)
    }
    case 'tool/result': {
      if (!config.indexToolResults) return []
      const parts = textBlocks(isRecord(data.message) ? data.message.content : undefined, 'text')
      if (isRecord(data.error)) {
        for (const value of [data.error.code, data.error.reason]) {
          if (typeof value === 'string' && value.trim() !== '') parts.push(value.trim())
        }
      }
      return stored('tool-result', parts.join('\n'), config.maxToolResultBytes)
    }
    default:
      return []
  }
}

function textBlocks(content: unknown, kind: string): string[] {
  if (!Array.isArray(content)) return []
  return content.flatMap(block => isRecord(block) && block.type === kind && typeof block.text === 'string' && block.text.trim() !== ''
    ? [block.text.trim()]
    : [])
}

function stored(field: SessionSearchField, raw: string, maxBytes: number): ExtractedEventFields {
  const text = cleanText(truncateUtf8(raw, maxBytes))
  return text === '' ? [] : [{ field, text }]
}
