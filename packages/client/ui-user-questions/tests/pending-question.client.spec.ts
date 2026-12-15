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

  it('tracks Host-owned reject-on-timeout countdown ticks without Client rejection and requires Host hold confirmation', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      const firstHold = Promise.withResolvers<boolean>()
      const onHold = vi.fn<() => Promise<boolean>>(() => firstHold.promise)
      const card = new PendingQuestion(SID, QUESTIONS)
      const req = createWaterfallRequest(Date.now() + 3_000, undefined, (c, w) => { card.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: onHold,
      })
      card.attachWaterfall(req.channel)
      expect(card.rejectOnExpire()).toBe(true)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 3_000, running: true })

      vi.advanceTimersByTime(1_000)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 2_000, running: true })

      // At zero, Client does not reject (Host owns expiry) and stops its local interval.
      vi.advanceTimersByTime(2_000)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: true })
      expect(card.hasWaterfall()).toBe(true)
      expect(vi.getTimerCount()).toBe(0)

      // While hold() is in flight, repeated calls deduplicate and countdown stays visible.
      card.takeTime()
      card.takeTime()
      expect(onHold).toHaveBeenCalledTimes(1)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: true })

      // A false result leaves the countdown live so a retry can succeed.
      firstHold.resolve(false)
      await Promise.resolve()
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: true })

      onHold.mockRejectedValueOnce(new Error('offline'))
      card.takeTime()
      await Promise.resolve()
      await Promise.resolve()
      expect(onHold).toHaveBeenCalledTimes(2)
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: true })

      // Confirmed hold stops the countdown permanently; subsequent calls are no-ops.
      onHold.mockResolvedValueOnce(true)
      card.takeTime()
      await Promise.resolve()
      expect(card.snapshot().countdown).toEqual({ remainingMs: 0, running: false })
      expect(card.snapshot().waitState).toBe('waiting')
      card.takeTime()
      expect(onHold).toHaveBeenCalledTimes(3)

      // A Host-side hold notification stops the countdown locally without invoking hold.
      const secondHold = vi.fn(async () => true)
      const secondCard = new PendingQuestion(SID, QUESTIONS)
      const secondReq = createWaterfallRequest(Date.now() + 5_000, undefined, (c, w) => { secondCard.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: secondHold,
      })
      secondCard.attachWaterfall(secondReq.channel)
      expect(secondCard.snapshot().countdown).toEqual({ remainingMs: 5_000, running: true })
      secondCard.markHeld()
      expect(secondCard.snapshot().countdown).toEqual({ remainingMs: 0, running: false })
      expect(secondHold).not.toHaveBeenCalled()
      secondCard.markHeld()
      expect(secondHold).not.toHaveBeenCalled()

      // Detaching while a hold is in flight ignores late resolve and reject outcomes.
      const detachedResolve = Promise.withResolvers<boolean>()
      const detachedCard = new PendingQuestion(SID, QUESTIONS)
      const detachedReq = createWaterfallRequest(Date.now() + 5_000, undefined, (c, w) => { detachedCard.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: () => detachedResolve.promise,
      })
      detachedCard.attachWaterfall(detachedReq.channel)
      detachedCard.takeTime()
      detachedCard.detachWaterfall(detachedReq.channel)
      detachedResolve.resolve(true)
      await Promise.resolve()
      expect(detachedCard.snapshot().waitState).toBe('counting')

      const detachedReject = Promise.withResolvers<boolean>()
      const detachedErrCard = new PendingQuestion(SID, QUESTIONS)
      const detachedErrReq = createWaterfallRequest(Date.now() + 5_000, undefined, (c, w) => { detachedErrCard.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: () => detachedReject.promise,
      })
      detachedErrCard.attachWaterfall(detachedErrReq.channel)
      detachedErrCard.takeTime()
      detachedErrCard.detachWaterfall(detachedErrReq.channel)
      detachedReject.reject(new Error('closed'))
      await Promise.resolve()
      await Promise.resolve()
      expect(detachedErrCard.snapshot().waitState).toBe('counting')

      // Focus and engage on a reject timeout request a Host hold without pausing locally.
      const focusHold = Promise.withResolvers<boolean>()
      const focusCard = new PendingQuestion(SID, QUESTIONS)
      const focusSpy = vi.fn(() => focusHold.promise)
      const focusReq = createWaterfallRequest(Date.now() + 5_000, undefined, (c, w) => { focusCard.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: focusSpy,
      })
      focusCard.attachWaterfall(focusReq.channel)
      focusCard.holdFocus()
      expect(focusSpy).toHaveBeenCalledTimes(1)
      expect(focusCard.snapshot().countdown).toEqual({ remainingMs: 5_000, running: true })
      focusHold.resolve(false)
      await Promise.resolve()
      focusSpy.mockResolvedValueOnce(true)
      focusCard.engage()
      expect(focusSpy).toHaveBeenCalledTimes(2)
      await Promise.resolve()
      expect(focusCard.snapshot().countdown).toEqual({ remainingMs: 0, running: false })

      // Pre-attach focus on a reject timeout keeps the countdown live and requests a Host hold on attach.
      const preFocusHold = vi.fn(async () => true)
      const preFocusCard = new PendingQuestion(SID, QUESTIONS)
      preFocusCard.holdFocus()
      const preFocusReq = createWaterfallRequest(Date.now() + 5_000, undefined, (c, w) => { preFocusCard.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: preFocusHold,
      })
      preFocusCard.attachWaterfall(preFocusReq.channel)
      expect(preFocusHold).toHaveBeenCalledTimes(1)
      expect(preFocusCard.snapshot().countdown).toEqual({ remainingMs: 5_000, running: true })
      await Promise.resolve()
      expect(preFocusCard.snapshot().countdown).toEqual({ remainingMs: 0, running: false })

      // Attaching a wait that was already held on Host starts in the held state.
      const preheldCard = new PendingQuestion(SID, QUESTIONS)
      const preheldReq = createWaterfallRequest(undefined, undefined, (c, w) => { preheldCard.detachWaterfall(c, w) }, {
        onExpire: 'reject',
        hold: vi.fn(async () => true),
      })
      preheldCard.attachWaterfall(preheldReq.channel)
      expect(preheldCard.snapshot().waitState).toBe('waiting')
      expect(preheldCard.snapshot().countdown).toEqual({ remainingMs: 0, running: false })
    } finally {
      vi.useRealTimers()
    }
  })
})
