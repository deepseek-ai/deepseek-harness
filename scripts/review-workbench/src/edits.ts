/** Exact repeated changes and recurring substitutions retain the original file and line locations. */
import { createHash } from 'node:crypto'
import { diffArrays } from 'diff'
import { changedLines } from './git.ts'
import { sourceRole } from './paths.ts'
import type { Notice, Patch, Replacement } from './types.ts'

type Line = { text: string; line: number }
function* runs(file: Patch) {
  for (const hunk of file.hunks) {
    let base: Line[] = [],
      head: Line[] = []
    const rows = changedLines(hunk)
    for (const l of hunk.lines) {
      if (l.startsWith(' ')) {
        if (base.length + head.length) yield { base, head }
        base = []
        head = []
      } else if (l.startsWith('+') || l.startsWith('-')) {
        const row = rows.next().value
        if (row) (row.side === 'head' ? head : base).push(row)
      }
    }
    if (base.length + head.length) yield { base, head }
  }
}

/**
 * Match edits within a role, retaining operation, file metadata and line boundaries.
 * A rename, type change or missing-newline marker needs its own review context.
 * @param files - Patches in report order.
 * @returns Groups with multiple occurrences.
 */
export function repeatedPatches(files: Patch[]) {
  const clusters = new Map<string, number[]>()
  files.forEach((file, index) => {
    if (!file.hunks.length || file.binary || file.status === 'R' || file.status === 'T') return
    if (file.hunks.some(h => h.lines.some(line => line.startsWith('\\')))) return
    const hash = createHash('sha256').update(JSON.stringify([file.role, file.status, file.metadata, file.svg]))
    for (const { base, head } of runs(file)) {
      hash.update(JSON.stringify([base.map(r => r.text), head.map(r => r.text)]))
    }
    const key = hash.digest('hex')
    const ids = clusters.get(key) ?? []
    ids.push(index)
    clusters.set(key, ids)
  })
  return [...clusters.values()].filter(ids => ids.length > 1).sort((a, b) => b.length - a.length)
}

const identifier = String.raw`[$_\p{ID_Start}][$\p{ID_Continue}]*`
const member = identifier + String.raw`(?:(?:\?\.|\.)${identifier})*`
const tokenPattern = new RegExp(member + String.raw`|\d+(?:\.\d+)?|[^\s]`, 'gu')
const isMember = new RegExp('^' + member + '$', 'u')
function tokens(s: string) {
  return Array.from(s.matchAll(tokenPattern), m => ({
    text: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }))
}

/**
 * Retain the shared member nearest the edit. In ctx.fs.read → files.fs.read
 * the repeated substitution is ctx.fs → files.fs, independent of the operation.
 */
function contextPair(a: string, b: string): [string, string] {
  if (!isMember.test(a) || !isMember.test(b)) return [a, b]
  const left = a.split(/(\?\.|\.)/)
  const right = b.split(/(\?\.|\.)/)
  let common = 0
  while (common < Math.min(left.length, right.length) && left.at(-common - 1) === right.at(-common - 1))
    common++
  const drop = 2 * Math.floor((common - 1) / 2)
  if (drop <= 0) return [a, b]
  const trim = (v: string[]) => v.slice(0, -drop).join('')
  return [trim(left), trim(right)]
}

/**
 * Compare lexical replacements while retaining shared member names.
 * @param before - Original value.
 * @param after - Revised value.
 * @returns Distinct replacement pairs on this line.
 */
export function substitutions(before: string, after: string) {
  return compareTokens(before, after) ?? []
}
function compareTokens(before: string, after: string) {
  const a = tokens(before),
    b = tokens(after)
  const parts = diffArrays(a, b, { comparator: (x, y) => x.text === y.text, maxEditLength: 256 })
  const results = new Map<string, [string, string]>()
  if (!parts) return undefined
  for (let j = 1; j < parts.length; j++) {
    const prev = parts[j - 1],
      cur = parts[j]
    if (!prev?.removed || !cur?.added) continue
    const firstOld = prev.value[0], lastOld = prev.value.at(-1)
    const firstNew = cur.value[0], lastNew = cur.value.at(-1)
    if (!firstOld || !lastOld || !firstNew || !lastNew) continue
    const x = before.slice(firstOld.start, lastOld.end)
    const y = after.slice(firstNew.start, lastNew.end)
    if (!/[\p{L}\p{N}_$]/u.test(x) || !/[\p{L}\p{N}_$]/u.test(y)) continue
    const pair = contextPair(x, y)
    results.set(JSON.stringify(pair), pair)
  }
  return [...results.values()]
}

/**
 * Locate substitutions on multiple paired lines.
 * @param files - Patches in report order.
 * @param notices - Receives any skipped line count when supplied.
 * @returns Replacements sorted by frequency.
 */
export function recurring(files: Patch[], notices: Notice[] = []) {
  let skipped = 0
  const pairs = new Map<string, Replacement>()
  files.forEach((f, file) => {
    if (!sourceRole(f.role) || f.binary) return
    for (const { base, head } of runs(f)) {
      if (!base.length || base.length !== head.length) continue
      for (let j = 0; j < base.length; j++) {
        const l = base[j],
          r = head[j]
        if (!l || !r) continue
        const small = l.text.length + r.text.length <= 4096
        const edits = small ? compareTokens(l.text, r.text) : undefined
        if (!edits) {
          skipped++
          continue
        }
        for (const [before, after] of edits) {
          const key = JSON.stringify([before, after])
          const item = pairs.get(key) ?? { before, after, occurrences: [] }
          item.occurrences.push({ file, oldLine: l.line, newLine: r.line })
          pairs.set(key, item)
        }
      }
    }
  })
  if (skipped) notices.push({ scope: 'replace', message: `Skipped ${skipped} line pairs over 4096 characters or 256 edits.` })
  return [...pairs.values()]
    .filter(item => item.occurrences.length > 1)
    .sort((a, b) => b.occurrences.length - a.occurrences.length)
}
