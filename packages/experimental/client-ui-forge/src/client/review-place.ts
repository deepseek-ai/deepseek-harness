/**
 * Where a comment saved in this browser shows after the code it was written on changed: under its own lines while they
 * still read the same, wherever they moved, and otherwise at the place those lines had in the code around them.
 */

import type { ForgeDiffFile, ForgeDiffHunk } from '../types.ts'
import { drawn, hunkRows } from './diff-rows.ts'
import type { FileSides } from './highlight-context.ts'
import type { ReviewThread } from './review-queue.ts'
import { selectReviewLines, type ReviewComment } from './review.ts'

/** Where a saved comment shows in the current diff of its file. */
export interface ReviewPlacement {
  /** Line of the comment's side whose row the comment follows; the diff may no longer draw it. */
  readonly line: number
  /** Whether a commented line no longer reads as it did when the comment was written. */
  readonly outdated: boolean
}

/** One saved comment with its place. */
export interface PlacedReview {
  readonly thread: ReviewThread
  readonly place: ReviewPlacement
}

/** A line of one side with its number. */
interface NumberedLine {
  readonly line: number
  readonly text: string
}

/** Lines kept before and after a comment's own lines for finding them again; a longer hunk is cut to these. */
const NEIGHBOR_LINES = 50

/** Most line pairs one alignment compares; a longer file is cut to the lines around the comment's earlier place. */
const MAX_COMPARISONS = 2_000_000

/** The lines of the comment's side that its saved hunk holds, cut to the comment's own lines and their neighbors. */
function keptLines(comment: ReviewComment): NumberedLine[] {
  const [header = '', ...lines] = comment.hunk.split('\n')
  const numbers = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(header)
  if (numbers === null) return []
  // A side the hunk holds no line of names the line before the hunk, as `selectReviewLines` wrote it; no row reads it.
  const hunk: ForgeDiffHunk = {
    oldStart: Number(numbers[1]), oldLines: Number(numbers[2]), newStart: Number(numbers[3]), newLines: Number(numbers[4]), lines,
  }
  return sideLines(hunkRows(hunk), comment.side)
    .filter(item => item.line >= comment.startLine - NEIGHBOR_LINES && item.line <= comment.endLine + NEIGHBOR_LINES)
}

/** The numbered lines one side of some rows holds. */
function sideLines(rows: ReturnType<typeof hunkRows>, side: 'L' | 'R'): NumberedLine[] {
  const lines: NumberedLine[] = []
  for (const row of rows) {
    const line = side === 'L' ? row.old : row.new
    if (line !== null) lines.push({ line, text: row.text })
  }
  return lines
}

/**
 * The lines of one side as the file has them now: every line once the file's text was read, else the lines its hunks
 * hold. A long list is cut to the lines around `near`, so one alignment stays within {@link MAX_COMPARISONS}.
 */
function currentLines(file: ForgeDiffFile, sides: FileSides | undefined, side: 'L' | 'R', near: number, kept: number): NumberedLine[] {
  let all: NumberedLine[]
  if (sides === undefined) all = sideLines(file.hunks.flatMap(hunkRows), side)
  else all = (side === 'L' ? sides.old : sides.new).map((text, at) => ({ line: at + 1, text: drawn(text) }))
  if (all.length * kept <= MAX_COMPARISONS) return all
  const reach = Math.floor(MAX_COMPARISONS / kept / 2)
  return all.filter(item => Math.abs(item.line - near) <= reach)
}

/** In-bounds typed-array read: the surrounding loops own the index bound. */
function cell(values: Uint32Array, index: number): number {
  return values[index] as number
}

/**
 * Align the kept lines with the current ones as a longest common subsequence.
 * @returns the current line number of each kept line the alignment matched.
 */
function align(kept: readonly NumberedLine[], current: readonly NumberedLine[]): Map<number, number> {
  const width = current.length + 1
  // Row `i`, column `j`: the most lines kept[i..] and current[j..] have in common, in order.
  const common = new Uint32Array((kept.length + 1) * width)
  for (let i = kept.length - 1; i >= 0; i--) {
    for (let j = current.length - 1; j >= 0; j--) {
      if (kept[i]?.text === current[j]?.text) common[i * width + j] = cell(common, (i + 1) * width + j + 1) + 1
      else common[i * width + j] = Math.max(cell(common, (i + 1) * width + j), cell(common, i * width + j + 1))
    }
  }
  const matched = new Map<number, number>()
  let i = 0
  let j = 0
  while (i < kept.length && j < current.length) {
    const from = kept[i]
    const to = current[j]
    /* v8 ignore next -- both indexes are within their lists */
    if (from === undefined || to === undefined) break
    if (from.text === to.text && cell(common, i * width + j) === cell(common, (i + 1) * width + j + 1) + 1) {
      matched.set(from.line, to.line)
      i++
      j++
    } else if (cell(common, (i + 1) * width + j) >= cell(common, i * width + j + 1)) i++
    else j++
  }
  return matched
}

/** The current number of the comment's last line when each of its lines was matched, one after the other; else undefined. */
function followed(comment: ReviewComment, matched: ReadonlyMap<number, number>): number | undefined {
  const first = matched.get(comment.startLine)
  if (first === undefined) return undefined
  for (let line = comment.startLine + 1; line <= comment.endLine; line++) {
    if (matched.get(line) !== first + line - comment.startLine) return undefined
  }
  return first + comment.endLine - comment.startLine
}

/**
 * Find where a saved comment shows in the current diff of its file. A comment whose lines all read as written follows
 * them to their current numbers. Otherwise it is outdated and takes the place its lines had: the last current line
 * before the next line of its saved hunk that is still there, else the nearest such line before it, else its own
 * earlier number.
 * @param comment - the saved comment with the hunk it was written on.
 * @param file - the file's current diff.
 * @param sides - every line of both sides once the file's text was read; without it only the hunks' lines are known,
 * so a commented line that is now unchanged and outside every hunk counts as outdated.
 * @returns the line to show the comment under and whether it is outdated.
 */
export function placeReview(comment: ReviewComment, file: ForgeDiffFile, sides: FileSides | undefined): ReviewPlacement {
  if (selectReviewLines(file, comment.side, comment.startLine, comment.endLine)?.hunk === comment.hunk) {
    return { line: comment.endLine, outdated: false }
  }
  const kept = keptLines(comment)
  const matched = align(kept, currentLines(file, sides, comment.side, comment.endLine, kept.length))
  const moved = followed(comment, matched)
  if (moved !== undefined) return { line: moved, outdated: false }
  for (const item of kept) {
    const next = matched.get(item.line)
    if (item.line > comment.endLine && next !== undefined) return { line: Math.max(1, next - 1), outdated: true }
  }
  for (const item of kept.toReversed()) {
    const previous = matched.get(item.line)
    if (item.line < comment.startLine && previous !== undefined) return { line: previous, outdated: true }
  }
  return { line: comment.endLine, outdated: true }
}

/**
 * Place the saved comments of one file.
 * @param threads - the file's saved comments in stored order.
 * @param file - the file's current diff.
 * @param sides - every line of both sides once the file's text was read.
 * @returns each comment with its place, by the line it follows, then by the line it was written on, then in stored order.
 */
export function placeReviews(threads: readonly ReviewThread[], file: ForgeDiffFile, sides: FileSides | undefined): PlacedReview[] {
  return threads.map(thread => ({ thread, place: placeReview(thread.selection.comment, file, sides) }))
    .sort((a, b) => a.place.line - b.place.line || a.thread.selection.comment.endLine - b.thread.selection.comment.endLine)
}
