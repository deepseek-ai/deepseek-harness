/** Editing a UTF-8 file and saving it back: the BOM, line endings, and what is not editable text. */
import { expect, it } from 'vitest'
import { decodeUtf8, encodeUtf8, sameBytes } from '../src/client/utf8.ts'

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

/** Open a file, let `change` edit its text, and return the saved file. */
function edited(source: string, change: (text: string) => string = text => text): string {
  const decoded = decodeUtf8(encode(source))
  if (decoded === undefined) throw new Error('expected text')
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(encodeUtf8(change(decoded.text), decoded))
}

it.each([
  ['LF', 'é中🚀\n\tb\n'],
  ['CRLF', 'é中🚀\r\n\tb\r\n'],
  ['a BOM', '\ufeffa\r\n'],
  ['no line break', 'a'],
  ['no content', ''],
  ['carriage returns outside CRLF', 'a\rb\r\r\nend\r'],
  ['a BOM character inside the text', 'a\ufeff\n'],
])('gives back an unchanged file with %s', (_case, source) => {
  expect(edited(source)).toBe(source)
})

it('gives new lines the ending of the file, and mixed lines the more frequent one', () => {
  expect(edited('a\r\n', text => `${text}b\n`)).toBe('a\r\nb\r\n')
  expect(edited('a\r\nb\r\nc\n')).toBe('a\r\nb\r\nc\r\n')
  expect(edited('a\r\nb\nc\n')).toBe('a\nb\nc\n')
  expect(edited('a\r\nb\n')).toBe('a\nb\n')
})

it.each([
  ['GBK bytes', Uint8Array.of(0xd6, 0xd0)],
  ['a truncated character', Uint8Array.of(0x61, 0xe4, 0xb8)],
  ['NUL', Uint8Array.of(0x61, 0)],
])('refuses %s', (_case, data) => {
  expect(decodeUtf8(data)).toBeUndefined()
})

it('compares files byte by byte', () => {
  const file = Uint8Array.of(1, 2, 3)
  expect(sameBytes(file, Uint8Array.of(1, 2, 3))).toBe(true)
  expect(sameBytes(file, Uint8Array.of(1, 2, 4))).toBe(false)
  expect(sameBytes(file, Uint8Array.of(1, 2))).toBe(false)
})
