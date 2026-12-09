/**
 * Substring matching: query terms, trigram candidate expressions, exact
 * verification with occurrence counts, relevance scores, and highlighted excerpts.
 * @module @deepseek-ai/dsh-session-search-sqlite/match
 */

import type { SessionSearchHighlightSpan } from '@deepseek-ai/dsh-session-search'
import { cleanText, codePointLength, isCjk, type TextFolder } from './text.ts'

/** Folded terms shorter than this many code points have no trigram and are verified by scanning. */
const TRIGRAM_LENGTH = 3

/** Trigram tokens one candidate expression uses at most; exact verification covers the rest. */
const MAX_TRIGRAMS = 24

const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}_]/u

/** One query term: a quoted phrase or a whitespace-delimited word. */
export interface QueryTerm {
  /** Folded term text, matched as a substring of folded stored text. */
  readonly folded: string
  /** Code points of the folded term. */
  readonly length: number
}

/** A compiled query: every term must occur in one stored text. */
export interface CompiledQuery {
  /** Distinct terms in query order. */
  readonly terms: readonly QueryTerm[]
  /** FTS5 expression ANDing trigrams of terms of at least three code points; absent when every term is shorter. */
  readonly trigrams: string | undefined
  /** FTS5 expression over CJK grams when every term is one or two CJK characters. */
  readonly cjk: string | undefined
}

/**
 * Split a query into terms. A quoted span is one term and may contain spaces;
 * an unclosed quote extends to the end of the query. Other text splits on
 * whitespace. Terms that fold to nothing are dropped.
 * @param query - caller query.
 * @param folder - folds the terms.
 * @returns the compiled query, or `undefined` when no term remains.
 */
export function compileQuery(query: string, folder: TextFolder): CompiledQuery | undefined {
  const normalized = cleanText(query)
  const seen = new Set<string>()
  const terms: QueryTerm[] = []
  for (const match of normalized.matchAll(/"([^"]*)"?|(\S+)/gu)) {
    const folded = folder.foldText((match[1] ?? match[0]).trim())
    if (folded === '' || seen.has(folded)) continue
    seen.add(folded)
    terms.push({ folded, length: codePointLength(folded) })
  }
  if (terms.length === 0) return undefined
  const trigrams = trigramExpression(terms)
  const cjk = trigrams === undefined && terms.every(term => isCjk(term.folded))
    ? terms.map(term => term.length === 1 ? `"${term.folded}"*` : `"${term.folded}"`).join(' AND ')
    : undefined
  return { terms, trigrams, cjk }
}

function trigramExpression(terms: readonly QueryTerm[]): string | undefined {
  const perTerm = terms.filter(term => term.length >= TRIGRAM_LENGTH).map((term) => {
    const points = Array.from(term.folded)
    const grams: string[] = []
    for (let at = 0; at + TRIGRAM_LENGTH <= points.length; at += 1) grams.push(points.slice(at, at + TRIGRAM_LENGTH).join(''))
    return [...new Set(grams)]
  })
  if (perTerm.length === 0) return undefined
  // Spread the budget over the terms, sampling evenly within each so long terms still constrain both ends.
  const share = Math.max(1, Math.floor(MAX_TRIGRAMS / perTerm.length))
  const chosen = new Set<string>()
  for (const grams of perTerm) {
    const stride = Math.max(1, Math.ceil(grams.length / share))
    for (let at = 0; at < grams.length; at += stride) chosen.add(grams[at] as string)
    chosen.add(grams[grams.length - 1] as string)
  }
  return [...chosen].map(gram => `"${gram.replaceAll('"', '""')}"`).join(' AND ')
}

/** Exact-match facts of one stored text for a compiled query. */
export interface TextMatch {
  /** Non-overlapping occurrences of all terms together. */
  readonly hits: number
  /** Whether the whole folded text equals the only term. */
  readonly whole: boolean
  /** Best word-boundary class over all occurrences: 2 both ends, 1 start only, 0 neither. */
  readonly boundary: number
  /** UTF-16 length of the folded text. */
  readonly length: number
}

function isWordChar(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false
  const code = text.codePointAt(index) as number
  // A low surrogate is the second half of a code point that starts one unit earlier.
  const start = code >= 0xDC00 && code <= 0xDFFF && index > 0 ? index - 1 : index
  return WORD_CHAR_RE.test(String.fromCodePoint(text.codePointAt(start) as number))
}

function boundaryClass(folded: string, at: number, term: string): number {
  const opensWord = isWordChar(term, 0) && isWordChar(folded, at - 1) ? 0 : 1
  if (opensWord === 0) return 0
  const lastStart = term.length - 1
  const closesWord = isWordChar(term, lastStart) && isWordChar(folded, at + term.length) ? 0 : 1
  return opensWord + closesWord
}

