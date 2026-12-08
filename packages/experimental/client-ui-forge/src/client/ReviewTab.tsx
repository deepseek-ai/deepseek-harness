/** The right-Sidebar resource tab that shows one change request's review detail without a Session binding. */

import type { ReactNode } from 'react'
import clsx from 'clsx'
import type {
  PropsLocale, PropsRenderFactories, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { ChangeRequestGlyph } from './glyphs.tsx'
import { parseReviewAddress, reviewTitle } from './review-address.ts'
import type { NS } from './locales.ts'
import css from './Forge.module.css'
import pageCss from './review-page/ReviewPage.module.css'

/** Props of the review tab body. */
export type ReviewTabBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderFactories

/** Props of the review tab title. */
export type ReviewTabTitleProps = Pick<PropsRuntime<'sidebar.right.pane.tab.title'>, 'useTabInfo'> & PropsLocale<typeof NS>

/**
 * Render the detail of the change request the tab's address names.
 * @param props - the tab facts and the Factory renderer.
 * @returns the review detail Factory occurrence.
 */
export function ReviewTabBody({ useTabInfo, renderFactorySlot }: ReviewTabBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const url = parseReviewAddress(tab.contentId)
  if (url === undefined) {
    throw /* plain-error: the registered review kind routes only addresses this package minted. */ new Error(
      `forge-panel: not a review address "${tab.contentId}"`,
    )
  }
  return (
    <div className={clsx(pageCss.root, pageCss.resource)} data-forge-review-resource="">
      {renderFactorySlot('forge.review.detail', { url, placement: 'tab', visible: tab.visible, tabId: tab.id })}
    </div>
  )
}

/**
 * Render the chip title of a review tab.
 * @param props - tab information and forge panel copy.
 * @returns the icon followed by the title.
 */
export function ReviewTabTitle({ useTabInfo, t }: ReviewTabTitleProps): ReactNode {
  const { tab } = useTabInfo()
  const url = parseReviewAddress(tab.contentId)
  return (
    <>
      <span className={css.titleIcon}>
        <ChangeRequestGlyph tone="open" tinted={false} size={16} />
      </span>
      <span className={css.titleText}>{url === undefined ? tab.title : reviewTitle(url, t)}</span>
    </>
  )
}
