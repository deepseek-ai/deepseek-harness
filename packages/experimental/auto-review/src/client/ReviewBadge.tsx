/**
 * Auto mode facts of one tool call. The Tool row shows a compact mark: the
 * read-only check shield for a safe call that skipped the review, the Auto
 * mode shield on a capsule for every reviewed call (neutral for low/medium
 * allowed, warning for high-risk allowed or stopped, danger for rejected),
 * and the slashed shield for a failed review (bare when allowed, waiting, or
 * cancelled; on a danger capsule when rejected by the user or when nobody
 * could be asked). A single word appears beside the shield when the call did
 * not run because it was rejected, stopped, or failed with nobody to ask.
 */
import type { ReactNode } from 'react'
import {
  PermissionIconAutoReviewOffRegular, PermissionIconAutoReviewRegular, PermissionIconReadOnlyRegular,
  Tag, Tooltip, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '../types.ts'
import { sameReviewedCall, type ReviewedCall, type ReviewedCallLookup } from './review-model.ts'
import type { NS } from './locales.ts'
import css from './ReviewBadge.module.css'

type Translate = TranslateNS<typeof NS>

/**
 * Hover text of one row: the outcome and the reviewer's risk, or who decided
 * when the reviewer did not.
 * @param row - the call's derived facts.
 * @param t - Auto mode translator.
 * @returns the hover text, which is also the mark's spoken name.
 */
export function hoverText(row: ReviewedCall, t: Translate): string {
  switch (row.decider) {
    case 'reviewer': {
      const risk = t(`risk.${row.risk}`)
      if (row.outcome === 'stopped') return t('hover.stopped')
      if (row.outcome === 'allowed') return t('hover.allowed', { risk })
      return row.approval === 'forbidden' ? t('hover.forbidden') : t('hover.rejected', { risk })
    }
    case 'safe-call': return t('hover.safe')
    case 'user':
      if (row.outcome === 'allowed') return t('hover.userAllowed')
      if (row.outcome === 'rejected') return t('hover.userRejected')
      return t('hover.failed')
    case 'nobody': return t('hover.failed')
    /* v8 ignore next -- unreachable: the switch covers the closed union. */
    default: return assertNever(row, 'Auto mode decider')
  }
}

/**
 * Whether the call's review did not happen: the review failed, and the user
 * decided or nobody did. Such a call shows the slashed shield.
 * @param row - the call's derived facts.
 * @returns true for a failed review.
 */
export function reviewFailed(row: ReviewedCall): boolean {
  return row.decider === 'user' || row.decider === 'nobody'
}

/**
 * The word the Tool row shows beside the shield: rejected by the reviewer or
 * the user, stopped because a sibling call was rejected, or failed when the
 * review could not run and nobody could be asked.
 * @param row - the call's derived facts.
 * @param t - Auto mode translator.
 * @returns the word, or undefined when the row shows the shield alone.
 */
export function markText(row: ReviewedCall, t: Translate): string | undefined {
  if (row.outcome === 'rejected') return t('mark.rejected')
  if (row.outcome === 'stopped') return t('mark.stopped')
  return row.decider === 'nobody' ? t('mark.failed') : undefined
}

/**
 * Palette of the Tool-row capsule: the error tint for a rejected call and a
 * review that failed with nobody to ask, the warning tint for a stopped call
 * and a high-risk call that ran, and the neutral fill otherwise. A safe call
 * and a failed review with the neutral tone have no capsule.
 * @param row - the call's derived facts.
 * @returns the palette of its capsule.
 */
export function markTone(row: ReviewedCall): TagTone {
  if (row.outcome === 'rejected' || row.decider === 'nobody') return 'danger'
  if (row.outcome === 'stopped') return 'warning'
  return row.decider === 'reviewer' && row.risk === 'high' ? 'warning' : 'neutral'
}

function Shield({ row }: { row: ReviewedCall }): ReactNode {
  if (row.decider === 'safe-call') return <PermissionIconReadOnlyRegular size={12} className={css.icon} />
  return reviewFailed(row)
    ? <PermissionIconAutoReviewOffRegular size={12} className={css.icon} />
    : <PermissionIconAutoReviewRegular size={12} className={css.icon} />
}

/**
 * Whether the mark shows its shield on a capsule: every reviewed call does,
 * and a safe call or failed review does only when it is tinted.
 * @param row - the call's derived facts.
 * @returns true when the shield sits on a capsule.
 */
export function hasCapsule(row: ReviewedCall): boolean {
  return row.decider === 'reviewer' || markTone(row) !== 'neutral'
}

function Capsule({ row, t }: { row: ReviewedCall; t: Translate }): ReactNode {
  const text = markText(row, t)
  return (
    <Tag tone={markTone(row)} className={text === undefined ? css.shieldOnly : css.tag}>
      <Shield row={row} />
      {/* The spoken name already contains this word. */}
      {text !== undefined && <span data-auto-review-text="" aria-hidden="true">{text}</span>}
    </Tag>
  )
}

/**
 * Render one call's compact mark for the Tool row. The hover text is also the
 * mark's spoken name.
 * @param props - the row and translator.
 * @returns the shield, on a capsule when tinted or reviewed, with a word when the call did not run.
 */
export function ReviewMark({ row, t }: { row: ReviewedCall; t: Translate }): ReactNode {
  const label = hoverText(row, t)
  // TODO: clicking the mark opens a detail view of the call's review.
  return (
    <Tooltip label={label} side="top" delayMs={200} portal openOnClick>
      <span className={css.mark} data-auto-review-badge={row.decider}>
        {hasCapsule(row) ? <Capsule row={row} t={t} /> : <span className={css.bare}><Shield row={row} /></span>}
        <span className={css.visuallyHidden} data-auto-review-label="">{label}</span>
      </span>
    </Tooltip>
  )
}

/** Business face of the Tool-card annotation entry. */
export interface ReviewBadgeInjected {
  /** Row lookup whose per-view index the plugin owns. */
  readonly reviewedCall: ReviewedCallLookup
}

/** Props of the Tool-card annotation entry. */
export type ReviewBadgeProps = Pick<PropsRuntime<'tool.call.annotation'>, 'callId' | 'useProjection'>
  & InjectFace<ReviewBadgeInjected> & PropsLocale<typeof NS>

/**
 * Render the Auto mode mark of a Tool call, or nothing when Auto mode has no fact for it.
 * @param props - call identity, the Session projection hook, the row lookup, and copy.
 * @returns the mark or null.
 */
export function ReviewBadge({ callId, useProjection, reviewedCall, t }: ReviewBadgeProps): ReactNode {
  const row = useProjection('autoReview', view => reviewedCall(view, callId), sameReviewedCall)
  return row === undefined ? null : <ReviewMark row={row} t={t} />
}
