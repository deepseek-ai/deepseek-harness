import { describe, expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { failurePrompt } from '../src/locales.ts'
import { deniedDecision, failedDecision, STREAK_NOTE, stoppedDecision, userRejectedDecision, type DeniedCall } from '../src/texts.ts'
import type { AutoReviewCallVerdict, AutoReviewUserApproval } from '../src/types.ts'

function denied(position: number, fields: Partial<AutoReviewCallVerdict> = {}): DeniedCall {
  return { position, verdict: { callId: ToolCallId(`call-${position}`), name: 'bash', risk: 'medium', userApproval: null, outcome: 'deny', ...fields } }
}

describe('model-facing results', () => {
  it.each([
    ['direct', 'explicitly requested by the user'],
    ['indirect', 'implied by the user\'s requests'],
    ['forbidden', 'forbidden by the user or the instructions'],
    [null, 'not mentioned by the user'],
  ] as const)('names userApproval %s', (approval: AutoReviewUserApproval, phrase) => {
    expect(deniedDecision(denied(2, { userApproval: approval, rationale: 'Deletes data.' }), false)).toEqual({
      kind: 'deny',
      reason: `The auto-permission reviewer rejected call 2 of your response, so it was not executed. Risk: medium. User approval: ${phrase}. Reason: Deletes data.`,
      info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 'Deletes data.' },
    })
  })

  it('keeps an empty reason for a denial without a rationale', () => {
    expect(deniedDecision(denied(1), false)).toMatchObject({ info: { reason: '' } })
  })

  it('appends the streak note to a denial', () => {
    const decision = deniedDecision(denied(1, { rationale: 'x' }), true)
    expect(decision.kind === 'deny' && decision.reason.endsWith(`Reason: x\n\n${STREAK_NOTE}`)).toBe(true)
  })

  it('lists one, two, and three denied siblings', () => {
    expect(stoppedDecision(1, [denied(2, { rationale: 'r2' })])).toEqual({
      kind: 'deny',
      reason: 'The auto-permission reviewer allowed call 1 of your response, but it was not executed because it rejected call 2 in the same response. '
        + 'Make this call again on its own if it is still needed.',
      info: { name: 'AutoReviewStoppedError', code: 'AUTO_REVIEW_STOPPED', reason: 'Call 2: r2' },
    })
    const three = stoppedDecision(1, [denied(2, { rationale: 'r2' }), denied(3), denied(5, { rationale: 'r5' })])
    expect(three).toMatchObject({ info: { reason: 'Call 2: r2\nCall 3: \nCall 5: r5' } })
    expect(three.kind === 'deny' && three.reason.includes('rejected calls 2, 3 and 5 in the same response')).toBe(true)
    const two = stoppedDecision(1, [denied(2), denied(3)])
    expect(two.kind === 'deny' && two.reason.includes('rejected calls 2 and 3 in')).toBe(true)
  })

  it('reports a failure the user rejected and an unattended failure', () => {
    const failure = { code: 'SERVER', message: 'the review request to test/review failed (SERVER: down)' }
    expect(userRejectedDecision(3, failure)).toEqual({
      kind: 'deny',
      reason: 'The user rejected call 3 of your response after the auto-permission reviewer couldn\'t review it (the review request to test/review failed (SERVER: down)); it was not executed.',
      info: { name: 'AutoReviewUserRejectedError', code: 'AUTO_REVIEW_USER_REJECTED', reason: failure.message },
    })
    expect(failedDecision(1, failure)).toEqual({
      kind: 'deny',
      reason: 'The auto-permission reviewer couldn\'t review call 1 of your response, so it was not executed: the review request to test/review failed (SERVER: down). '
        + 'You cannot fix the reviewer. If this keeps happening, wrap up your work and stop.',
      info: { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED', reason: failure.message },
    })
  })
})

describe('failure prompt', () => {
  it('has every locale for one call and for several calls, keeping the cause verbatim', () => {
    const one = failurePrompt(1, 'CAUSE')
    const many = failurePrompt(3, 'CAUSE')
    expect(Object.keys(one)).toEqual(['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
    expect(one.en).toBe('Auto authorization couldn\'t run for this tool call: CAUSE. Allow runs it without review. '
      + 'To fix this, choose another review model in Plugins → Auto permission mode, or switch to another permission mode.')
    expect(many.en).toBe('Auto authorization couldn\'t run for these 3 tool calls: CAUSE. Allow runs them without review. '
      + 'To fix this, choose another review model in Plugins → Auto permission mode, or switch to another permission mode.')
    for (const [locale, text] of Object.entries(one)) {
      expect(text, locale).toContain('CAUSE')
      expect(many[locale as keyof typeof many], locale).toContain('3')
      expect(text, locale).not.toContain('3')
    }
  })
})
