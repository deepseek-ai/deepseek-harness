import { describe, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { failurePrompt } from '../src/locales.ts'
import { deniedDecision, failedDecision, STREAK_NOTE, stoppedDecision, userRejectedDecision } from '../src/texts.ts'
import type { AutoReviewCallVerdict, AutoReviewUserApproval } from '../src/types.ts'

function verdict(index: number, fields: Partial<AutoReviewCallVerdict> = {}): AutoReviewCallVerdict {
  return { callId: ToolCallId(`call-${index}`), index, name: 'bash', risk: 'medium', userApproval: null, outcome: 'deny', ...fields }
}

describe('model-facing results', () => {
  it.each([
    ['direct', 'explicitly requested by the user'],
    ['indirect', 'implied by the user\'s requests'],
    ['forbidden', 'forbidden by the user or the instructions'],
    [null, 'not mentioned by the user'],
  ] as const)('names userApproval %s', (approval: AutoReviewUserApproval, phrase) => {
    expect(deniedDecision(verdict(2, { userApproval: approval, rationale: 'Deletes data.' }), false)).toEqual({
      kind: 'deny',
      reason: `Auto review rejected call 2 of your response, so it was not executed. Risk: medium. User approval: ${phrase}. Reason: Deletes data.`,
      info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'Deletes data.' },
    })
  })

  it('keeps an empty reason for a denial without a rationale', () => {
    expect(deniedDecision(verdict(1), false)).toMatchObject({ info: { reason: '' } })
  })

  it('appends the streak note to a denial', () => {
    const decision = deniedDecision(verdict(1, { rationale: 'x' }), true)
    expect(decision.kind === 'deny' && decision.reason.endsWith(`Reason: x\n\n${STREAK_NOTE}`)).toBe(true)
  })

  it('lists one, two, and three denied siblings', () => {
    const allowed = verdict(1, { outcome: 'allow' })
    expect(stoppedDecision(allowed, [verdict(2, { rationale: 'r2' })])).toEqual({
      kind: 'deny',
      reason: 'Auto review allowed call 1 of your response, but it was not executed because Auto review rejected call 2 in the same response. '
        + 'Make this call again on its own if it is still needed.',
      info: { name: 'AutoReviewStoppedError', code: 'AUTO_REVIEW_STOPPED', reason: 'Call 2: r2' },
    })
    const three = stoppedDecision(allowed, [verdict(2, { rationale: 'r2' }), verdict(3), verdict(5, { rationale: 'r5' })])
    expect(three).toMatchObject({ info: { reason: 'Call 2: r2\nCall 3: \nCall 5: r5' } })
    expect(three.kind === 'deny' && three.reason.includes('rejected call 2, 3 and 5 in the same response')).toBe(true)
    const two = stoppedDecision(allowed, [verdict(2), verdict(3)])
    expect(two.kind === 'deny' && two.reason.includes('rejected call 2 and 3 in')).toBe(true)
  })

  it('reports a failure the user rejected and an unattended failure', () => {
    const failure = { code: 'SERVER', message: 'the review request to test/review failed (SERVER: down)' }
    expect(userRejectedDecision(3, failure)).toEqual({
      kind: 'deny',
      reason: 'The user rejected call 3 of your response after Auto review couldn\'t review it (the review request to test/review failed (SERVER: down)); it was not executed.',
      info: { name: 'AutoReviewUserRejectedError', code: 'AUTO_REVIEW_USER_REJECTED', reason: failure.message },
    })
    expect(failedDecision(1, failure)).toEqual({
      kind: 'deny',
      reason: 'Auto review couldn\'t review call 1 of your response, so it was not executed: the review request to test/review failed (SERVER: down). '
        + 'You cannot fix Auto review. If this keeps happening, wrap up your work and stop.',
      info: { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED', reason: failure.message },
    })
  })
})

describe('failure prompt', () => {
  it('has every locale for one call and for several calls, keeping the cause verbatim', () => {
    const one = failurePrompt(1, 'CAUSE')
    const many = failurePrompt(3, 'CAUSE')
    expect(Object.keys(one)).toEqual(['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
    expect(one.en).toBe('Auto review couldn\'t run for this tool call: CAUSE. Allow runs it without review. '
      + 'To fix this, choose another review model in Plugins → Auto review, or switch to another permission mode.')
    expect(many.en).toBe('Auto review couldn\'t run for these 3 tool calls: CAUSE. Allow runs them without review. '
      + 'To fix this, choose another review model in Plugins → Auto review, or switch to another permission mode.')
    for (const [locale, text] of Object.entries(one)) {
      expect(text, locale).toContain('CAUSE')
      expect(many[locale as keyof typeof many], locale).toContain('3')
      expect(text, locale).not.toContain('3')
    }
  })
})
