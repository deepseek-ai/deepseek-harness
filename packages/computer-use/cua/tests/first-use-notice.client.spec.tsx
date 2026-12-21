// @vitest-environment jsdom
/** In-composer first-use notice selects only the host-emitted notice and settles via the pending question channel. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { keyedObservableHook } from '@deepseek-ai/dsh-client-ui-renderer/src/client/bindings.tsx'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { afterEach, expect, it, vi } from 'vitest'
import { PendingQuestion, createWaterfallRequest } from '@deepseek-ai/dsh-client-ui-user-questions/src/client/contract/slots.ts'
import { CUA_FIRST_USE_ACK, CUA_FIRST_USE_MACOS_DETAIL, CUA_FIRST_USE_QUESTION, CUA_FIRST_USE_QUESTION_ID } from '../src/first-use.ts'
import { FirstUseNotice, selectFirstUseNotice, type FirstUseNoticeProps } from '../src/client/FirstUseNotice.tsx'
import { en, zh } from '../src/client/locales.ts'

type AskUserQuestionItem = PendingQuestion['questions'][number]
type SessionId = ConstructorParameters<typeof PendingQuestion>[0]

const hostNotice: AskUserQuestionItem = {
  id: CUA_FIRST_USE_QUESTION.id,
  question: CUA_FIRST_USE_QUESTION.question,
  detail: CUA_FIRST_USE_QUESTION.detail,
  options: CUA_FIRST_USE_QUESTION.options.map(option => ({ ...option })),
}

afterEach(cleanup)

function noticeProps(pending: PendingQuestion) {
  const useQuestionCard = keyedObservableHook(key => pending.key === key ? pending : undefined)
  return { matched: selectFirstUseNotice(pending)!, useQuestionCard: useQuestionCard as FirstUseNoticeProps['useQuestionCard'] }
}

it('matches only the host-emitted first-use notice and leaves colliding model questions alone', () => {
  expect(selectFirstUseNotice(undefined)).toBeNull()
  for (const questions of [
    [],
    [hostNotice, hostNotice],
    [{ id: 'cua-app-access', question: 'Allow?' }],
    [{ id: 'cua-system-input', question: 'Allow?' }],
    // Model-supplied ask_user_question colliding on id cannot supply the host-only detail or hijack choices.
    [{ id: CUA_FIRST_USE_QUESTION_ID, question: 'Which color?', options: [{ label: 'Blue' }, { label: 'Red' }] }],
    [{ id: CUA_FIRST_USE_QUESTION_ID, question: hostNotice.question, options: [{ label: CUA_FIRST_USE_ACK }] }],
    [{ ...hostNotice, detail: 'Other detail' }],
    [{ ...hostNotice, options: [{ label: 'Blue' }] }],
    [{ ...hostNotice, options: [{ label: CUA_FIRST_USE_ACK }, { label: 'Other' }] }],
    [{ ...hostNotice, multiSelect: true }],
  ]) {
    expect(selectFirstUseNotice(new PendingQuestion('s1' as SessionId, questions))).toBeNull()
  }
  expect(selectFirstUseNotice(new PendingQuestion('s1' as SessionId, [hostNotice], brandString<ToolCallId>('call-1')))).toBeNull()

  const matched = selectFirstUseNotice(new PendingQuestion('s1' as SessionId, [hostNotice]))
  expect(matched?.acknowledge).toBe(CUA_FIRST_USE_ACK)
})

it('renders localized copy, opens plugin settings when offered, and acknowledges once', async () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const openDetails = vi.fn()
  const view = render(<FirstUseNotice {...{
    ...noticeProps(pending),
    openDetails,
    t: makeTranslate(zh),
  } as FirstUseNoticeProps} />)
  expect(view.getByRole('heading', { name: zh['firstUse.title'] })).toBeTruthy()
  expect(view.getByText(zh['firstUse.lead'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.approvalBody'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.backgroundBody'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.stopBody'])).toBeTruthy()
  expect(view.getByText(zh['firstUse.settingsHint'])).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: zh['firstUse.openSettings'] }))
  expect(openDetails).toHaveBeenCalledOnce()
  const button = view.getByRole('button', { name: zh['firstUse.acknowledge'] }) as HTMLButtonElement
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  expect(await request.result).toEqual({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
  })
})

it.each(['open', 'closed'])('allows a retry after a failed acknowledgment only while the request is open (%s)', async (state) => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const failure = Promise.withResolvers<never>()
  vi.spyOn(pending, 'answer').mockReturnValueOnce(failure.promise)
  const view = render(<FirstUseNotice {...{ ...noticeProps(pending), t: makeTranslate(en) } as FirstUseNoticeProps} />)
  const button = view.getByRole('button', { name: en['firstUse.acknowledge'] }) as HTMLButtonElement
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  await act(async () => {
    if (state === 'closed') pending.close()
    failure.reject(new Error('Answer delivery failed'))
    await expect(failure.promise).rejects.toThrow('Answer delivery failed')
  })
  expect(button.disabled).toBe(state === 'closed')
  if (state === 'open') {
    fireEvent.click(button)
    expect(await request.result).toEqual({
      answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
    })
  }
})

it('leaves button activation and non-submit keystrokes to their targets', () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const answer = vi.spyOn(pending, 'answer')
  const view = render(<FirstUseNotice {...{
    ...noticeProps(pending), openDetails: vi.fn(), t: makeTranslate(en),
  } as FirstUseNoticeProps} />)
  const body = view.getByText(en['firstUse.lead']).parentElement!
  const settings = view.getByRole('button', { name: en['firstUse.openSettings'] })
  expect(fireEvent.keyDown(body, { key: 'Enter' })).toBe(true)
  settings.focus()
  expect(fireEvent.keyDown(settings, { key: 'Enter' })).toBe(true)
  body.focus()
  expect(fireEvent.keyDown(body, { key: 'Escape' })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', shiftKey: true })).toBe(true)
  expect(fireEvent.keyDown(body, { key: 'Enter', repeat: true })).toBe(false)
  expect(fireEvent.keyDown(body, { key: 'Enter', isComposing: true })).toBe(false)
  expect(answer).not.toHaveBeenCalled()
})

it('submits on Enter from inside the card and stops answering after external abort', async () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const view = render(<FirstUseNotice {...{
    ...noticeProps(pending),
    t: makeTranslate(en),
  } as FirstUseNoticeProps} />)
  expect(view.queryByRole('button', { name: en['firstUse.openSettings'] })).toBeNull()
  const body = view.getByText(en['firstUse.lead']).parentElement!
  body.focus()
  fireEvent.keyDown(body, { key: 'Enter' })
  expect(await request.result).toEqual({
    answers: [{ id: CUA_FIRST_USE_QUESTION_ID, selected: [CUA_FIRST_USE_ACK] }],
  })

  cleanup()
  const abortedPending = new PendingQuestion('s2' as SessionId, [hostNotice])
  const controller = new AbortController()
  const abortedRequest = createWaterfallRequest(undefined, controller.signal, (channel) => { abortedPending.detachWaterfall(channel) })
  abortedPending.attachWaterfall(abortedRequest.channel)
  const abortedView = render(<FirstUseNotice {...{
    ...noticeProps(abortedPending),
    t: makeTranslate(en),
  } as FirstUseNoticeProps} />)
  const rejected = expect(abortedRequest.result).rejects.toMatchObject({ code: 'ASK_ABORTED' })
  controller.abort()
  await rejected
  const ackButton = abortedView.getByRole('button', { name: en['firstUse.acknowledge'] }) as HTMLButtonElement
  fireEvent.click(ackButton)
  expect(ackButton.disabled).toBe(false)
})

it('counts down on the acknowledge button and requests a hold on pointer motion', () => {
  const pending = new PendingQuestion('s1' as SessionId, [hostNotice])
  const hold = vi.fn()
  const view = render(<FirstUseNotice {...{ ...noticeProps(pending), t: makeTranslate(en) } as FirstUseNoticeProps} />)
  expect(view.getByRole('button', { name: en['firstUse.acknowledge'] })).toBeTruthy()
  act(() => { pending.setAutoReject({ remainingMs: 29_400, hold }) })
  expect(view.getByRole('button', { name: 'Got it (30s)' })).toBeTruthy()
  fireEvent.mouseMove(view.getByRole('region'))
  expect(hold).toHaveBeenCalledOnce()
  // Only the Host clears the countdown.
  expect(view.getByRole('button', { name: 'Got it (30s)' })).toBeTruthy()
  act(() => { pending.setAutoReject(undefined) })
  expect(view.getByRole('button', { name: en['firstUse.acknowledge'] })).toBeTruthy()
})

it('shows the system permission hint only for the notice a macOS Host sends', () => {
  const plain = new PendingQuestion('s1' as SessionId, [hostNotice])
  const view = render(<FirstUseNotice {...{ ...noticeProps(plain), t: makeTranslate(en) } as FirstUseNoticeProps} />)
  expect(view.queryByText(en['firstUse.macosPermissions'])).toBeNull()

  cleanup()
  const macos = new PendingQuestion('s2' as SessionId, [{ ...hostNotice, detail: CUA_FIRST_USE_MACOS_DETAIL }])
  expect(selectFirstUseNotice(macos)?.macos).toBe(true)
  const macosView = render(<FirstUseNotice {...{
    ...noticeProps(macos), openDetails: vi.fn(), t: makeTranslate(en),
  } as FirstUseNoticeProps} />)
  expect(macosView.getAllByRole('button').map(button => button.textContent)).toEqual([
    en['firstUse.acknowledge'], en['firstUse.openSettings'],
  ])
  expect(macosView.getByText(en['firstUse.macosPermissions'])).toBeTruthy()
})
