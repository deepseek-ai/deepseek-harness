/** Compact Auto review facts of one tool call: who decided, and the reviewer's risk and user approval. */
import type { ReactNode } from 'react'
import { PermissionIconAutoReviewRegular, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from '../types.ts'
import { reviewedCall, sameReviewedCall, type ReviewedCall } from './review-model.ts'
import type { NS } from './locales.ts'
import css from './ReviewBadge.module.css'

/**
 * Visible badge text for one row.
 * @param row - the call's derived facts.
 * @param t - Auto review translator.
 * @returns the badge text without the decider prefix.
 */
export function badgeText(row: ReviewedCall, t: TranslateNS<typeof NS>): string {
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
 * Tag palette: forbidden calls read as failures, high risk asks for attention,
 * other reviewed calls stay neutral, and unreviewed calls take the outline.
 * @param row - the call's derived facts.
 * @returns the palette of its tag.
 */
export function badgeTone(row: ReviewedCall): TagTone {
  if (row.decider !== 'reviewer') return 'outline'
  if (row.approval === 'forbidden') return 'danger'
  return row.risk === 'high' ? 'warning' : 'neutral'
}

/**
 * Render one call's tag; shared by the Tool card and the panel rows.
 * @param props - the row and translator.
 * @returns the tag, with "Auto review" spoken before its text.
 */
export function ReviewTag({ row, t }: { row: ReviewedCall; t: TranslateNS<typeof NS> }): ReactNode {
  return (
    <Tag tone={badgeTone(row)} className={css.tag}>
      <PermissionIconAutoReviewRegular size={12} className={css.icon} />
      <span className={css.visuallyHidden}>{t('badge.prefix')}</span>
      <span data-auto-review-badge={row.decider}>{badgeText(row, t)}</span>
    </Tag>
  )
}

/** Props of the Tool-card annotation entry. */
export type ReviewBadgeProps = Pick<PropsRuntime<'tool.call.annotation'>, 'callId' | 'useProjection'> & PropsLocale<typeof NS>

/**
 * Render the Auto review tag of a Tool call, or nothing when Auto review has no fact for it.
 * @param props - call identity, the Session projection hook, and copy.
 * @returns the tag or null.
 */
export function ReviewBadge({ callId, useProjection, t }: ReviewBadgeProps): ReactNode {
  const row = useProjection('autoReview', view => reviewedCall(view, callId), sameReviewedCall)
  return row === undefined ? null : <ReviewTag row={row} t={t} />
}
