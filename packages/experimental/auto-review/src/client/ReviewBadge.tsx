/**
 * Auto review facts of one tool call. The Tool row shows a compact mark: the
 * Auto review shield on a tinted capsule, with one word only when the call did
 * not run because it was rejected, stopped, or could not be reviewed with
 * nobody to ask. The Session panel shows the full tag.
 */
import type { ReactNode } from 'react'
import {
  PermissionIconAutoReviewOffRegular, PermissionIconAutoReviewRegular, Tag, Tooltip, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '../types.ts'
import { reviewedCall, sameReviewedCall, type ReviewedCall } from './review-model.ts'
import type { NS } from './locales.ts'
import css from './ReviewBadge.module.css'

type Translate = TranslateNS<typeof NS>

/**
 * Full badge text for one row.
 * @param row - the call's derived facts.
 * @param t - Auto review translator.
 * @returns the badge text without the "Auto review" prefix.
 */
export function badgeText(row: ReviewedCall, t: Translate): string {
  switch (row.decider) {
    case 'reviewer': return t('badge.reviewer', {
      risk: t(`risk.${row.risk}`),
      approval: t(`approvalShort.${row.approval}`),
    })
    case 'safe-call': return t('badge.safe-call')
    case 'user': return t(row.outcome === 'waiting' ? 'badge.waiting' : 'badge.user')
    case 'nobody': return t('badge.nobody')
    /* v8 ignore next -- unreachable: the switch covers the closed union. */
    default: return assertNever(row, 'Auto review decider')
  }
}

/**
 * Palette of the panel tag: forbidden calls read as failures, high risk asks
 * for attention, other reviewed calls stay neutral, and unreviewed calls take
 * the outline.
 * @param row - the call's derived facts.
 * @returns the palette of its tag.
 */
export function badgeTone(row: ReviewedCall): TagTone {
  if (row.decider !== 'reviewer') return 'outline'
  if (row.approval === 'forbidden') return 'danger'
  return row.risk === 'high' ? 'warning' : 'neutral'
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
 * The word the Tool row shows beside the shield. Only a call that did not run
 * has one: rejected by the reviewer or the user, stopped because a sibling
 * call was rejected, or not reviewed with nobody to ask.
 * @param row - the call's derived facts.
 * @param t - Auto review translator.
 * @returns the word, or undefined when the row shows the shield alone.
 */
export function markText(row: ReviewedCall, t: Translate): string | undefined {
  if (row.outcome === 'rejected') return t('value.outcome.rejected')
  if (row.outcome === 'stopped') return t('value.outcome.stopped')
  return row.decider === 'nobody' ? t('badge.failed') : undefined
}

/**
 * Palette of the Tool-row mark: the error tint for a rejected call and a
 * review that failed with nobody to ask, the warning tint for a stopped call
 * and a high-risk call that ran, and the neutral fill otherwise.
 * @param row - the call's derived facts.
 * @returns the palette of its capsule.
 */
export function markTone(row: ReviewedCall): TagTone {
  if (row.outcome === 'rejected' || row.decider === 'nobody') return 'danger'
  if (row.outcome === 'stopped') return 'warning'
  return row.decider === 'reviewer' && row.risk === 'high' ? 'warning' : 'neutral'
}

function Shield({ row }: { row: ReviewedCall }): ReactNode {
  return reviewFailed(row)
    ? <PermissionIconAutoReviewOffRegular size={12} className={css.icon} />
    : <PermissionIconAutoReviewRegular size={12} className={css.icon} />
}

/**
 * Render one call's full tag for the Session panel.
 * @param props - the row and translator.
 * @returns the tag, with "Auto review" spoken before its text.
 */
export function ReviewTag({ row, t }: { row: ReviewedCall; t: Translate }): ReactNode {
  return (
    <Tag tone={badgeTone(row)} className={css.tag}>
      <Shield row={row} />
      <span className={css.visuallyHidden}>{t('badge.prefix')}</span>
      <span data-auto-review-badge={row.decider}>{badgeText(row, t)}</span>
    </Tag>
  )
}

/**
 * Render one call's compact mark for the Tool row. The full badge text is the
 * mark's hover text and, after any visible word, its spoken name.
 * @param props - the row and translator.
 * @returns the shield on a capsule, with a word when the call did not run.
 */
export function ReviewMark({ row, t }: { row: ReviewedCall; t: Translate }): ReactNode {
  const text = markText(row, t)
  const label = t('badge.label', { text: badgeText(row, t) })
  return (
    <Tooltip label={label} side="top" delayMs={200} portal>
      <span className={css.mark} data-auto-review-badge={row.decider} data-outcome={row.outcome}>
        <Tag tone={markTone(row)} className={text === undefined ? css.shieldOnly : css.tag}>
          <Shield row={row} />
          {text !== undefined && <span data-auto-review-text="">{text}</span>}
        </Tag>
        <span className={css.visuallyHidden} data-auto-review-label="">{label}</span>
      </span>
    </Tooltip>
  )
}

/** Props of the Tool-card annotation entry. */
export type ReviewBadgeProps = Pick<PropsRuntime<'tool.call.annotation'>, 'callId' | 'useProjection'> & PropsLocale<typeof NS>

/**
 * Render the Auto review mark of a Tool call, or nothing when Auto review has no fact for it.
 * @param props - call identity, the Session projection hook, and copy.
 * @returns the mark or null.
 */
export function ReviewBadge({ callId, useProjection, t }: ReviewBadgeProps): ReactNode {
  const row = useProjection('autoReview', view => reviewedCall(view, callId), sameReviewedCall)
  return row === undefined ? null : <ReviewMark row={row} t={t} />
}
