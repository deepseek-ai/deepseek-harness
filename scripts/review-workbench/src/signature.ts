/** Format only the displayed signatures. Patch coordinates always come from the original syntax tree. */
import { diffArrays, diffWordsWithSpace } from 'diff'
import { format } from 'prettier'
import { difference } from './json.ts'
import type { Declaration, Report, SignatureRun } from './types.ts'

const options = {
  parser: 'typescript',
  printWidth: 84,
  singleQuote: true,
  semi: false,
  objectWrap: 'collapse',
} as const

/**
 * Format a display copy without changing the original patch.
 * @param value - Source text to format.
 * @param form - Syntactic context for the fragment.
 * @returns Indented TypeScript or the original fragment if incomplete.
 */
export async function formatSignature(value: string, form: Declaration['form']): Promise<string> {
  // Members and variable bindings are fragments. Supply the context needed to parse them.
  const member = form === 'member'
  let prefix = ''
  let suffix = ''
  if (member) {
    prefix = 'declare class Signature {\n'
    suffix = '\n}'
  } else if (form === 'binding') prefix = 'declare const '
  else if (form === 'header') suffix = ' {}'
  let result: string
  try {
    result = (await format(prefix + value + suffix, options)).trimEnd()
  } catch (error) {
    // Incomplete or syntactically invalid source can still have a useful TypeScript printer result.
    if (error instanceof SyntaxError) return value
    throw error
  }
  if (member)
    return result
      .split('\n')
      .slice(1, -1)
      .map(line => line.replace(/^  /, ''))
      .join('\n')
  if (form === 'header') return result.replace(/ \{\}$/, '')
  return result.slice(prefix.length)
}

// Keep only the alignment in the HTML payload. Both views already have the formatted text.
function signatureRuns(before: string, after: string): SignatureRun[] | undefined {
  const parts = diffArrays(before.split('\n'), after.split('\n'), { maxEditLength: 256 })
  if (!parts) return undefined
  const runs: SignatureRun[] = parts.map(({ added, removed, count }) => {
    if (removed) return { op: 'remove', count }
    if (added) return { op: 'add', count }
    return { op: 'same', count }
  })
  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1]
    const next = parts[i]
    if (!prev?.removed || !next?.added || prev.count !== 1 || next.count !== 1) continue
    const a = prev.value[0]
    const b = next.value[0]
    if (!a || !b || a.length + b.length > 4096) continue
    const words = diffWordsWithSpace(a, b, { maxEditLength: 256 })
    if (!words) continue
    for (const [index, op] of [[i - 1, 'remove'], [i, 'add']] as const) {
      const skip = op === 'remove' ? 'added' : 'removed'
      const marks: [number, number][] = []
      let offset = 0
      for (const word of words) {
        if (word[skip]) continue
        const end = offset + word.value.length
        if (word.added || word.removed) marks.push([offset, end])
        offset = end
      }
      runs[index] = { op, count: 1, marks }
    }
  }
  return runs
}

/**
 * Drop formatting-only differences after rendering each signature.
 * @param report - Unformatted report.
 * @returns A copy retaining original line numbers.
 */
export async function formatDeclarations(report: Report): Promise<Report> {
  const declarations: Declaration[] = []
  for (const r of report.declarations) {
    const before = r.before === undefined ? undefined : await formatSignature(r.before, r.form)
    const after = r.after === undefined ? undefined : await formatSignature(r.after, r.form)
    if (before === after) continue
    const runs = before !== undefined && after !== undefined ? signatureRuns(before, after) : undefined
    declarations.push({ ...r, ...difference(before, after), signatureRuns: runs })
  }
  return { ...report, declarations }
}