/**
 * Verify that every term occurs in a stored text and describe the match on its
 * folded form. Text whose every code point folds like its lowercase is described
 * on the native lowercase, which equals its fold; other text takes the full fold.
 * @param text - stored text.
 * @param terms - compiled query terms.
 * @param folder - folds text that the native lowercase does not.
 * @returns match facts, or `undefined` when some term is absent.
 */
export function matchText(text: string, terms: readonly QueryTerm[], folder: TextFolder): TextMatch | undefined {
  return describe(folder.foldsBeyondLowercase(text) ? folder.foldText(text) : text.toLowerCase(), terms)
}

function describe(folded: string, terms: readonly QueryTerm[]): TextMatch | undefined {
  let hits = 0
  let boundary = 0
  for (const { folded: term } of terms) {
    let at = folded.indexOf(term)
    if (at === -1) return undefined
    while (at !== -1) {
      hits += 1
      if (boundary < 2) boundary = Math.max(boundary, boundaryClass(folded, at, term))
      at = folded.indexOf(term, at + term.length)
    }
  }
  return { hits, whole: terms.length === 1 && folded === terms[0]?.folded, boundary, length: folded.length }
}

/**
 * Relevance of one verified match before the field weight: more occurrences,
 * whole-text and whole-word matches, and shorter texts rank higher.
 * @param match - verified match facts.
 * @returns a positive score.
 */
export function matchScore(match: TextMatch): number {
  const occurrences = 1 + Math.log(match.hits)
  const exactness = (match.whole ? 2 : 1) * (1 + match.boundary * 0.25)
  return occurrences * exactness / (1 + Math.log1p(match.length / 1000))
}

/**
 * Build an excerpt of at most `maxChars` code points around the first match,
 * with UTF-16 highlight intervals of every term occurrence inside it.
 * @param text - stored text.
 * @param terms - compiled query terms.
 * @param maxChars - excerpt bound in code points, at least 3.
 * @param folder - folds the text to locate matches.
 * @returns the excerpt and its highlight intervals.
 */
export function buildExcerpt(
  text: string,
  terms: readonly QueryTerm[],
  maxChars: number,
  folder: TextFolder,
): { snippet: string; highlights: SessionSearchHighlightSpan[] } {
  if (text === '') return { snippet: '', highlights: [] }
  const { folded, starts, ends } = folder.foldWithOffsets(text)
  const spans: SessionSearchHighlightSpan[] = []
  for (const { folded: term } of terms) {
    for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + term.length)) {
      spans.push({ start: starts[at] as number, end: ends[at + term.length - 1] as number })
    }
  }
  const all = mergeSpans(spans)
  const points = Array.from(text)
  if (points.length <= maxChars) return { snippet: text, highlights: all }

  const offsets: number[] = [0]
  for (const point of points) offsets.push((offsets[offsets.length - 1] as number) + point.length)
  const firstUnit = all[0]?.start ?? 0
  let matchPoint = 0
  while (matchPoint + 1 < points.length && (offsets[matchPoint + 1] as number) <= firstUnit) matchPoint += 1

  // Keep a third of the excerpt before the first match and mark each trimmed end with an
  // ellipsis; the ellipses count toward the bound.
  const total = points.length
  const fits = (start: number, end: number): boolean => end - start + (start > 0 ? 1 : 0) + (end < total ? 1 : 0) <= maxChars
  let startPoint = Math.max(0, matchPoint - Math.floor(maxChars / 3))
  let endPoint = Math.min(total, startPoint + maxChars)
  while (!fits(startPoint, endPoint)) endPoint -= 1
  if (endPoint === total) {
    startPoint = Math.max(0, total - maxChars)
    while (!fits(startPoint, total)) startPoint += 1
  }
  const prefix = startPoint > 0 ? '…' : ''
  const suffix = endPoint < total ? '…' : ''
  const from = offsets[startPoint] as number
  const to = offsets[endPoint] as number
  const core = text.slice(from, to)
  const snippet = `${prefix}${core}${suffix}`
  const shift = prefix.length - from
  const visible = all
    .filter(span => span.end > from && span.start < to)
    .map(span => ({ start: Math.max(from, span.start) + shift, end: Math.min(to, span.end) + shift }))
  return { snippet, highlights: mergeSpans(visible) }
}

/**
 * Order non-empty highlight spans and merge the ones that overlap or touch.
 * @param spans - spans within one text.
 * @returns ascending, non-overlapping spans.
 */
function mergeSpans(spans: readonly SessionSearchHighlightSpan[]): SessionSearchHighlightSpan[] {
  const merged: SessionSearchHighlightSpan[] = []
  for (const span of [...spans].sort((left, right) => left.start - right.start || left.end - right.end)) {
    const previous = merged.at(-1)
    if (previous !== undefined && span.start <= previous.end) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, span.end) }
    } else {
      merged.push(span)
    }
  }
  return merged
}
