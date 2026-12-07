/** Where a saved comment shows after its code changed: under its moved lines, or at the place they had. */
import { expect, it } from 'vitest'
import { placeReview, placeReviews } from '../src/client/review-place.ts'
import { selectReviewLines, type ReviewComment } from '../src/client/review.ts'
import type { ReviewThread } from '../src/client/review-queue.ts'
import type { ForgeDiffFile, ForgeDiffHunk } from '../src/types.ts'

const file = (...hunks: ForgeDiffHunk[]): ForgeDiffFile => ({
  path: 'a.ts', previousPath: null, status: 'modified', binary: false, oversized: false, untracked: false, submodule: false,
  layer: 'implementation', digest: 'digest', additions: 1, deletions: 1, hunks,
})
/** A hunk that starts at the same number on both sides. */
const hunk = (start: number, lines: string[]): ForgeDiffHunk => ({
  oldStart: start, oldLines: lines.filter(line => !line.startsWith('+')).length,
  newStart: start, newLines: lines.filter(line => !line.startsWith('-')).length, lines,
})
const written = (on: ForgeDiffFile, side: 'L' | 'R', from: number, to = from): ReviewComment => {
  const comment = selectReviewLines(on, side, from, to)
  if (comment === undefined) throw new Error('the fixture holds the commented lines')
  return comment
}

const before = file(hunk(1, [' one', ' two', '-old', '+new', '+added', ' three', ' four']))

it('keeps a comment on its line while the hunk reads as written', () => {
  expect(placeReview(written(before, 'R', 4), before, undefined)).toEqual({ line: 4, outdated: false })
})

it('follows lines that read the same to their new numbers on either side', () => {
  const shifted = file(hunk(1, ['+inserted', ' one', ' two', '-old', '+new', '+added', ' three', ' four']))
  expect(placeReview(written(before, 'R', 4), shifted, undefined)).toEqual({ line: 5, outdated: false })
  expect(placeReview(written(before, 'R', 3, 4), shifted, undefined)).toEqual({ line: 5, outdated: false })
  // The old side numbers its own lines: a line deleted above moves the old line up by one.
  const cut = file({ oldStart: 2, oldLines: 4, newStart: 2, newLines: 5, lines: [' two', '-old', '+new', '+added', ' three', ' four'] })
  expect(placeReview(written(before, 'L', 3), cut, undefined)).toEqual({ line: 3, outdated: false })
  const removed = file(hunk(1, ['-zero', ' one', ' two', '-old', '+new', '+added', ' three', ' four']))
  expect(placeReview(written(before, 'L', 3), removed, undefined)).toEqual({ line: 4, outdated: false })
})

it('marks a comment outdated once one of its lines reads differently and keeps it at the place of those lines', () => {
  // Rewritten in place: the comment follows the line that replaced it.
  const rewritten = file(hunk(1, [' one', ' two', '-old', '+renamed', '+added', ' three', ' four']))
  expect(placeReview(written(before, 'R', 3), rewritten, undefined)).toEqual({ line: 3, outdated: true })
  // One line of a range rewritten: the range no longer reads as written.
  expect(placeReview(written(before, 'R', 3, 4), rewritten, undefined)).toEqual({ line: 4, outdated: true })
  // Deleted: the comment follows the line before the next line that is still there.
  const deleted = file(hunk(1, [' one', ' two', '-old', '+added', ' three', ' four']))
  expect(placeReview(written(before, 'R', 3), deleted, undefined)).toEqual({ line: 2, outdated: true })
  // Lines of a range that are all still there but no longer consecutive.
  const parted = file(hunk(1, [' one', ' two', '-old', '+new', '+between', '+added', ' three', ' four']))
  expect(placeReview(written(before, 'R', 3, 4), parted, undefined)).toEqual({ line: 5, outdated: true })
})

