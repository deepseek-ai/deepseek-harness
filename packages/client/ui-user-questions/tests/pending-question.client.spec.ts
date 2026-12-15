/** Card and waterfall settlement edges the composer and plugin specs do not reach. */
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createWaterfallRequest, PendingQuestion } from '../src/client/contract/slots.ts'

const SID = 's1' as SessionId
const CALL = brandString<ToolCallId>('call-1')
const QUESTIONS = [{ id: 'mode', question: 'Choose a mode' }]
const ANSWER = { answers: [{ id: 'mode', selected: ['Fast'] }] }

function attached(card: PendingQuestion, deadline?: number) {
  const request = createWaterfallRequest(deadline, undefined, (channel) => { card.detachWaterfall(channel) })
  card.attachWaterfall(request.channel)
  return { card, request }
}

describe('createWaterfallRequest', () => {
  it('settles once: later resolutions, rejections and delegations are ignored', async () => {
    const onSettle = vi.fn()
    const request = createWaterfallRequest(1_000, undefined, onSettle)
    request.channel.resolve(ANSWER)
    request.channel.reject('ASK_CANCELLED')
    request.channel.delegate()
    await expect(request.result).resolves.toBe(ANSWER)
    expect(onSettle).toHaveBeenCalledOnce()
    expect(request.channel.deadline).toBe(1_000)
  })

  it('rejects immediately when the request arrives already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const onSettle = vi.fn()
    const request = createWaterfallRequest(undefined, controller.signal, onSettle)
    await expect(request.result).rejects.toMatchObject({ name: 'UserQuestionError', code: 'ASK_ABORTED' })
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(request.channel, true)
  })

  it('reports only an abort of the request signal as a withdrawal', async () => {
    const controller = new AbortController()
    const onSettle = vi.fn()
    const request = createWaterfallRequest(undefined, controller.signal, onSettle)
    request.channel.reject('ASK_CANCELLED')
    controller.abort()
    await expect(request.result).rejects.toMatchObject({ code: 'ASK_CANCELLED' })
    expect(onSettle).toHaveBeenCalledExactlyOnceWith(request.channel, false)
  })
})

