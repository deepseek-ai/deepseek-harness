/**
 * Text normalization shared by indexing, queries, verification, and excerpts.
 * Stored text is NFC with whitespace runs collapsed; matching compares the
 * folded form, which maps each code point independently so a substring of a
 * text always folds to a substring of the folded text.
 * @module @deepseek-ai/dsh-session-search-sqlite/text
 */

import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { caseFold, VERSION as CASE_FOLD_VERSION } from 'unicode-case-folding'

/** Unicode data versions used to normalize and fold indexed text. */
export const TEXT_FOLD_VERSION = `nfkc-${process.versions.unicode}-fold-${CASE_FOLD_VERSION}`

const NON_ASCII_RE = /[^\x00-\x7F]/u

/** Folded text with the stored-text offset each folded UTF-16 unit came from. */
export interface FoldedText {
  /** Folded text, equal to {@link TextFolder.foldText} of the source. */
  readonly folded: string
  /** `starts[i]` is the source offset of the code point that produced folded unit `i`; `starts[folded.length]` is the source length. */
  readonly starts: readonly number[]
  /** `ends[i]` is the source offset just after that code point. */
  readonly ends: readonly number[]
}

/**
 * Folds text for matching and remembers each code point's fold. Folding is a pure
 * function of the code point, so the memo only grows; its owner discards it with the instance.
 */
export class TextFolder {
  private readonly codePoints = new Map<string, string>()
  /** Per-UTF-16-unit fold state of the Basic Multilingual Plane: 0 unknown, 1 unchanged, 2 changed. */
  private readonly bmpState = new Uint8Array(0x10000)
  private readonly bmpFolded: string[] = []
  /** Per-UTF-16-unit flag of the Basic Multilingual Plane: 0 unknown, 1 folds like its lowercase, 2 differently. */
  private readonly bmpBeyond = new Uint8Array(0x10000)

  /**
   * Apply NFKC to one code point, then Unicode default full case folding to the result.
   * @param codePoint - one Unicode code point as a string.
   * @returns its folded form, possibly longer than the input.
   */
  foldCodePoint(codePoint: string): string {
    let folded = this.codePoints.get(codePoint)
    if (folded === undefined) {
      folded = caseFold(codePoint.normalize('NFKC'))
      this.codePoints.set(codePoint, folded)
    }
    return folded
  }

  /**
   * Fold text for matching, equal to {@link TextFolder.foldCodePoint} applied to each code
   * point. Unchanged stretches of other text are copied whole, so mostly-unchanged text folds quickly.
   * @param text - stored or query text.
   * @returns the folded text.
   */
  foldText(text: string): string {
    // Native lowercase equals the fold for ASCII text.
    if (!NON_ASCII_RE.test(text)) return text.toLowerCase()
    let out = ''
    let last = 0
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      if (code >= 0xD800 && code <= 0xDBFF && index + 1 < text.length) {
        const next = text.charCodeAt(index + 1)
        if (next >= 0xDC00 && next <= 0xDFFF) {
          const pair = text.slice(index, index + 2)
          const folded = this.foldCodePoint(pair)
          if (folded !== pair) {
            out += text.slice(last, index) + folded
            last = index + 2
          }
          index += 1
          continue
        }
      }
      if (this.bmpFold(code) === 2) {
        out += text.slice(last, index) + (this.bmpFolded[code] as string)
        last = index + 1
      }
    }
    return last === 0 ? text : out + text.slice(last)
  }

  /**
   * Whether some code point of a text folds to something other than its lowercase,
   * such as `ß`, a final sigma, or a compatibility form. Text without one folds to
   * its native lowercase.
   * @param text - stored text.
   * @returns `true` when the full fold may differ from the lowercase.
   */
  foldsBeyondLowercase(text: string): boolean {
    if (!NON_ASCII_RE.test(text)) return false
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      // Astral code points are rare; any of them takes the full fold.
      if (code >= 0xD800 && code <= 0xDFFF) return true
      let flag = this.bmpBeyond[code] as number
      if (flag === 0) {
        const char = String.fromCharCode(code)
        // Capital sigma lowercases to a final sigma at the end of a word, so its lowercase depends on context.
        flag = code !== 0x03A3 && this.foldCodePoint(char) === char.toLowerCase() ? 1 : 2
        this.bmpBeyond[code] = flag
      }
      if (flag === 2) return true
    }
    return false
  }

  /**
   * Fold text and record where each folded unit came from, so folded match
   * intervals map back to intervals of the stored text.
   * @param text - stored text.
   * @returns folded text with source offsets.
   */
  foldWithOffsets(text: string): FoldedText {
    let folded = ''
    const starts: number[] = []
    const ends: number[] = []
    let offset = 0
    for (const codePoint of text) {
      const piece = this.foldCodePoint(codePoint)
      const end = offset + codePoint.length
      for (let unit = 0; unit < piece.length; unit += 1) {
        starts.push(offset)
        ends.push(end)
      }
      folded += piece
      offset = end
    }
    starts.push(offset)
    ends.push(offset)
    return { folded, starts, ends }
  }

  private bmpFold(code: number): number {
    const state = this.bmpState[code] as number
    if (state !== 0) return state
    const char = String.fromCharCode(code)
    const folded = this.foldCodePoint(char)
    this.bmpFolded[code] = folded
    const next = folded === char ? 1 : 2
    this.bmpState[code] = next
    return next
  }
}

