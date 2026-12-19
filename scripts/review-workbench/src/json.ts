/** JSON comparison helpers shared by tool and persisted type views. */
import { isDeepStrictEqual } from 'node:util'
import type { SchemaField } from './types.ts'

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
export function field(path: string, label: string, before: unknown, after: unknown): SchemaField {
  return { path, label, before: summarize(before), after: summarize(after) }
}
export function distinct(a: unknown, b: unknown) {
  return !isDeepStrictEqual(a, b)
}
export function own(x: Dict, key: string) {
  return Object.hasOwn(x, key) ? x[key] : undefined
}
