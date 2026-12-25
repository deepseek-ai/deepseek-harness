import { describe, expect, it } from 'vitest'
import { BINARY_PROBE_BYTES, decodeText, isBinary } from '../src/index.ts'

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('isBinary', () => {
  it.each([
    ['empty content', new Uint8Array(0), false],
    ['ASCII text', encode('one\ntwo\n'), false],
    ['multi-byte UTF-8 text', encode('中文 and émoji 🙂'), false],
    ['bytes that are not UTF-8 but hold no NUL', Uint8Array.of(0xff, 0xfe, 0x61), false],
    ['a NUL byte at the start', Uint8Array.of(0, 0x61), true],
    ['a NUL byte between text bytes', Uint8Array.of(0x61, 0, 0x62), true],
    ['UTF-16 text, whose ASCII characters carry a NUL byte', Uint8Array.of(0xff, 0xfe, 0x61, 0, 0x62, 0), true],
  ])('reports %s', (_label, bytes, expected) => {
    expect(isBinary(bytes)).toBe(expected)
  })

  it('probes exactly the first BINARY_PROBE_BYTES bytes, as Git does', () => {
    expect(BINARY_PROBE_BYTES).toBe(8000)
    const last = new Uint8Array(BINARY_PROBE_BYTES).fill(0x61)
    last[BINARY_PROBE_BYTES - 1] = 0
    expect(isBinary(last)).toBe(true)
    const after = new Uint8Array(BINARY_PROBE_BYTES + 1).fill(0x61)
    after[BINARY_PROBE_BYTES] = 0
    expect(isBinary(after)).toBe(false)
  })

  it('accepts only the leading bytes of a file', () => {
    const file = new Uint8Array(BINARY_PROBE_BYTES * 2).fill(0x61)
    file[10] = 0
    expect(isBinary(file.subarray(0, BINARY_PROBE_BYTES))).toBe(true)
  })
})

describe('decodeText', () => {
  it('returns the text of UTF-8 content', () => {
    expect(decodeText(encode('one\r\ntwo\n中文 🙂'))).toBe('one\r\ntwo\n中文 🙂')
    expect(decodeText(new Uint8Array(0))).toBe('')
  })

  it('drops a leading byte order mark', () => {
    expect(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61))).toBe('a')
  })

  it.each([
    ['a NUL byte', Uint8Array.of(0x61, 0, 0x62)],
    ['bytes that are not UTF-8', Uint8Array.of(0xff, 0xfe, 0x61)],
    ['a multi-byte sequence cut short', Uint8Array.of(0x61, 0xe4, 0xb8)],
  ])('returns undefined for content with %s', (_label, bytes) => {
    expect(decodeText(bytes)).toBeUndefined()
  })

  it('keeps a NUL byte that follows the probed bytes in the text', () => {
    const late = new Uint8Array(BINARY_PROBE_BYTES + 1).fill(0x61)
    late[BINARY_PROBE_BYTES] = 0
    expect(decodeText(late)).toBe(`${'a'.repeat(BINARY_PROBE_BYTES)}\0`)
  })
})
