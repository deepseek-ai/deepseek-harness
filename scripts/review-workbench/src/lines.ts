/** Shared coordinate mapping for the compiler, the embedded preview and the offline viewer. */
import type { Hunk } from './types.ts'

/**
 * Number both sides of a Git hunk without counting missing-newline markers.
 * @param hunk - Raw patch data.
 * @returns One display row per line, with zero on an absent side.
 */
export function lineRows(hunk: Hunk) {
  let base = hunk.oldStart
  let head = hunk.newStart
  return hunk.lines.map((line) => {
    const op = line.charAt(0)
    const old = op === '-' || op === ' '
    const next = op === '+' || op === ' '
    return { base: old ? base++ : 0, head: next ? head++ : 0, op, text: line.slice(1) }
  })
}
