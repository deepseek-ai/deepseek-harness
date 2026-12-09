/** Field extraction from stored event payloads. @module */
import { zstdCompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { decodeStoredEventData, extractEventFields, truncateUtf8 } from '../src/extract.ts'

const config = { indexThinking: true, indexToolResults: true, maxToolCallBytes: 0, maxToolResultBytes: 0, maxMessageBytes: 0 }
const user = (content: unknown) => ({ source: { kind: 'user' }, content })

describe('extraction', () => {
  it('decodes stored payloads and tolerates damaged ones', () => {
    expect(decodeStoredEventData(0, '{"a":1}')).toEqual({ a: 1 })
    expect(decodeStoredEventData(1, zstdCompressSync(Buffer.from('{"b":2}')))).toEqual({ b: 2 })
    expect(decodeStoredEventData(0, '{bad')).toBeUndefined()
    expect(decodeStoredEventData(1, 'text')).toBeUndefined()
    expect(decodeStoredEventData(255, 'x')).toBeUndefined()
  })

  it('keeps only the searchable fields of each event type as stored text', () => {
    expect(extractEventFields('session/title', { title: 7 }, config)).toEqual([])
    expect(extractEventFields('session/title', { title: '  Plan\n\nA  ' }, config)).toEqual([{ field: 'title', text: 'Plan A' }])
    expect(extractEventFields('assistant/message', { message: 'x' }, config)).toEqual([])
    expect(extractEventFields('assistant/message', { message: { content: [{ type: 'reasoning', text: 'why' }, { type: 'text', text: 'so' }] } }, config))
      .toEqual([{ field: 'response', text: 'so' }, { field: 'thinking', text: 'why' }])
    expect(extractEventFields('assistant/message', { message: { content: [{ type: 'reasoning', text: 'why' }] } }, { ...config, indexThinking: false }))
      .toEqual([])
    expect(extractEventFields('tool/call', { name: 1, arguments: 2 }, config)).toEqual([])
    expect(extractEventFields('tool/call', { name: 'bash' }, config)).toEqual([{ field: 'tool-call', text: 'bash' }])
    expect(extractEventFields('tool/call', { name: 'bash', arguments: '{"command":"ls"}' }, { ...config, maxToolCallBytes: 4 }))
      .toEqual([{ field: 'tool-call', text: 'bash {"co' }])
    expect(extractEventFields('tool/result', { message: 'x', error: { code: ' ', reason: 3 } }, config)).toEqual([])
    expect(extractEventFields('tool/result', { message: { content: [{ type: 'text', text: ' ' }, null] } }, config)).toEqual([])
    expect(extractEventFields('tool/result', { error: { code: 'E', reason: 'broke' } }, config)).toEqual([{ field: 'tool-result', text: 'E broke' }])
    expect(extractEventFields('tool/result', { error: { code: 'E' } }, { ...config, maxToolResultBytes: 1 })).toEqual([{ field: 'tool-result', text: 'E' }])
    expect(extractEventFields('tool/result', { error: { code: '😀' } }, { ...config, maxToolResultBytes: 1 })).toEqual([])
    expect(extractEventFields('tool/result', { error: { code: 'E' } }, { ...config, indexToolResults: false })).toEqual([])
    expect(extractEventFields('user/message', { content: [] }, config)).toEqual([])
    expect(extractEventFields('user/message', user('x'), config)).toEqual([])
    expect(extractEventFields('user/message', { source: 'user', content: [] }, config)).toEqual([])
    expect(extractEventFields('user/message', user([{ type: 'text', text: ' ' }, null]), config)).toEqual([])
    expect(extractEventFields('user/message', user([{ type: 'text', text: ' a ' }, { type: 'text', text: 'b' }]), config))
      .toEqual([{ field: 'prompt', text: 'a b' }])
    expect(extractEventFields('user/message', user([{ type: 'text', text: 'abcdef' }]), { ...config, maxMessageBytes: 3 }))
      .toEqual([{ field: 'prompt', text: 'abc' }])
    expect(extractEventFields('session/title', null, config)).toEqual([])
    expect(extractEventFields('turn/start', { turn: 1 }, config)).toEqual([])
  })

  it('truncates UTF-8 on code point boundaries', () => {
    expect(truncateUtf8('héllo', 0)).toBe('héllo')
    expect(truncateUtf8('héllo', 2)).toBe('h')
    expect(truncateUtf8('a😀b', 5)).toBe('a😀')
  })
})
