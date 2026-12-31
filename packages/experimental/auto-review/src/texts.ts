/** Model-facing tool results for calls Auto mode did not let run. */
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import type { AutoReviewCallVerdict, AutoReviewFailure, AutoReviewUserApproval } from './types.ts'

/** Rejected responses in a row, the last of which carries {@link STREAK_NOTE}. */
export const STREAK_NOTE_AT = 3

/** Appended to the third rejected response in a row, so a blocked agent neither loops nor drifts. */
export const STREAK_NOTE = 'The auto-permission reviewer has now rejected 3 of your responses in a row. Do not change your goal because of these rejections. '
  + 'Instead, ask the user directly whether to go ahead, stop and report what you were trying to do and why it was rejected, '
  + 'or find a safer way to do the same task.'

/** How a call relates to the user's requests, as the agent reads it. */
function approvalPhrase(approval: AutoReviewUserApproval): string {
  switch (approval) {
    case 'direct': return 'explicitly requested by the user'
    case 'indirect': return 'implied by the user\'s requests'
    case 'forbidden': return 'forbidden by the user or the instructions'
    case null: return 'not mentioned by the user'
  }
}

/** "2", "2 and 3", "2, 3 and 5". */
function listIndices(indices: readonly number[]): string {
  if (indices.length === 1) return String(indices[0])
  return `${indices.slice(0, -1).join(', ')} and ${String(indices.at(-1))}`
}

/** A denied call of the response and its 1-based position in it. */
export interface DeniedCall {
  readonly position: number
  readonly verdict: AutoReviewCallVerdict
}

/**
 * The result of a call the reviewer denied.
 * @param denied - the call's position and verdict.
 * @param note - whether to append {@link STREAK_NOTE}.
 * @returns a final denial.
 */
export function deniedDecision(denied: DeniedCall, note: boolean): PreToolDecision {
  const { position, verdict } = denied
  const reason = verdict.rationale ?? ''
  const text = `The auto-permission reviewer rejected call ${position} of your response, so it was not executed. `
    + `Risk: ${verdict.risk}. User approval: ${approvalPhrase(verdict.userApproval)}. Reason: ${reason}`
  return {
    kind: 'deny',
    reason: note ? `${text}\n\n${STREAK_NOTE}` : text,
    info: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason },
  }
}

/**
 * The result of a call the reviewer allowed while denying a sibling.
 * @param position - the call's 1-based position in its response.
 * @param denied - the denied calls in the same response.
 * @returns a final denial.
 */
export function stoppedDecision(position: number, denied: readonly DeniedCall[]): PreToolDecision {
  const indices = denied.map(call => call.position)
  return {
    kind: 'deny',
    reason: `The auto-permission reviewer allowed call ${position} of your response, but it was not executed because it rejected `
      + `${indices.length === 1 ? 'call' : 'calls'} ${listIndices(indices)} in the same response. Make this call again on its own if it is still needed.`,
    info: {
      name: 'AutoReviewStoppedError',
      code: 'AUTO_REVIEW_STOPPED',
      reason: denied.map(call => `Call ${call.position}: ${call.verdict.rationale ?? ''}`).join('\n'),
    },
  }
}

/**
 * The result of a call the user rejected after the auto-permission review couldn't run.
 * @param index - the call's 1-based position in its response.
 * @param failure - why the auto-permission review couldn't run.
 * @returns a final denial.
 */
export function userRejectedDecision(index: number, failure: AutoReviewFailure): PreToolDecision {
  return {
    kind: 'deny',
    reason: `The user rejected call ${index} of your response after the auto-permission reviewer couldn't review it (${failure.message}); it was not executed.`,
    info: { name: 'AutoReviewUserRejectedError', code: 'AUTO_REVIEW_USER_REJECTED', reason: failure.message },
  }
}

/**
 * The result of a call the auto-permission reviewer couldn't review while nobody could be asked.
 * @param index - the call's 1-based position in its response.
 * @param failure - why the auto-permission review couldn't run.
 * @returns a final denial.
 */
export function failedDecision(index: number, failure: AutoReviewFailure): PreToolDecision {
  return {
    kind: 'deny',
    reason: `The auto-permission reviewer couldn't review call ${index} of your response, so it was not executed: ${failure.message}. `
      + 'You cannot fix the reviewer. If this keeps happening, wrap up your work and stop.',
    info: { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED', reason: failure.message },
  }
}
