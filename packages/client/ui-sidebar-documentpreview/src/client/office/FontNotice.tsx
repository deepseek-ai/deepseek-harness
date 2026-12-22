/** Toolbar warning and non-modal details for the current preview’s missing fonts. */
import type { ReactNode } from 'react'
import type { GlobalStandardProps, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { WarningNotice } from '../WarningNotice.tsx'

/** Notice inputs supplied by the document owner and Office locale registration. */
export type FontNoticeProps = PropsLocale<'sidebarOffice'> & {
  readonly fonts: readonly string[]
  /** Portal that places the details in the application document's body. */
  readonly Portal: ReturnType<GlobalStandardProps['useDocumentPortal']>
}

/**
 * Show a warning while fonts are unavailable for the current preview.
 * @param props - missing font families, localized copy, and the document portal for the details.
 * @returns a warning button and its anchored details, or nothing when fonts are available.
 */
export function FontNotice({ fonts, t, Portal }: FontNoticeProps): ReactNode {
  if (fonts.length === 0) return null
  return <WarningNotice
    items={fonts}
    triggerLabel={t('viewMissingFonts', { count: fonts.length })}
    title={t('missingFontsTitle')}
    description={t('missingFontsDescription')}
    countLabel={t('missingFontsCount', { count: fonts.length })}
    closeLabel={t('closeDetails')}
    marker="office-font"
    Portal={Portal}
  />
}
