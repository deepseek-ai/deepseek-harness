/** JSON comparison helpers shared by tool and persisted type views. */
import { isDeepStrictEqual } from 'node:util'
import type { Difference, SchemaField } from './types.ts'

export type Dict = Record<string, unknown>
export function record(x: unknown): x is Dict {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
}
export function object(x: unknown): Dict {
  if (!record(x)) throw new Error('Expected an object')
  return x
}
export function strings(x: unknown): string[] {
  if (!Array.isArray(x) || !x.every(s => typeof s === 'string')) throw new Error('Expected a string list')
  return x
}
export function keys(a: Dict, b: Dict) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
}
export function summarize(x: unknown) {
  if (x === undefined) return undefined
  return typeof x === 'string' ? x : JSON.stringify(x)
}
/**
 * Preserve the present side of each comparison, including empty values.
 * @param before - Original text, absent for additions.
 * @param after - Revised text, absent for deletions.
 * @returns A pair with at least one side.
 */
export function difference(before: string | undefined, after: string | undefined): Difference {
  if (before !== undefined) return { before, after }
  if (after !== undefined) return { before, after }
  throw new Error('A reported change has neither an original nor a revised value.')
}

/** Format a structural difference whose sides are already display values. */
export function field(path: string, label: string, before: unknown, after: unknown): SchemaField {
  return { path, label, kind: 'structure', ...difference(summarize(before), summarize(after)) }
}

const labels = { constraint: 'Constraint', metadata: 'Metadata', description: 'Description', structure: 'Schema' }

/** Preserve JSON scalar types, even when a string spells a number, boolean or null. */
export function jsonField(path: string, kind: SchemaField['kind'], before: unknown, after: unknown): SchemaField {
  return { path, kind, label: labels[kind], ...difference(JSON.stringify(before), JSON.stringify(after)) }
}
export function distinct(a: unknown, b: unknown) {
  return !isDeepStrictEqual(a, b)
}
export function own(x: Dict, key: string) {
  return Object.hasOwn(x, key) ? x[key] : undefined
}
