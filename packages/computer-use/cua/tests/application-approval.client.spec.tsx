// @vitest-environment jsdom
/** Fixed decisions retain the caller's answer labels and pending-question lifetime. */
import { act, cleanup, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApprovalCardInput } from '@deepseek-ai/dsh-client-ui-approval/client'
import { PendingQuestion, createWaterfallRequest } from '@deepseek-ai/dsh-client-ui-user-questions/src/client/contract/slots.ts'
import { ApplicationApproval, selectApplicationApproval, type ApplicationApprovalProps } from '../src/client/ApplicationApproval.tsx'
import { en, zh } from '../src/client/locales.ts'

type AskUserQuestionItem = PendingQuestion['questions'][number]
type ApprovalIntent = Extract<NonNullable<AskUserQuestionItem['intent']>, { kind: 'approval' }>
type SessionId = ConstructorParameters<typeof PendingQuestion>[0]

afterEach(cleanup)

it('leaves ordinary questions, plan reviews and other approval intents to their existing renderers', () => {
  const application: AskUserQuestionItem = { id: 'cua-app-access', question: 'Allow?', detail: 'Scope',
    options: [{ label: 'Allow' }, { label: 'Deny' }], intent: { kind: 'approval', approve: 'Allow', reject: 'Deny' } }
  expect(selectApplicationApproval(undefined)).toBeNull()
  for (const questions of [[], [application, application], [{ ...application, id: 'another-feature' }],
    [{ id: 'cua-app-access', question: 'Plain question' }],
    [{ ...application, intent: { kind: 'plan-review' as const, approve: 'Allow' } }],
  ]) {
    expect(selectApplicationApproval(new PendingQuestion('s1' as SessionId, questions))).toBeNull()
  }
})

it.each(['allow', 'reject', 'rememberAllow', 'rememberReject'] as const)('returns the exact %s option from the shared card', async (choice) => {
  const intent: ApprovalIntent = {
    kind: 'approval', approve: 'task-value', reject: 'deny-value',
    remember: { approve: 'saved-allow', reject: 'saved-deny' },
    subject: { name: 'Calculator' }, display: { question: { en: 'Allow?', zh: '允许吗？' },
      detail: { en: 'Scope', zh: '本次任务' } },
  }
  const item: AskUserQuestionItem = { id: 'cua-app-access', question: 'English question', detail: 'English detail', intent }
  const pending = new PendingQuestion('s1' as SessionId, [item])
  const request = createWaterfallRequest(undefined, undefined, () => {})
  pending.attachWaterfall(request.channel)
  const factory = vi.fn((_name: string, _input: ApprovalCardInput) => null)
  render(<ApplicationApproval {...{ matched: selectApplicationApproval(pending)!, renderFactorySlot: factory,
    t: makeTranslate(zh), resolveText: text => text.zh ?? text.en } as ApplicationApprovalProps} />)
  const [name, card] = factory.mock.calls[0]!
  expect(name).toBe('conversation.approval.card')
  expect(card).toMatchObject({ title: '允许吗？', description: '本次任务', subject: { name: 'Calculator' } })
  expect(card).not.toHaveProperty('allowLabel')
  expect(card.canAnswer()).toBe(true)
  expect(card.warning).toEqual({ label: zh.approvalRisks, title: zh.approvalRiskTitle, detail: zh.approvalRiskNotice })
  await ({
    allow: card.onAllow,
    reject: card.onReject,
    rememberAllow: card.remember!.onAllow,
    rememberReject: card.remember!.onReject,
  })[choice]()
  expect(await request.result).toEqual({ answers: [{ id: 'cua-app-access', selected: [{
    allow: 'task-value', reject: 'deny-value', rememberAllow: 'saved-allow', rememberReject: 'saved-deny',
  }[choice]] }] })
  pending.close()
  expect(card.canAnswer()).toBe(false)
})

