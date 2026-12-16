import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestionDeadline } from '../src/question-deadline.ts'

describe('blocking question deadline', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('keeps the original deadline across observer cancellation and reconnect', async () => {
    const expired = new Error('expired')
    const deadline = new QuestionDeadline(1000, expired)
    const client = new AbortController()
    const stream = deadline.watch(client.signal)
    expect((await stream.next()).value).toEqual({ remainingMs: 1000 })
    const end = stream.next()
    client.abort()
    expect((await end).done).toBe(true)
    expect((await deadline.watch(client.signal).next()).done).toBe(true)
    vi.advanceTimersByTime(250)
    const next = deadline.watch(new AbortController().signal)
    expect((await next.next()).value).toEqual({ remainingMs: 750 })
    const closed = next.next()
    vi.advanceTimersByTime(750)
    expect((await closed).done).toBe(true)
    expect(deadline.signal.reason).toBe(expired)
    expect(deadline.hold()).toBe(false)
  })

  it('retains a hold between stream pulls and after reconnect', async () => {
    const deadline = new QuestionDeadline(1000, new Error('expired'))
    const signal = new AbortController().signal
    const stream = deadline.watch(signal)
    await stream.next()
    expect(deadline.hold()).toBe(true)
    vi.advanceTimersByTime(2000)
    expect(deadline.hold()).toBe(true)
    expect((await stream.next()).value).toEqual({ held: true })
    expect((await deadline.watch(signal).next()).value).toEqual({ held: true })
    expect(deadline.signal.aborted).toBe(false)
    deadline.close(new Error('answered'))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses a hold at the deadline even before the timer callback runs', () => {
    const expired = new Error('expired')
    const deadline = new QuestionDeadline(1000, expired)
    vi.setSystemTime(Date.now() + 1000)
    expect(deadline.hold()).toBe(false)
    expect(deadline.signal.reason).toBe(expired)
    expect(vi.getTimerCount()).toBe(0)
  })
})
