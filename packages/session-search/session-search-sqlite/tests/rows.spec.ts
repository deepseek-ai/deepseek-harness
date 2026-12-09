/** Checked reads of SQLite rows. @module */
import { describe, expect, it } from 'vitest'
import { readOne, readRow, readRows } from '../src/rows.ts'

describe('row checks', () => {
  it('reads well-typed columns', () => {
    const bytes = new Uint8Array([1])
    expect(readRow({ a: 1, b: 1.5, c: 'x', d: null, e: bytes, f: 'p' }, { a: 'int', b: 'real', c: 'text', d: 'text?', e: 'payload', f: 'payload' }))
      .toEqual({ a: 1, b: 1.5, c: 'x', d: null, e: bytes, f: 'p' })
    expect(readRow({ a: null, b: 3 }, { a: 'int?', b: 'int?' })).toEqual({ a: null, b: 3 })
    expect(readRow(undefined, { a: 'int' })).toBeUndefined()
    expect(readRows([{ a: 2 }], { a: 'int' })).toEqual([{ a: 2 }])
  })

  it.each([
    [{ a: 1.5 }, 'int'],
    [{ a: 'x' }, 'int?'],
    [{ a: Number.NaN }, 'real'],
    [{ a: 1 }, 'text'],
    [{ a: 1 }, 'text?'],
    [{ a: null }, 'payload'],
  ] as const)('rejects %o read as %s', (row, kind) => {
    expect(() => readRow(row, { a: kind })).toThrow(expect.objectContaining({ code: 'SESSION_SEARCH_INDEX_FAILED' }))
  })

  it('rejects a missing required row', () => {
    expect(() => readOne(undefined, { a: 'int' })).toThrow(expect.objectContaining({ code: 'SESSION_SEARCH_INDEX_FAILED' }))
  })
})