it('falls back to the nearest line before the comment, then to its earlier number', () => {
  // Nothing after the commented line is left, so the last line before it that is still there holds the comment.
  const tail = file(hunk(1, [' one', ' two', '+other']))
  expect(placeReview(written(before, 'R', 5), tail, undefined)).toEqual({ line: 2, outdated: true })
  // The first line of the file was deleted: the comment stays on line 1 rather than before it.
  const top = file(hunk(1, ['-first', ' second']))
  const beheaded = file({ oldStart: 1, oldLines: 2, newStart: 1, newLines: 1, lines: ['-first', '-gone', '+second'] })
  expect(placeReview(written(top, 'L', 1), file(hunk(1, [' second'])), undefined)).toEqual({ line: 1, outdated: true })
  expect(placeReview(written(top, 'L', 1), beheaded, undefined)).toEqual({ line: 1, outdated: false })
  // No line of the saved hunk is left, a hunk that is not in the saved form included.
  const other = file(hunk(1, ['+x', '+y']))
  expect(placeReview(written(before, 'R', 4), other, undefined)).toEqual({ line: 4, outdated: true })
  expect(placeReview({ ...written(before, 'R', 4), hunk: 'not a hunk' }, before, undefined)).toEqual({ line: 4, outdated: true })
  expect(placeReview(written(before, 'R', 4), file(), undefined)).toEqual({ line: 4, outdated: true })
})

it('reads the whole file once its text is known, so a line outside every hunk is still followed', () => {
  const reverted = file(hunk(9, ['-x', '+y']))
  const sides = { new: ['zero\r', 'one', 'two', 'new', 'added', 'three'], old: ['zero', 'one', 'two', 'old', 'three'] }
  // Without the text the hunks hold none of the saved lines.
  expect(placeReview(written(before, 'R', 3), reverted, undefined)).toEqual({ line: 3, outdated: true })
  expect(placeReview(written(before, 'R', 3), reverted, sides)).toEqual({ line: 4, outdated: false })
  expect(placeReview(written(before, 'L', 3), reverted, sides)).toEqual({ line: 4, outdated: false })
})

it('compares only the lines near the comment in a long hunk and near its earlier place in a long file', () => {
  const long = file(hunk(1, [...Array.from({ length: 80 }, (_, at) => ` line ${at + 1}`), '-old', '+new']))
  const comment = written(long, 'R', 5)
  // Line 80 is past the neighbors the comment keeps, so it alone cannot place the comment.
  expect(placeReview(comment, file(hunk(1, ['+line 80'])), undefined)).toEqual({ line: 5, outdated: true })
  expect(placeReview(comment, file(hunk(1, ['+top', '+line 5', '+line 6'])), undefined)).toEqual({ line: 2, outdated: false })
  // In a file too long to compare whole, a copy of the line far from its earlier place is not looked at.
  const far = Array.from({ length: 60_000 }, (_, at) => `filler ${at}`)
  far[59_000] = 'line 5'
  expect(placeReview(comment, file(), { new: far, old: far })).toEqual({ line: 5, outdated: true })
  far[40] = 'line 5'
  expect(placeReview(comment, file(), { new: far, old: far })).toEqual({ line: 41, outdated: false })
})

it('orders the comments of a file by the line each follows, then by the line each was written on', () => {
  const shifted = file(hunk(1, ['+inserted', ' one', ' two', '-old', '+added', ' three', ' four']))
  const thread = (key: number, from: number): ReviewThread =>
    ({ key, kind: 'agent', selection: { source: { kind: 'local', scope: 'branch', base: null, baseRef: null, commits: null }, comment: written(before, 'R', from) } })
  // Line 3 was deleted, so its comment follows line 3 of the new file, as the comment of line 2 does after the shift.
  const placed = placeReviews([thread(1, 5), thread(2, 3), thread(3, 2), thread(4, 1)], shifted, undefined)
  expect(placed.map(item => [item.thread.key, item.place.line, item.place.outdated]))
    .toEqual([[4, 2, false], [3, 3, false], [2, 3, true], [1, 5, false]])
})
