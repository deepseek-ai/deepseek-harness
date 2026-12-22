/** Native controls, font warnings, and nested PDF notices in the owning document toolbar. */
import type { ReactNode } from 'react'
import type { PropsLocale, PropsRuntime, PropsStore, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { OfficeStore } from './store.ts'
import { FontNotice } from './FontNotice.tsx'

/** Office toolbar inputs share the body’s conversion result and forward nested PDF notices. */
export type OfficeFontActionProps = PropsRuntime<'sidebar.right.tab.document.action'>
  & PropsStore<OfficeStore> & PropsLocale<'sidebarOffice'>
  & PropsRenderSlots<'sidebar.right.tab.document.office.native.action' | 'sidebar.right.tab.document.office.pdf.action'>

/**
 * Show native actions, font details, and forwarded PDF page notices for the loaded Office revision.
 * @param props - toolbar revision, tab reader, Office store, document portal, and localized copy.
 * @returns native header controls, any settled conversion font warning, and forwarded PDF warnings.
 */
export function OfficeFontAction({ content, useTabInfo, useStore, useDocumentPortal, t, renderSlot }: OfficeFontActionProps): ReactNode {
  const { tab } = useTabInfo()
  const held = useStore(state => state.byTab[tab.id])
  const Portal = useDocumentPortal()
  return <>
    {renderSlot('sidebar.right.tab.document.office.native.action', { content }, {
      hookContext: useTabInfo,
    })}
    {content.kind === 'renderer' && held?.revision === content.revision && held.file !== undefined && 'missingFonts' in held.file
      && <FontNotice key={content.revision} fonts={held.file.missingFonts} t={t} Portal={Portal} />}
    {renderSlot('sidebar.right.tab.document.office.pdf.action', { content }, {
      entryKey: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office', hookContext: useTabInfo,
    })}
  </>
}