/**
 * Normalize extracted text for storage: canonical composition, NUL removal,
 * and one space for every whitespace run.
 * @param text - extracted event or title text.
 * @returns stored text, empty when nothing remains.
 */
export function cleanText(text: string): string {
  return text.normalize('NFC').replaceAll('\0', ' ').replace(/\s+/gu, ' ').trim()
}

/**
 * Count the Unicode code points of a string.
 * @param text - any string.
 * @returns its code-point length.
 */
export function codePointLength(text: string): number {
  let count = 0
  for (const _codePoint of text) count += 1
  return count
}

/** Scripts written without spaces between words, indexed as character bigrams. */
const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu
const CJK_ONLY_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u

/**
 * Whether a folded term is CJK text only.
 * @param folded - folded term.
 * @returns `true` when every code point is Han, kana, or Hangul.
 */
export function isCjk(folded: string): boolean {
  return CJK_ONLY_RE.test(folded)
}

/**
 * Space-separated CJK grams of folded text: each pair of adjacent characters in a
 * CJK run, and the run's last character alone, so every one- and two-character
 * CJK substring is a token or a token prefix.
 * @param folded - folded text.
 * @returns the grams, empty when the text has no CJK.
 */
export function cjkGrams(folded: string): string {
  const grams: string[] = []
  for (const run of folded.matchAll(CJK_RUN_RE)) {
    const points = Array.from(run[0])
    for (let at = 0; at + 1 < points.length; at += 1) grams.push(`${points[at] as string}${points[at + 1] as string}`)
    grams.push(points[points.length - 1] as string)
  }
  return grams.join(' ')
}

/**
 * Encode stored text for the index: long text becomes a Zstandard frame.
 * @param text - stored text.
 * @param compressFromBytes - minimum UTF-8 byte length compressed as a Zstandard frame; `0` stores plain text.
 * @returns the text, or its compressed UTF-8 bytes.
 */
export function encodeStoredText(text: string, compressFromBytes: number): string | Uint8Array {
  if (compressFromBytes === 0 || text.length * 3 < compressFromBytes) return text
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length < compressFromBytes) return text
  return new Uint8Array(zstdCompressSync(bytes))
}

/**
 * Decode text written by {@link encodeStoredText}.
 * @param value - stored column value.
 * @returns the text.
 */
export function decodeStoredText(value: string | Uint8Array): string {
  return typeof value === 'string' ? value : zstdDecompressSync(value).toString('utf8')
}
