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

/** Occurrences recorded per term for run and proximity analysis; later occurrences are only counted. */
const TRACKED_OCCURRENCES = 64

/** Non-word code units allowed between two consecutive phrase terms, such as `: ` or ` - `. */
const PHRASE_GAP = 3

/** Exact-match facts of one stored text for a compiled query. */
export interface TextMatch {
  /** Non-overlapping occurrences of all terms together. */
  readonly hits: number
  /** Whether the whole folded text is the query: the only term, or every term in order separated by single spaces. */
  readonly whole: boolean
  /** Word-boundary class each term reaches at its best occurrence, in query order: 2 both ends, 1 start only, 0 neither. */
  readonly words: readonly number[]
  /** Folded code units of the longest run of consecutive query terms found in query order, at least the longest term. */
  readonly run: number
  /** Folded code units of the shortest stretch that holds every term. */
  readonly span: number
  /** Folded code units of all terms together. */
  readonly query: number
  /** UTF-16 length of the folded text. */
  readonly length: number
}

/** Where the best stretch of a match starts, with the facts that rank it. */
interface Analysis extends TextMatch {
  /** Folded offset of the longest run when it joins two or more terms, otherwise of the shortest covering stretch. */
  readonly focus: number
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
  return analyze(folder.foldsBeyondLowercase(text) ? folder.foldText(text) : text.toLowerCase(), terms)
}

/**
 * Find every term once, recording up to {@link TRACKED_OCCURRENCES} positions of each; derive per-term word
 * boundaries, the longest in-order run of adjacent terms, and the shortest stretch holding every term.
 */
function analyze(folded: string, terms: readonly QueryTerm[]): Analysis | undefined {
  let hits = 0
  const words: number[] = []
  const positions: number[][] = []
  for (const { folded: term } of terms) {
    let at = folded.indexOf(term)
    if (at === -1) return undefined
    let best = 0
    const found: number[] = []
    while (at !== -1) {
      hits += 1
      if (best < 2) best = Math.max(best, boundaryClass(folded, at, term))
      if (found.length < TRACKED_OCCURRENCES) found.push(at)
      at = folded.indexOf(term, at + term.length)
    }
    words.push(best)
    positions.push(found)
  }
  const lengths = terms.map(term => term.folded.length)
  const query = lengths.reduce((sum, length) => sum + length, 0)
  const longest = longestRun(folded, terms, positions)
  // One term covers itself; a run that joins every term is already the shortest stretch.
  let cover: { span: number; at: number }
  if (terms.length === 1) cover = { span: query, at: positions[0]?.[0] as number }
  else if (longest.terms === terms.length) cover = { span: longest.end - longest.at, at: longest.at }
  else cover = shortestCover(positions, lengths)
  return {
    hits,
    whole: folded === terms.map(term => term.folded).join(' '),
    words,
    run: Math.max(longest.run, ...lengths),
    span: cover.span,
    query,
    length: folded.length,
    focus: longest.terms >= 2 ? longest.at : cover.at,
  }
}

/** Offset where the next term may start after one ending at `end`, skipping at most {@link PHRASE_GAP} non-word units. */
function phraseNext(folded: string, end: number, next: string): number | undefined {
  for (let gap = 0; gap <= PHRASE_GAP; gap += 1) {
    if (gap > 0 && isWordChar(folded, end + gap - 1)) return undefined
    if (folded.startsWith(next, end + gap)) return end + gap
  }
  return undefined
}

/** The longest run found: its folded code units, term count, and folded start and end. */
interface Run {
  readonly run: number
  readonly terms: number
  readonly at: number
  readonly end: number
}

