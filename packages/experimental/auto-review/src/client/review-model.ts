/** Locale-neutral per-call facts derived from the `autoReview` Session projection for Tool-card marks. */
import type {
  AutoReviewCallRef, AutoReviewCallVerdict, AutoReviewResponseView, AutoReviewRisk,
  AutoReviewUserApproval, AutoReviewView,
} from '../types.ts'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** A call the reviewer model decided; `stopped` when it was allowed but a sibling call was rejected. */
export interface ReviewerDecidedCall {
  readonly decider: 'reviewer'
  readonly outcome: 'allowed' | 'rejected' | 'stopped'
  readonly risk: AutoReviewRisk
  readonly approval: AutoReviewUserApproval
}

/** A call that skipped the review because every call of its response was safe. */
export interface SafeCall {
  readonly decider: 'safe-call'
  readonly outcome: 'allowed'
}

/**
 * A call whose review could not run. The user decided, or `nobody` did: nobody
 * could be asked, or the turn ended first. `not-run` is a call that did not run
 * without a decision, and `waiting` one that waits for the user's answer.
 */
export interface UnreviewedCall {
  readonly decider: 'user' | 'nobody'
  readonly outcome: 'allowed' | 'rejected' | 'not-run' | 'waiting'
}

/** What Auto mode decided about one tool call, and who decided it. */
export type ReviewedCall = ReviewerDecidedCall | SafeCall | UnreviewedCall

function hasVerdict(call: AutoReviewCallRef | AutoReviewCallVerdict): call is AutoReviewCallVerdict {
  return 'outcome' in call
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
    default: return assertNever(response.userDecision, 'Auto mode user decision')
  }
}

/** The row of one call of `response`; undefined for a reviewed call without a verdict. */
function rowOf(response: AutoReviewResponseView, call: AutoReviewCallRef | AutoReviewCallVerdict): ReviewedCall | undefined {
  switch (response.kind) {
    case 'exempt':
      return { decider: 'safe-call', outcome: 'allowed' }
    case 'failed':
      return failedOutcome(response)
    case 'reviewed': {
      if (!hasVerdict(call)) return undefined
      const rejected = response.calls.some(sibling => hasVerdict(sibling) && sibling.outcome === 'deny')
      let outcome: ReviewerDecidedCall['outcome'] = 'allowed'
      if (call.outcome === 'deny') outcome = 'rejected'
      else if (rejected) outcome = 'stopped'
      return { decider: 'reviewer', outcome, risk: call.risk, approval: call.userApproval }
    }
    /* v8 ignore next -- unreachable: the switch covers the closed union. */
    default: return assertNever(response.kind, 'Auto mode response kind')
  }
}

/**
 * Find the latest row for one call.
 * @param view - the `autoReview` projection value.
 * @param callId - the Tool call to look up.
 * @returns the call's row, or undefined when Auto mode has no fact for it.
 */
export type ReviewedCallLookup = (view: AutoReviewView | undefined, callId: string) => ReviewedCall | undefined

/** The rows of one projection value by call id; later responses overwrite earlier ones, so a call keeps its latest row. */
function indexOf(view: AutoReviewView): ReadonlyMap<string, ReviewedCall> {
  const index = new Map<string, ReviewedCall>()
  for (const response of view.responses) {
    for (const call of response.calls) {
      const row = rowOf(response, call)
      if (row !== undefined) index.set(call.callId, row)
    }
  }
  return index
}

/**
 * Create a lookup that indexes each projection value once. Every mounted badge
 * looks up its call on each projection update, so the scan is done once per
 * view rather than once per badge; the view object is never mutated, which
 * makes it the identity of its rows. The index cache lives as long as the
 * returned lookup, which the plugin creates once per load.
 * @returns the lookup.
 */
export function createReviewedCallLookup(): ReviewedCallLookup {
  const rowsByCall = new WeakMap<AutoReviewView, ReadonlyMap<string, ReviewedCall>>()
  return (view, callId) => {
    if (view === undefined) return undefined
    let index = rowsByCall.get(view)
    if (index === undefined) {
      index = indexOf(view)
      rowsByCall.set(view, index)
    }
    return index.get(callId)
  }
}

/**
 * Field-wise row equality for selector results, so unrelated projection updates keep a badge's render.
 * @param left - previous row, or undefined.
 * @param right - next row, or undefined.
 * @returns whether both describe the same review state.
 */
export function sameReviewedCall(left: ReviewedCall | undefined, right: ReviewedCall | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.decider === right.decider && left.outcome === right.outcome
    && (left.decider !== 'reviewer' || right.decider !== 'reviewer' || left.risk === right.risk && left.approval === right.approval)
}
