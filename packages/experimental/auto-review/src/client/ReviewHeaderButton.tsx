/** Session header entry that opens the Auto review panel once the Session has Auto review facts. */
import type { ReactNode } from 'react'
import { Button, PermissionIconAutoReviewRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '../types.ts'
import type { NS } from './locales.ts'
import css from './ReviewHeaderButton.module.css'

/** Business face of the header entry. */
export interface ReviewHeaderInjected {
  /** Open or reveal the Auto review panel of this Session. */
  readonly open: () => void
}

/** Full props of the header entry. */
export type ReviewHeaderButtonProps =
  Pick<PropsRuntime<'conversation.session.header.utilities'>, 'useProjection'>
  & InjectFace<ReviewHeaderInjected>
  & PropsLocale<typeof NS>

/**
 * Render the header entry.
 * @param props - projection hook, open action, and copy.
 * @returns the button, or nothing before the Session's first Auto review fact.
 */
export function ReviewHeaderButton({ useProjection, open, t }: ReviewHeaderButtonProps): ReactNode {
  const reviewed = useProjection('autoReview', view => (view?.responses.length ?? 0) > 0)
  if (!reviewed) return null
  const label = t('header.open')
  return (
    <Tooltip label={label} side="bottom">
      <Button size="sm" className={css.trigger} aria-label={label} data-auto-review-header="" onClick={open}>
        <PermissionIconAutoReviewRegular size={16} />
      </Button>
    </Tooltip>
  )
}
