/**
 * Link to the user guide for the Models page, shown below a provider
 * configuration failure that the guide explains how to correct.
 *
 * The locale dictionary owns both the label and the address, so each language
 * opens the guide page written in it.
 *
 * @module dsh-client-ui-settings-models/client/ModelsGuideLink
 */

import type { ReactNode } from 'react'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Props of {@link ModelsGuideLink}. */
export interface ModelsGuideLinkProps {
  /** Localizer for the label and the address. */
  t: (key: keyof typeof en) => string
}

/**
 * Render the guide link on a line of its own.
 * @param props - the localizer.
 * @returns the link paragraph.
 */
export function ModelsGuideLink(props: ModelsGuideLinkProps): ReactNode {
  const { t } = props
  return (
    <p className={styles['guideNote']}>
      <a className={styles['guideLink']} href={t('modelsGuideUrl')} target="_blank" rel="noopener noreferrer">
        {t('modelsGuide')}
      </a>
    </p>
  )
}
