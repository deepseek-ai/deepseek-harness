/** Text of an edited UTF-8 file, and the bytes that a save writes back. */

/** What the editor's text leaves out: the BOM, and the line ending that a save restores. */
export interface TextFormat {
  readonly bom: '' | '\ufeff'
  readonly eol: '\n' | '\r\n'
}

/** Editor text with LF line breaks, and the format of the file it came from. */
export interface DecodedText extends TextFormat {
  readonly text: string
}

/**
 * Decode a complete file for editing. Of mixed line endings, the more frequent one becomes the file's format.
 * @param data - the file's bytes.
 * @returns its text and format, or `undefined` when it is not UTF-8 text.
 */
export function decodeUtf8(data: Uint8Array): DecodedText | undefined {
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } catch (_invalidUtf8) {
    return undefined
  }
  if (source.includes('\0')) return undefined
  const bom = source.startsWith('\ufeff') ? '\ufeff' : ''
  const crlf = source.split('\r\n').length - 1
  const lf = source.split('\n').length - 1 - crlf
  return { text: source.slice(bom.length).replaceAll('\r\n', '\n'), bom, eol: crlf > lf ? '\r\n' : '\n' }
}

/**
 * Compare two files' bytes.
 * @param left - one file.
 * @param right - the other file.
 * @returns whether both hold the same bytes.
 */
export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false
  return true
}

/**
 * Encode edited text in the format of the file it replaces.
 * @param text - editor text with LF line breaks.
 * @param format - BOM and line ending of that file.
 * @returns the complete new content.
 */
export function encodeUtf8(text: string, format: TextFormat): Uint8Array {
  return new TextEncoder().encode(format.bom + text.replaceAll('\n', format.eol))
}
