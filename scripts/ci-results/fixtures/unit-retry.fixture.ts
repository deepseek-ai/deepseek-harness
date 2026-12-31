import { expect, it } from 'vitest'

let calls = 0
it('recovers', () => { expect(++calls).toBe(2) })
it('fails twice', () => { expect(1).toBe(2) })
it('opts out', { retry: 0 }, () => { expect(1).toBe(2) })

let negativeRuns = 0
it.fails('expects failure only on the first call', () => { expect(++negativeRuns).toBe(2) })
it('skips initially', ({ skip }) => { skip() })
it('fails then skips', ({ skip, task }) => {
  skip(Boolean(task.result?.retryCount))
  expect(1).toBe(2)
})
it('uses two explicit retries', { retry: 2 }, ({ task }) => { expect(task.result?.retryCount).toBe(2) })
it('fails then skips with a cleanup error', ({ skip, task, onTestFinished }) => {
  if (task.result?.retryCount) {
    onTestFinished(() => { throw new Error('cleanup error') })
    skip()
  }
  expect(1).toBe(2)
})