/** The longest chain of consecutive query terms, in query order, separated only by short non-word gaps. */
function longestRun(folded: string, terms: readonly QueryTerm[], positions: readonly number[][]): Run {
  let best: Run = { run: 0, terms: 0, at: 0, end: 0 }
  for (let first = 0; first + 1 < terms.length; first += 1) {
    for (const start of positions[first] as number[]) {
      let end = start + (terms[first] as QueryTerm).folded.length
      let count = 1
      let units = (terms[first] as QueryTerm).folded.length
      for (let next = first + 1; next < terms.length; next += 1) {
        const term = (terms[next] as QueryTerm).folded
        const at = phraseNext(folded, end, term)
        if (at === undefined) break
        end = at + term.length
        count += 1
        units += term.length
      }
      if (count >= 2 && units > best.run) best = { run: units, terms: count, at: start, end }
      if (best.terms === terms.length) return best
    }
  }
  return best
}

/**
 * The shortest stretch holding one tracked occurrence of every term, by one sliding window over all occurrences
 * in text order. Its end is measured from the window's first and last occurrences, so each window step costs constant time.
 */
function shortestCover(positions: readonly number[][], lengths: readonly number[]): { span: number; at: number } {
  const all: Array<{ at: number; term: number }> = []
  positions.forEach((found, term) => { for (const at of found) all.push({ at, term }) })
  all.sort((left, right) => left.at - right.at)
  const inWindow = new Array<number>(positions.length).fill(0)
  let covered = 0
  let left = 0
  let best = { span: Number.POSITIVE_INFINITY, at: 0 }
  for (const entry of all) {
    if (inWindow[entry.term] === 0) covered += 1
    inWindow[entry.term] = (inWindow[entry.term] as number) + 1
    while (covered === positions.length) {
      const first = all[left] as { at: number; term: number }
      // The window ends with the later end of its first and last occurrences; a longer term in between may end later.
      const end = Math.max(entry.at + (lengths[entry.term] as number), first.at + (lengths[first.term] as number))
      if (end - first.at < best.span) best = { span: end - first.at, at: first.at }
      inWindow[first.term] = (inWindow[first.term] as number) - 1
      if (inWindow[first.term] === 0) covered -= 1
      left += 1
    }
  }
  return best
}

/**
 * Relevance of one verified match before the field weight. Matches whose terms appear together in query
 * order rank highest, by the share of the query the longest consecutive run covers; then terms that stand
 * as whole words; then terms close together. More occurrences raise a score slowly, and longer texts lower
 * it, less so when the match is a complete phrase.
 * @param match - verified match facts.
 * @returns a positive score.
 */
export function matchScore(match: TextMatch): number {
  const occurrences = 1 + Math.log(match.hits)
  const words = match.words.reduce((sum, word) => sum + word, 0) / match.words.length
  const phrase = match.run / match.query
  const near = Math.min(1, match.query / match.span)
  const cohesion = 1 + 2 * phrase * phrase + 0.5 * near
  // Whole words weigh up to four times a match inside longer words, which outweighs any field weight ratio.
  const exactness = (match.whole ? 2 : 1) * (1 + 1.5 * words)
  return occurrences * exactness * cohesion / (1 + Math.log1p(match.length / 1000) * (1 - 0.5 * phrase))
}

/**
 * Build an excerpt of at most `maxChars` code points around the best stretch of a match: its longest run of
 * consecutive terms, otherwise the shortest stretch holding every term. Up to a quarter of the excerpt
 * precedes that stretch, so an earlier stray occurrence cannot push it out of view. Every term occurrence
 * inside the excerpt is highlighted with a UTF-16 interval.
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
  const focus = analyze(folded, terms)?.focus
  const focusUnit = focus === undefined ? all[0]?.start ?? 0 : starts[focus] as number
  let matchPoint = 0
  while (matchPoint + 1 < points.length && (offsets[matchPoint + 1] as number) <= focusUnit) matchPoint += 1

  // Mark each trimmed end with an ellipsis; the ellipses count toward the bound.
  const total = points.length
  const fits = (start: number, end: number): boolean => end - start + (start > 0 ? 1 : 0) + (end < total ? 1 : 0) <= maxChars
  let startPoint = Math.max(0, matchPoint - Math.floor(maxChars / 4))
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
