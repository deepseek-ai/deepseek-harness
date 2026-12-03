/** Status derivations shared by the header entry, the change request cards, and the changes view. */

import type { ChangeRequestCheck, ChangeRequestSnapshot, ChecksRollup } from '@deepseek-ai/dsh-experimental-forge/types'
import type { ForgePanelChangeRequest, ForgePanelState } from '../types.ts'
import type { ForgePanelKey } from './locales.ts'

/**
 * Glyph tone of a change request: its lifecycle state, `blocked` for an open
 * one, not a draft, that needs its author, or `unknown` before the first snapshot.
 */
export type ChangeRequestTone = 'open' | 'blocked' | 'draft' | 'merged' | 'closed' | 'unknown'

/** Dictionary key of each tone's state name. */
export const TONE_LABEL: Record<ChangeRequestTone, ForgePanelKey> = {
  open: 'change.state.open',
  blocked: 'change.state.blocked',
  draft: 'change.state.draft',
  merged: 'change.state.merged',
  closed: 'change.state.closed',
  unknown: 'change.state.unknown',
}

/** Combined check outcome shown on a collapsed card. */
export type CiSummary =
  | { readonly kind: 'none' }
  | { readonly kind: 'running' }
  | { readonly kind: 'passed' }
  /** `count` is the number of failed checks the host listed, which can be zero when the list is truncated. */
  | { readonly kind: 'failed'; readonly count: number }
  | { readonly kind: 'cancelled'; readonly count: number }

/** Checks grouped by outcome; `other` holds neutral and skipped checks. */
export interface CheckCounts {
  readonly failed: number
  readonly running: number
  readonly passed: number
  readonly cancelled: number
  readonly other: number
}

const SETTLED: Record<Exclude<ChecksRollup, 'failure'>, Exclude<CiSummary['kind'], 'failed' | 'cancelled'>> = {
  none: 'none',
  pending: 'running',
  success: 'passed',
}

/** The most urgent fact of an open change request that the collapsed card names. */
export type ChangeRequestFlag = 'changesRequested' | 'conflicting' | 'draft'

/** The facts of a change request that decide its tone. */
export type ToneFacts = Pick<ChangeRequestSnapshot, 'state' | 'draft' | 'checksRollup' | 'reviewDecision' | 'mergeability'>

/**
 * Pick the glyph tone of a change request: an open draft is always `draft`;
 * any other open one is `blocked` while its checks failed, changes were
 * requested, or it conflicts with its base, and running checks, a pending
 * review, and an unknown mergeability only wait and keep it `open`.
 * @param snapshot - latest snapshot or listed state, or null before the first one.
 * @returns the tone.
 */
export function toneOf(snapshot: ToneFacts | null): ChangeRequestTone {
  if (snapshot === null) return 'unknown'
  if (snapshot.state !== 'open') return snapshot.state
  if (snapshot.draft) return 'draft'
  if (snapshot.checksRollup === 'failure' || snapshot.reviewDecision === 'changes-requested' || snapshot.mergeability === 'conflicting') {
    return 'blocked'
  }
  return 'open'
}

/**
 * Count the listed checks by outcome.
 * @param checks - checks of the head commit.
 * @returns the counts.
 */
export function checkCounts(checks: readonly ChangeRequestCheck[]): CheckCounts {
  let failed = 0
  let running = 0
  let passed = 0
  let cancelled = 0
  for (const check of checks) {
    if (check.state === 'failure') failed++
    else if (check.state === 'pending') running++
    else if (check.state === 'success') passed++
    else if (check.state === 'cancelled') cancelled++
  }
  return { failed, running, passed, cancelled, other: checks.length - failed - running - passed - cancelled }
}

/**
 * Summarize the checks of a change request from the host's combined outcome.
 * @param snapshot - change request status.
 * @returns the combined outcome with its failure or cancellation count.
 */
export function ciSummary(snapshot: ChangeRequestSnapshot): CiSummary {
  if (snapshot.checksRollup === 'failure') {
    if (snapshot.checksTruncated) return { kind: 'failed', count: 0 }
    const counts = checkCounts(snapshot.checks)
    return counts.failed === 0 && counts.cancelled > 0
      ? { kind: 'cancelled', count: counts.cancelled }
      : { kind: 'failed', count: counts.failed }
  }
  return { kind: SETTLED[snapshot.checksRollup] }
}

/** The outcome of everything the status of an open change request shows: its merge state, its checks, and its review. */
export type OverallStatus = 'failure' | 'pending' | 'success'

/**
 * Combine the merge state, the checks, and the review of an open change request into one outcome, the worst of the
 * three: `failure` while the checks failed, changes are requested, or the head conflicts with its base, the facts
 * that also block a change request that is not a draft; else `pending` while checks run or a review is awaited, by
 * the code host's rule or from a reviewer who was asked; else `success`.
 * @param snapshot - the open change request's latest snapshot.
 * @returns the outcome.
 */