it('keeps unsupported persistence absent and uses caller text when no localized metadata exists', () => {
  const item: AskUserQuestionItem = { id: 'cua-app-access', question: 'Allow?',
    intent: { kind: 'approval', approve: 'Task', reject: 'Deny' } }
  const pending = new PendingQuestion('s1' as SessionId, [item])
  const factory = vi.fn((_name: string, _input: ApprovalCardInput) => null)
  const props = { matched: selectApplicationApproval(pending)!, renderFactorySlot: factory,
    t: makeTranslate(en), resolveText: text => text.en } as ApplicationApprovalProps
  const view = render(<ApplicationApproval {...props} />)
  expect(factory.mock.calls[0]?.[1]).toMatchObject({ title: 'Allow?', allowLabel: 'Task' })
  expect(factory.mock.calls[0]?.[1]).not.toHaveProperty('remember')
  expect(factory.mock.calls[0]?.[1]).not.toHaveProperty('subject')
  expect(factory.mock.calls[0]?.[1]).not.toHaveProperty('description')
  expect(factory.mock.calls[0]?.[1].canAnswer()).toBe(false)
  const detailed = new PendingQuestion('s1' as SessionId, [{ ...item, detail: 'Scope' }])
  view.rerender(<ApplicationApproval {...props} matched={selectApplicationApproval(detailed)!} />)
  expect(factory.mock.calls.at(-1)?.[1].description).toBe('Scope')
})

it('uses the original question cancellation and refuses late approval', async () => {
  const pending = new PendingQuestion('s1' as SessionId, [{ id: 'cua-app-access', question: 'Allow?',
    intent: { kind: 'approval', approve: 'Allow', reject: 'Deny' } }])
  const controller = new AbortController()
  const request = createWaterfallRequest(undefined, controller.signal, (channel) => { pending.detachWaterfall(channel) })
  pending.attachWaterfall(request.channel)
  const factory = vi.fn((_name: string, _input: ApprovalCardInput) => null)
  render(<ApplicationApproval {...{ matched: selectApplicationApproval(pending)!, renderFactorySlot: factory,
    t: makeTranslate(en), resolveText: text => text.en } as ApplicationApprovalProps} />)
  const card = factory.mock.calls[0]![1]
  const rejected = expect(request.result).rejects.toMatchObject({ code: 'ASK_ABORTED' })
  controller.abort()
  await rejected
  expect(card.canAnswer()).toBe(false)
  await expect(card.onAllow()).rejects.toThrow('no channel accepts an answer yet')
})

it('shows the mouse interruption and expiry with only session approval and refusal', () => {
  const display = {
    question: { en: 'Move pointer?', zh: '允许移动鼠标指针吗？' },
    detail: { en: 'Until restart', zh: '重启后失效' },
    approve: { en: 'Allow for this session', zh: '本会话允许' },
  }
  const pending = new PendingQuestion('s1' as SessionId, [{ id: 'cua-system-input', question: display.question.en,
    detail: display.detail.en, intent: { kind: 'approval', approve: display.approve.en, reject: 'Deny', display } }])
  const factory = vi.fn((_name: string, _input: ApprovalCardInput) => null)
  render(<ApplicationApproval {...{ matched: selectApplicationApproval(pending)!, renderFactorySlot: factory,
    t: makeTranslate(zh), resolveText: text => text.zh } as ApplicationApprovalProps} />)
  const card = factory.mock.calls[0]![1]
  expect(card).toMatchObject({ title: display.question.zh, description: display.detail.zh, allowLabel: display.approve.zh })
  expect(card.remember).toBeUndefined()
  expect(card.warning).toBeUndefined()
})

it('forwards blocking countdown updates to the shared card and clears them on interaction', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const pending = new PendingQuestion('s1' as SessionId, [{
      id: 'cua-app-access',
      question: 'Allow?',
      detail: 'Scope',
      intent: { kind: 'approval', approve: 'Allow', reject: 'Deny' },
    }])
    const clearedOnHost = vi.fn(async () => true)
    const request = createWaterfallRequest(Date.now() + 30_000, undefined, () => {}, {
      onExpire: 'reject',
      hold: clearedOnHost,
    })
    pending.attachWaterfall(request.channel)

    const factory = vi.fn((_name: string, _input: ApprovalCardInput) => null)
    render(<ApplicationApproval {...{ matched: selectApplicationApproval(pending)!, renderFactorySlot: factory,
      t: makeTranslate(en), resolveText: text => text.en } as ApplicationApprovalProps} />)

    expect(factory.mock.calls.at(-1)?.[1].rejectCountdown?.remainingMs).toBe(30_000)

    act(() => { vi.advanceTimersByTime(1_000) })
    expect(factory.mock.calls.at(-1)?.[1].rejectCountdown?.remainingMs).toBe(29_000)

    await act(async () => {
      factory.mock.calls.at(-1)?.[1].rejectCountdown?.onClear()
      await Promise.resolve()
    })
    expect(clearedOnHost).toHaveBeenCalledTimes(1)
    expect(factory.mock.calls.at(-1)?.[1].rejectCountdown).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})
