/**
 * Locale-neutral per-call rows derived from the `autoReview` Session
 * projection, shared by the Tool-card badge and the Session panel, plus the
 * panel's filter model. Every value here is a discriminant; components map
 * them to localized copy.
 */
import type {
  AutoReviewCallRef, AutoReviewCallVerdict, AutoReviewFailure, AutoReviewResponseView, AutoReviewRisk,
  AutoReviewRoute, AutoReviewUserApproval, AutoReviewView,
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

/** User approval as a filter value; `null` from the projection becomes `not-mentioned`. */
export type ReviewApproval = 'direct' | 'indirect' | 'forbidden' | 'not-mentioned'

/** Identity and timing shared by every row. */
interface ReviewedCallBase {
  /** Stable row identity: the response and the call. */
  readonly key: string
  readonly callId: string
  /** 1-based position in its response. */
  readonly index: number
  /** Number of calls in the response. */
  readonly count: number
  readonly toolName: string
  /** Commit time of the settling record, in Unix epoch milliseconds. */
  readonly time: number
}

/** A call the reviewer model decided. */
export interface ReviewerDecidedCall extends ReviewedCallBase {
  readonly decider: 'reviewer'
  readonly outcome: 'allowed' | 'rejected' | 'stopped'
  readonly risk: AutoReviewRisk
  readonly approval: ReviewApproval
  readonly rationale?: string
  /** Indexes of the rejected sibling calls of a `stopped` call. */
  readonly rejectedSiblings?: readonly number[]
  readonly route?: AutoReviewRoute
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
  /** Why the review could not run. */
  readonly failure?: AutoReviewFailure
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
    // A record's calls keep the response order, so a call's position is its offset plus one.
    const rejected = response.calls.flatMap((call, offset) => hasVerdict(call) && call.outcome === 'deny' ? [offset + 1] : [])
    for (const [offset, call] of response.calls.entries()) {
      const base = {
        key: `${response.message}:${call.callId}`,
        callId: call.callId,
        index: offset + 1,
        count: response.calls.length,
        toolName: call.name,
        time: response.time,
      }
      if (response.kind === 'exempt') {
        rows.push({ ...base, decider: 'safe-call', outcome: 'allowed' })
      } else if (response.kind === 'failed') {
        rows.push({ ...base, ...failedOutcome(response), ...response.failure === undefined ? {} : { failure: response.failure } })
      } else if (hasVerdict(call)) {
        const outcome: ReviewerDecidedCall['outcome'] = call.outcome === 'deny' ? 'rejected' : rejected.length > 0 ? 'stopped' : 'allowed'
        rows.push({
          ...base,
          decider: 'reviewer',
          outcome,
          risk: call.risk,
          approval: approvalOf(call.userApproval),
          ...call.rationale === undefined ? {} : { rationale: call.rationale },
          ...outcome === 'stopped' ? { rejectedSiblings: rejected } : {},
          ...response.route === undefined ? {} : { route: response.route },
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
    && rowValue(left, 'risk') === rowValue(right, 'risk') && rowValue(left, 'approval') === rowValue(right, 'approval')
}

/** Risk as a filter value; rows decided without a review have `none`. */
export type ReviewRiskFilter = AutoReviewRisk | 'none'

/** Approval as a filter value; rows decided without a review have `none`. */
export type ReviewApprovalFilter = ReviewApproval | 'none'

/** Panel filter: each dimension keeps the selected values; an empty list keeps every row. */
export interface ReviewFilter {
  readonly risk: readonly ReviewRiskFilter[]
  readonly approval: readonly ReviewApprovalFilter[]
  readonly outcome: readonly ReviewOutcome[]
  readonly decider: readonly ReviewDecider[]
}

/** The filter that keeps every row. */
export const NO_FILTER: ReviewFilter = { risk: [], approval: [], outcome: [], decider: [] }

/** Filter dimensions in display order. */
export const FILTER_DIMENSIONS = ['risk', 'approval', 'outcome', 'decider'] as const

/** One filter dimension. */
export type ReviewFilterDimension = typeof FILTER_DIMENSIONS[number]

/** Selectable values of each dimension, in display order. */
export const FILTER_VALUES = {
  risk: ['high', 'medium', 'low', 'none'],
  approval: ['direct', 'indirect', 'forbidden', 'not-mentioned', 'none'],
  outcome: ['allowed', 'rejected', 'stopped', 'not-run', 'waiting'],
  decider: ['reviewer', 'user', 'safe-call', 'nobody'],
} as const satisfies { readonly [D in ReviewFilterDimension]: readonly ReviewFilter[D][number][] }

/**
 * Read one dimension's value of a row.
 * @param row - the row.
 * @param dimension - the filter dimension.
 * @returns the row's value in that dimension.
 */
export function rowValue(row: ReviewedCall, dimension: ReviewFilterDimension): string {
  switch (dimension) {
    case 'risk': return row.decider === 'reviewer' ? row.risk : 'none'
    case 'approval': return row.decider === 'reviewer' ? row.approval : 'none'
    case 'outcome': return row.outcome
    case 'decider': return row.decider
    /* v8 ignore next -- unreachable: the switch covers the closed union. */
    default: return assertNever(dimension, 'Auto review filter dimension')
  }
}

/**
 * Keep the rows that match every non-empty dimension.
 * @param rows - rows to filter.
 * @param filter - selected values per dimension.
 * @returns matching rows in their original order.
 */
export function filterReviewedCalls(rows: readonly ReviewedCall[], filter: ReviewFilter): readonly ReviewedCall[] {
  return rows.filter(row => FILTER_DIMENSIONS.every((dimension) => {
    const selected: readonly string[] = filter[dimension]
    return selected.length === 0 || selected.includes(rowValue(row, dimension))
  }))
}

/**
 * Add or remove one value from a dimension; values outside the dimension are ignored.
 * @param filter - current filter.
 * @param dimension - dimension to change.
 * @param value - value to toggle.
 * @returns the new filter, keeping each dimension in display order.
 */
export function toggleFilter(filter: ReviewFilter, dimension: ReviewFilterDimension, value: string): ReviewFilter {
  const current: readonly string[] = filter[dimension]
  const next = current.includes(value) ? current.filter(entry => entry !== value) : [...current, value]
  return { ...filter, [dimension]: FILTER_VALUES[dimension].filter(entry => next.includes(entry)) }
}

/**
 * Whether any dimension narrows the rows.
 * @param filter - the filter.
 * @returns true when at least one value is selected.
 */
export function filterActive(filter: ReviewFilter): boolean {
  return FILTER_DIMENSIONS.some(dimension => filter[dimension].length > 0)
}
