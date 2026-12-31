import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AutoReviewDenial, ToolRowState } from './tool-call-model.ts'

/** Localized output that replaces ordinary failed-call output for a call Auto mode kept from running. */
export interface AutoReviewDenialPresentation {
  output: string
  /** `stopped` for a call the reviewer allowed but did not run; `error` otherwise. */
  state: Extract<ToolRowState, 'error' | 'stopped'>
}

/**
 * Normalize only the user-visible copy; the durable error keeps the raw reason.
 * @param reason - raw persisted reason, or null when none was recorded.
 * @returns one display line, or null when the reason has no displayable text.
 */
export function normalizeAutoReviewReason(reason: string | null): string | null {
  if (reason === null) return null
  const normalized = reason.trim().replace(/[\r\n\u2028\u2029]+/gu, ' ')
  return normalized === '' ? null : normalized
}

/**
 * Normalize a stopped call's reason, which names one rejected sibling call per
 * `Call N: <rationale>` line. The English `Call N:` label and the position it
 * names are not shown; the rationales are joined with `; `, empty rationales are
 * dropped, and line breaks inside one rationale collapse to spaces.
 * @param reason - raw persisted reason, or null when none was recorded.
 * @returns one display line, or null when no rationale has displayable text.
 */
export function normalizeStoppedReason(reason: string | null): string | null {
  if (reason === null) return null
  const rationales = reason.trim()
    .split(/[\r\n\u2028\u2029]+(?=Call \d+:)/u)
    .map(entry => normalizeAutoReviewReason(entry.replace(/^Call \d+:/u, '')))
    .filter(rationale => rationale !== null)
  return rationales.length === 0 ? null : rationales.join('; ')
}

/**
 * Resolve the single expanded OUT line and the row state.
 * @param denial - locale-neutral persisted facts.
 * @param t - conversation-namespace translator.
 * @returns localized output text and row state for the Tool row.
 */
export function localizeAutoReviewDenial(
  denial: AutoReviewDenial,
  t: TranslateNS<'conversation'>,
): AutoReviewDenialPresentation {
  switch (denial.kind) {
    case 'denied': {
      const reason = normalizeAutoReviewReason(denial.reason) ?? t('tool.autoReviewReasonFallback')
      return { output: t('tool.autoReviewNotExecuted', { reason }), state: 'error' }
    }
    case 'stopped': {
      const reason = normalizeStoppedReason(denial.reason)
      const output = reason === null
        ? t('tool.autoReviewStoppedNotExecuted')
        : t('tool.autoReviewStoppedNotExecutedReason', { reason })
      return { output, state: 'stopped' }
    }
    case 'user-rejected': {
      const cause = normalizeAutoReviewReason(denial.reason) ?? t('tool.autoReviewCauseFallback')
      return { output: t('tool.autoReviewUserRejectedNotExecuted', { cause }), state: 'error' }
    }
    case 'failed': {
      const cause = normalizeAutoReviewReason(denial.reason) ?? t('tool.autoReviewCauseFallback')
      return { output: t('tool.autoReviewFailedNotExecuted', { cause }), state: 'error' }
    }
    /* v8 ignore next -- unreachable: the switch covers the closed kind union. */
    default: return assertNever(denial.kind, 'Auto mode block kind')
  }
}
