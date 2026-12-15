/** Unit tests for BlockingQuestionTimeout lifecycle, observation, and permanent clearing. */
import { describe, expect, it, vi } from 'vitest'
import { BlockingQuestionTimeout } from '../src/blocking-timeout.ts'

describe('BlockingQuestionTimeout', () => {
  it('aborts immediately when constructed with an already-aborted parent signal', async () => {
    vi.useFakeTimers()
    try {
      const parent = new AbortController()
      parent.abort('parent gone')
      const timeout = new BlockingQuestionTimeout(5_000, parent.signal, new Error('expired'))
      expect(timeout.signal.aborted).toBe(true)
      expect(timeout.timedOut).toBe(false)
      expect(timeout.clear()).toBe(false)
      expect(await timeout.observe(new AbortController().signal)[Symbol.asyncIterator]().next())
        .toEqual({ done: true, value: undefined })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles repeated clear, aborted observer signal, and clearing between yield and await', async () => {
    vi.useFakeTimers()
    try {
      const timeout = new BlockingQuestionTimeout(5_000, undefined, new Error('expired'))

      // Already-aborted observer returns immediately without yielding.
      const aborted = new AbortController()
      aborted.abort()
      expect(await timeout.observe(aborted.signal)[Symbol.asyncIterator]().next())
        .toEqual({ done: true, value: undefined })

      // Observer aborted right after first yield exits cleanly without yielding cleared.
      const cancelAfterFirst = new AbortController()
      const firstStream = timeout.observe(cancelAfterFirst.signal)[Symbol.asyncIterator]()
      expect(await firstStream.next()).toEqual({ done: false, value: { cleared: false, remainingMs: 5_000 } })
      cancelAfterFirst.abort()
      expect(await firstStream.next()).toEqual({ done: true, value: undefined })

      // Clearing between first yield and next() yields { cleared: true } immediately without waiting.
      const clearBetween = timeout.observe(new AbortController().signal)[Symbol.asyncIterator]()
      expect(await clearBetween.next()).toEqual({ done: false, value: { cleared: false, remainingMs: 5_000 } })
      expect(timeout.clear()).toBe(true)
      expect(timeout.clear()).toBe(true)
      expect(await clearBetween.next()).toEqual({ done: false, value: { cleared: true } })
      expect(await clearBetween.next()).toEqual({ done: true, value: undefined })

      // Closing after clear aborts the signal and is idempotent.
      timeout.close('done')
      timeout.close('done again')
      expect(timeout.signal.aborted).toBe(true)
      expect(timeout.timedOut).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends a live observer without yielding cleared when the timeout closes before clear', async () => {
    vi.useFakeTimers()
    try {
      const timeout = new BlockingQuestionTimeout(5_000, undefined, new Error('expired'))
      const observer = timeout.observe(new AbortController().signal)[Symbol.asyncIterator]()
      expect(await observer.next()).toEqual({ done: false, value: { cleared: false, remainingMs: 5_000 } })

      const second = observer.next()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(timeout.timedOut).toBe(true)
      expect(await second).toEqual({ done: true, value: undefined })
    } finally {
      vi.useRealTimers()
    }
  })
})
