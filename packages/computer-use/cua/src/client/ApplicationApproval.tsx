/** Computer Use presentation over the existing pending-question answer channel. */
import { useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-user-questions/client'
import type {} from '@deepseek-ai/dsh-client-ui-approval/client'

/**
 * Select application access and system-input questions; other interactions keep their renderer.
 * @param pending The session's currently elected interaction.
 * @returns Its Computer Use decision, or null for another interaction.
 */
export function selectApplicationApproval(pending: ComposerChainProps['pendingInteraction']) {
  if (pending?.kind !== 'question' || pending.questions.length !== 1) return null
  const item = pending.questions[0] as (typeof pending.questions)[number]
  if ((item.id !== 'cua-app-access' && item.id !== 'cua-system-input') || item.intent?.kind !== 'approval') return null
  return { pending, item, intent: item.intent }
}

/** Composer bindings for a Computer Use decision and caller-owned localized copy. */
export type ApplicationApprovalProps = PropsRuntime<'conversation.composer'> & PropsRenderFactories & PropsLocale<'cuaPermissions'> & {
  matched: NonNullable<ReturnType<typeof selectApplicationApproval>>
  resolveText: (text: { en: string; [locale: string]: string }) => string
}

/**
 * Render the shared approval card without creating another request or answer lifetime.
 * @param props The existing pending question and renderer bindings.
 * @returns Fixed actions with the provider's original answer labels.
 */
export function ApplicationApproval({ matched: { pending, item, intent }, resolveText, renderFactorySlot, t }: ApplicationApprovalProps) {
  const snapshot = useSyncExternalStore(pending.subscribe, pending.snapshot, pending.snapshot)
  const blockingCountdown = snapshot.blockingCountdown
  const remember = intent.remember
  const answer = (label: string) => pending.answer({ answers: [{ id: item.id, selected: [label] }] })
  let allowLabel: string | undefined
  if (intent.display === undefined) allowLabel = intent.approve
  else if (intent.display.approve !== undefined) allowLabel = resolveText(intent.display.approve)
  return renderFactorySlot('conversation.approval.card', {
    requestKey: pending.key,
    ...(item.id === 'cua-app-access' ? { warning: { label: t('approvalRisks'), title: t('approvalRiskTitle'), detail: t('approvalRiskNotice') } } : {}),
    title: intent.display === undefined ? item.question : resolveText(intent.display.question),
    ...(item.detail === undefined ? {} : {
      description: intent.display?.detail === undefined ? item.detail : resolveText(intent.display.detail),
    }),
    ...(intent.subject === undefined ? {} : { subject: intent.subject }),
    ...(allowLabel === undefined ? {} : { allowLabel }),
    canAnswer: () => pending.snapshot().channel !== 'none' && !pending.snapshot().closed,
    onAllow: () => answer(intent.approve),
    onReject: () => answer(intent.reject),
    ...(remember === undefined ? {} : {
      remember: { onAllow: () => answer(remember.approve), onReject: () => answer(remember.reject) },
    }),
    ...(blockingCountdown === undefined ? {} : {
      rejectCountdown: {
        remainingMs: blockingCountdown.remainingMs,
        onClear: () => { pending.clearBlockingTimeout() },
      },
    }),
  })
}
