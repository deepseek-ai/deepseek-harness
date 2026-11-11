/** Locale-neutral per-call facts derived from the `autoReview` Session projection for Tool-card marks. */
import type {
  AutoReviewCallRef, AutoReviewCallVerdict, AutoReviewResponseView, AutoReviewRisk,
  AutoReviewUserApproval, AutoReviewView,
} from '../types.ts'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/**
 * Who decided whether the call ran: the reviewer model, the user after the
 * review could not run, the safe-call shortcut, or nobody (the review could not
 * run and nobody could be asked, or the turn ended first).
 */
export type ReviewDecider = 'reviewer' | 'user' | 'safe-call' | 'nobody'

/**
 * What became of the call: it ran (`allowed`), was rejected by the reviewer or
 * the user (`rejected`), was allowed but held back because a sibling call was
 * rejected (`stopped`), did not run without a decision (`not-run`), or waits
 * for the user's answer (`waiting`).
 */
export type ReviewOutcome = 'allowed' | 'rejected' | 'stopped' | 'not-run' | 'waiting'

/** User approval as a display value; `null` from the projection becomes `not-mentioned`. */
export type ReviewApproval = 'direct' | 'indirect' | 'forbidden' | 'not-mentioned'

/** Identity shared by every call. */
interface ReviewedCallBase {
  /** Stable row identity: the response and the call. */
  readonly key: string
  readonly callId: string
}

/** A call the reviewer model decided. */
export interface ReviewerDecidedCall extends ReviewedCallBase {
  readonly decider: 'reviewer'
  readonly outcome: 'allowed' | 'rejected' | 'stopped'
  readonly risk: AutoReviewRisk
  readonly approval: ReviewApproval
}

/** A call that skipped the review because every call of its response was safe. */
export interface SafeCall extends ReviewedCallBase {
  readonly decider: 'safe-call'
  readonly outcome: 'allowed'
}

/** A call whose review could not run; the user decided, or nobody did. */
export interface UnreviewedCall extends ReviewedCallBase {
  readonly decider: 'user' | 'nobody'
  readonly outcome: 'allowed' | 'rejected' | 'not-run' | 'waiting'
}

/** One reviewed, exempt, or failed tool call. */
export type ReviewedCall = ReviewerDecidedCall | SafeCall | UnreviewedCall

function hasVerdict(call: AutoReviewCallRef | AutoReviewCallVerdict): call is AutoReviewCallVerdict {
  return 'outcome' in call
}

function approvalOf(approval: AutoReviewUserApproval): ReviewApproval {
  return approval ?? 'not-mentioned'
}

function failedOutcome(response: AutoReviewResponseView): Pick<UnreviewedCall, 'decider' | 'outcome'> {
  switch (response.userDecision) {
    case 'allowed': return { decider: 'user', outcome: 'allowed' }
    case 'rejected': return { decider: 'user', outcome: 'rejected' }
    case 'cancelled': return { decider: 'user', outcome: 'not-run' }
    case 'unavailable': return { decider: 'nobody', outcome: 'not-run' }
    case undefined: return response.attended === true
      ? { decider: 'user', outcome: 'waiting' }
      : { decider: 'nobody', outcome: 'not-run' }
    /* v8 ignore next -- unreachable: the switch covers the closed union. */
    default: return assertNever(response.userDecision, 'Auto review user decision')
  }
}

/**
 * Flatten every response into per-call rows, keeping log order.
 * @param view - the `autoReview` projection value, or undefined while absent.
 * @returns one row per call; empty without a projection.
 */
export function reviewedCalls(view: AutoReviewView | undefined): readonly ReviewedCall[] {
  if (view === undefined) return []
  const rows: ReviewedCall[] = []
  for (const response of view.responses) {
    const rejected = response.calls.some(call => hasVerdict(call) && call.outcome === 'deny')
    for (const call of response.calls) {
      const base = {
        key: `${response.message}:${call.callId}`,
        callId: call.callId,
      }
      if (response.kind === 'exempt') {
        rows.push({ ...base, decider: 'safe-call', outcome: 'allowed' })
      } else if (response.kind === 'failed') {
        rows.push({ ...base, ...failedOutcome(response) })
      } else if (hasVerdict(call)) {
        const outcome: ReviewerDecidedCall['outcome'] = call.outcome === 'deny' ? 'rejected' : rejected ? 'stopped' : 'allowed'
        rows.push({
          ...base,
          decider: 'reviewer',
          outcome,
          risk: call.risk,
          approval: approvalOf(call.userApproval),
        })
      }
    }
  }
  return rows
}

/**
 * Find the latest row for one call.
 * @param view - the `autoReview` projection value.
 * @param callId - the Tool call to look up.
 * @returns the call's row, or undefined when Auto review has no fact for it.
 */
export function reviewedCall(view: AutoReviewView | undefined, callId: string): ReviewedCall | undefined {
  return reviewedCalls(view).findLast(row => row.callId === callId)
}

/**
 * Field-wise row equality for selector results, so unrelated projection updates keep a badge's render.
 * @param left - previous row, or undefined.
 * @param right - next row, or undefined.
 * @returns whether both describe the same review state.
 */
export function sameReviewedCall(left: ReviewedCall | undefined, right: ReviewedCall | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.key === right.key && left.decider === right.decider && left.outcome === right.outcome
    && (left.decider !== 'reviewer' || right.decider !== 'reviewer' || left.risk === right.risk && left.approval === right.approval)
}