export function overallStatus(snapshot: ChangeRequestSnapshot): OverallStatus {
  if (snapshot.checksRollup === 'failure' || snapshot.reviewDecision === 'changes-requested' || snapshot.mergeability === 'conflicting') {
    return 'failure'
  }
  const awaited = snapshot.reviewDecision === 'review-required'
    || (snapshot.reviewDecision === 'none' && snapshot.reviewers.some(reviewer => reviewer.requested))
  return snapshot.checksRollup === 'pending' || awaited ? 'pending' : 'success'
}

/**
 * Pick the flag a collapsed card names: requested changes before merge
 * conflicts before draft state; only open change requests carry one.
 * @param snapshot - change request status.
 * @returns the flag, or undefined when none applies.
 */
export function flagOf(snapshot: ChangeRequestSnapshot): ChangeRequestFlag | undefined {
  if (snapshot.state !== 'open') return undefined
  if (snapshot.reviewDecision === 'changes-requested') return 'changesRequested'
  if (snapshot.mergeability === 'conflicting') return 'conflicting'
  return snapshot.draft ? 'draft' : undefined
}

/**
 * The fields of one change request that the cards, the changes view, and the review page read: a Session binding, or a
 * change request the review page shows without one.
 */
export type ChangeRequestEntry = Pick<ForgePanelChangeRequest, 'url' | 'ref' | 'forge' | 'update' | 'snapshot' | 'reviewRevision'>

/** The panel facts the changes view reads: a Session's panel state, or one change request the review page shows. */
export type ChangesPanelState = Pick<ForgePanelState, 'checkout' | 'repository' | 'local'> & {
  /** Change requests the view can show, by URL. */
  readonly changeRequests: readonly ChangeRequestEntry[]
}

/**
 * Whether a change request needs the user, the condition its card draws as `blocked`.
 * @param entry - bound change request.
 * @returns whether the header marks it.
 */
export function needsAttention(entry: ForgePanelChangeRequest): boolean {
  return toneOf(entry.snapshot) === 'blocked'
}

/**
 * Pick the cards a Session's panel opens before the user expands or collapses
 * one: the card of the only bound change request, whatever its state; none
 * while the Session binds several.
 * @param entries - bound change requests.
 * @returns the URLs of the cards that start expanded.
 */
export function defaultExpanded(entries: readonly ForgePanelChangeRequest[]): ReadonlySet<string> {
  return new Set(entries.length === 1 ? entries.map(entry => entry.url) : [])
}

/**
 * Find the open change request, drafts included, whose head is the checked-out branch.
 * @param state - panel state of the Session.
 * @returns the change request, or undefined without one or while HEAD is detached.
 */
export function openChangeRequestOf(state: ChangesPanelState): ChangeRequestEntry | undefined {
  const branch = state.checkout.state === 'ready' ? state.checkout.checkout.branch : null
  if (branch === null) return undefined
  return state.changeRequests.find(entry => entry.snapshot?.state === 'open' && entry.snapshot.headBranch === branch)
}

/**
 * Read the change request number: the provider's reference, else the number at the end of the URL path.
 * @param entry - bound change request.
 * @returns the number, or null when neither names one.
 */
export function numberOf(entry: Pick<ForgePanelChangeRequest, 'ref' | 'url'>): number | null {
  if (entry.ref !== null) return entry.ref.number
  const [, digits = ''] = /\/(\d+)\/?(?:[?#].*)?$/s.exec(entry.url) ?? []
  const number = Number(digits)
  return digits.length > 0 && Number.isSafeInteger(number) ? number : null
}

/**
 * Measure how long a completed check ran.
 * @param check - one check.
 * @returns elapsed milliseconds, or undefined when either time is unknown or they are out of order.
 */
export function checkDuration(check: ChangeRequestCheck): number | undefined {
  if (check.startedAt === null || check.completedAt === null) return undefined
  const elapsed = Date.parse(check.completedAt) - Date.parse(check.startedAt)
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined
}

/** What stands between an open change request and its merge, in the order a reader resolves them. */
const BLOCKERS: readonly { readonly key: ForgePanelKey; readonly applies: (snapshot: ChangeRequestSnapshot) => boolean }[] = [
  { key: 'change.blocked.conflict', applies: snapshot => snapshot.mergeability === 'conflicting' },
  { key: 'change.blocked.changesRequested', applies: snapshot => snapshot.reviewDecision === 'changes-requested' },
  { key: 'change.blocked.reviewRequired', applies: snapshot => snapshot.reviewDecision === 'review-required' },
  { key: 'change.blocked.checksFailed', applies: snapshot => snapshot.checksRollup === 'failure' },
  { key: 'change.blocked.checksPending', applies: snapshot => snapshot.checksRollup === 'pending' },
]

/**
 * Name why the code host would not merge an open change request now, from what its snapshot reports.
 * @param snapshot - the change request's latest snapshot.
 * @returns the dictionary key of each reason the snapshot shows, or of the general one when it shows none, as for a
 * user without the right to merge.
 */
export function mergeBlockers(snapshot: ChangeRequestSnapshot): readonly ForgePanelKey[] {
  const found = BLOCKERS.filter(blocker => blocker.applies(snapshot)).map(blocker => blocker.key)
  return found.length > 0 ? found : ['change.blocked.other']
}
