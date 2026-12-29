import { beforeEach, describe, expect, it } from 'vitest'

it.each([{ recover: true, attempts: 0 }, { recover: false, attempts: 0 }])('same name', { retry: 2 }, (row) => {
  row.attempts++
  if (row.attempts === 1) {
    if (row.recover) throw new TypeError('private first error')
    expect(['private actual']).toEqual(['private expected'])
  }
  if (!row.recover || row.attempts === 2) throw new RangeError('private later error')
})

it('unrecognized error', { retry: 1 }, () => {
  const error = new Error('private message')
  error.name = 'private error type'
  error.stack = 'Error: private stack\n    at /private/unloaded.ts:10:2'
  throw error
})

it.fails('expected failure', { retry: 1 }, () => { throw new Error('private cause') })
it.fails('unexpected pass', { retry: 1 }, ({ task }) => {
  if (task.result?.retryCount === 0) throw new Error('private cause')
})
it('no retry needed', { retry: 1 }, () => {})

// Each attempt ends only when Vitest cancels it, independent of machine speed.
it('test timeout', { retry: 1, timeout: 10 }, () => new Promise<void>(() => {}))
describe('setup', () => {
  beforeEach(() => new Promise<void>(() => {}), 10)
  it('hook timeout', { retry: 1 }, () => {})
})

it('different matcher', { retry: 1 }, () => {
  expect(1).toBeGreaterThan(2)
})
it('invalid position', { retry: 1 }, () => {
  throw Object.assign(new Error('private stack'), { stacks: [{ file: import.meta.filename, line: 2 ** 31, column: 1 }] })
})