describe('PendingQuestion', () => {
  it('remembers whether the Host withdrew its last request until another one attaches', () => {
    const card = new PendingQuestion(SID, QUESTIONS, CALL)
    const controller = new AbortController()
    const first = createWaterfallRequest(undefined, controller.signal,
      (channel, withdrawn) => { card.detachWaterfall(channel, withdrawn) })
    card.attachWaterfall(first.channel)
    void first.result.catch(() => {})
    expect(card.withdrawn()).toBe(false)

    controller.abort()
    expect(card.snapshot().channel).toBe('none')
    expect(card.withdrawn()).toBe(true)
    // A stale channel cannot overwrite the outcome of the request it lost to.
    card.detachWaterfall(first.channel)
    expect(card.withdrawn()).toBe(true)

    const second = attached(card)
    expect(card.snapshot().channel).toBe('waterfall')
    expect(card.withdrawn()).toBe(false)
    second.request.channel.resolve(ANSWER)
    expect(card.snapshot().channel).toBe('none')
    expect(card.withdrawn()).toBe(false)
  })
  it.each([true, false])('retains focus before a deadline arrives only while still focused: %s', (stillFocused) => {
    vi.useFakeTimers()
    const card = new PendingQuestion(SID, QUESTIONS, CALL)
    try {
      card.holdFocus()
      if (!stillFocused) card.releaseFocus()
      expect(vi.getTimerCount()).toBe(0)

      attached(card, Date.now() + 60_000)
      expect(card.snapshot()).toMatchObject({
        waitState: stillFocused ? 'focused' : 'counting',
        countdown: { remainingMs: 60_000, running: !stillFocused },
      })
      card.releaseFocus()
      expect(card.snapshot().countdown).toEqual({ remainingMs: 60_000, running: true })
    } finally {
      card.close()
      vi.useRealTimers()
    }
  })

  it('does not start a timer when an indefinite question loses focus', () => {
    vi.useFakeTimers()
    const card = new PendingQuestion(SID, QUESTIONS)
    try {
      attached(card)
      card.holdFocus()
      card.releaseFocus()
      expect(card.snapshot().countdown).toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      card.close()
      vi.useRealTimers()
    }
  })

  it('publishes only real state changes', () => {
    const card = new PendingQuestion(SID, QUESTIONS, CALL)
    const listener = vi.fn()
    card.subscribe(listener)

    card.setState('open')
    card.timeout()
    card.takeTime()
    card.takeTime()
    card.timeout()
    card.close()
    card.close()

    expect(listener).toHaveBeenCalledTimes(2)
    expect(card.snapshot()).toMatchObject({ state: 'open', countdown: undefined, channel: 'none', closed: true })
    expect(card.liveKeys()).toEqual([card.key])
  })

  it('keeps a held or edited card without a countdown when a later request attaches', () => {
    vi.useFakeTimers()
    try {
      const now = Date.now()
      const held = new PendingQuestion(SID, QUESTIONS, CALL)
      held.takeTime()
      attached(held, now + 60_000)
      expect(held.snapshot()).toMatchObject({ waitState: 'waiting', countdown: { remainingMs: 0, running: false } })

      const edited = new PendingQuestion(SID, QUESTIONS, CALL)
      edited.engage(now)
      attached(edited, now + 60_000)
      expect(edited.snapshot()).toMatchObject({ waitState: 'editing', countdown: { remainingMs: 0, running: false } })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('freezes the remaining wait while focused, also across a re-delivered request', () => {
    vi.useFakeTimers()
    try {
      const now = Date.now()
      const card = new PendingQuestion(SID, QUESTIONS, CALL)
      const first = attached(card, now + 60_000)
      card.holdFocus(now + 10_000)
      expect(card.snapshot()).toMatchObject({ waitState: 'focused', countdown: { remainingMs: 50_000, running: false } })
      expect(vi.getTimerCount()).toBe(0)

      // The focused hold survives the request being re-delivered: a deadline
      // carried by the new channel is frozen too, one without leaves it as is.
      card.detachWaterfall(first.request.channel)
      attached(card, now + 40_000)
      expect(card.snapshot()).toMatchObject({ waitState: 'focused', countdown: { remainingMs: 40_000, running: false } })
      attached(card)
      expect(card.snapshot()).toMatchObject({ waitState: 'focused', countdown: undefined })

      card.releaseFocus(now + 20_000)
      expect(card.snapshot()).toMatchObject({ waitState: 'counting', countdown: undefined })
      card.releaseFocus(now + 20_000)
      expect(card.snapshot().waitState).toBe('counting')
    } finally {
      vi.useRealTimers()
    }
  })

  it('grants the move of its answers to the first presentation that asks', () => {
    const card = new PendingQuestion(SID, QUESTIONS)
    expect(card.markAnswersMoved()).toBe(true)
    expect(card.markAnswersMoved()).toBe(false)
  })

  it('refuses to end an unnamed request that has no live channel', async () => {
    const card = new PendingQuestion(SID, QUESTIONS)
    expect(card.dismissal).toBe('cancel')
    await expect(card.dismiss()).rejects.toThrow(/no channel accepts a cancellation/)
  })

  it('turns a throwing settlement into the rejected submission', async () => {
    const boom = new Error('subscriber failed')
    const first = attached(new PendingQuestion(SID, QUESTIONS, CALL))
    first.card.subscribe(() => { throw boom })
    await expect(first.card.answer(ANSWER)).rejects.toBe(boom)

    const second = attached(new PendingQuestion(SID, QUESTIONS))
    const cancelled = expect(second.request.result).rejects.toMatchObject({ code: 'ASK_CANCELLED' })
    second.card.subscribe(() => { throw 'not an error' })
    await expect(second.card.dismiss()).rejects.toMatchObject({
      message: 'pending question cancellation failed', cause: 'not an error',
    })
    await cancelled
  })

  it('tracks Host-owned reject-on-timeout countdown ticks without Client rejection and clears permanently on takeTime or markHeld', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      const onHold = vi.fn()
      const card = new PendingQuestion(SID, QUESTIONS)
      const req = createWaterfallRequest(Date.now() + 3_000, undefined, (c, w) => { card.detachWaterfall(c, w) }, {
        onTimeout: 'reject',
        hold: onHold,
      })
      card.attachWaterfall(req.channel)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 3_000, running: true })

      vi.advanceTimersByTime(1_000)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 2_000, running: true })

      // At zero, Client does not reject (Host owns expiry) and stops its local interval.
      vi.advanceTimersByTime(2_000)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: true })
      expect(card.hasWaterfall()).toBe(true)
      expect(vi.getTimerCount()).toBe(0)

      card.takeTime()
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: false })
      expect(card.snapshot().waitState).toBe('waiting')
      expect(onHold).toHaveBeenCalledTimes(1)

      // Calling takeTime again is a no-op.
      card.takeTime()
      expect(onHold).toHaveBeenCalledTimes(1)

      // A Host-side hold notification stops the countdown locally without invoking hold.
      const secondHold = vi.fn()
      const secondCard = new PendingQuestion(SID, QUESTIONS)
      const secondReq = createWaterfallRequest(Date.now() + 5_000, undefined, (c, w) => { secondCard.detachWaterfall(c, w) }, {
        onTimeout: 'reject',
        hold: secondHold,
      })
      secondCard.attachWaterfall(secondReq.channel)
      expect(secondCard.snapshot().countdown).toEqual({ remainingMs: 5_000, running: true })
      secondCard.markHeld()
      expect(secondCard.snapshot().countdown).toEqual({ remainingMs: 0, running: false })
      expect(secondHold).not.toHaveBeenCalled()
      secondCard.markHeld()
      expect(secondHold).not.toHaveBeenCalled()

      // Attaching a wait that was already held on Host starts in the held state.
      const preheldCard = new PendingQuestion(SID, QUESTIONS)
      const preheldReq = createWaterfallRequest(undefined, undefined, (c, w) => { preheldCard.detachWaterfall(c, w) }, {
        onTimeout: 'reject',
        hold: vi.fn(),
      })
      preheldCard.attachWaterfall(preheldReq.channel)
      expect(preheldCard.snapshot().waitState).toBe('waiting')
      expect(preheldCard.snapshot().countdown).toEqual({ remainingMs: 0, running: false })
    } finally {
      vi.useRealTimers()
    }
  })
})
