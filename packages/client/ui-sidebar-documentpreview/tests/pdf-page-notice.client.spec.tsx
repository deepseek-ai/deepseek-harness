// @vitest-environment jsdom
/** Toolbar notice for corrupted PDF pages, both standalone and forwarded through Office. */
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import { PdfPageNoticeAction, type PdfPageNoticeActionProps } from '../src/client/pdf/PageNotice.tsx'
import { createPdfStore, type PdfState } from '../src/client/pdf/store.ts'
import { en as pdfEn, zh as pdfZh } from '../src/client/pdf/locales.ts'
import { OfficeFontAction, type OfficeFontActionProps } from '../src/client/office/OfficeFontAction.tsx'
import { createOfficeStore, type OfficeState } from '../src/client/office/store.ts'
import { en as officeEn } from '../src/client/office/locales.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const Portal = createDocumentPortal(document)
const TAB_ID = 'pdf-tab' as TabId

function renderNotice(initial?: readonly number[], t = makeTranslate(pdfEn)) {
  const store = createPdfStore().create()
  const subscribe = (listener: () => void) => store.subscribe(listener)
  const snapshot = () => store.getSnapshot()
  const useStore = <T,>(selector: (state: PdfState) => T): T => selector(useSyncExternalStore(subscribe, snapshot))
  if (initial !== undefined) {
    for (const page of initial) store.actions.failPage(TAB_ID, page)
  }
  const props = {
    content: { kind: 'bytes', data: new Uint8Array() },
    useTabInfo: () => ({ tab: { id: TAB_ID, signal: new AbortController().signal } }),
    useStore, actions: store.actions, useDocumentPortal: () => Portal, t,
  } as unknown as PdfPageNoticeActionProps
  const view = render(<PdfPageNoticeAction {...props} />)
  return { store, view }
}

it('shows nothing when no pages failed and lists failed pages in an anchored popover once reported', () => {
  const { store, view } = renderNotice()
  expect(view.container.childElementCount).toBe(0)
  act(() => {
    store.actions.failPage(TAB_ID, 5)
    store.actions.failPage(TAB_ID, 2)
  })
  const trigger = screen.getByRole('button', { name: makeTranslate(pdfEn)('viewFailedPages', { count: 2 }) })
  expect(trigger.closest('[data-pdf-page-warning]')).not.toBeNull()
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: pdfEn.failedPagesTitle })
  expect(dialog.textContent).toContain('PDF page 2')
  expect(dialog.textContent).toContain('PDF page 5')
  // Clearing failed pages removes the notice and closes the dialog so a later failure starts closed.
  act(() => { store.actions.clearFailedPages(TAB_ID) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(view.container.childElementCount).toBe(0)
  act(() => { store.actions.failPage(TAB_ID, 4) })
  expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('supports empty failed-page arrays and localized Chinese copy', () => {
  const emptyProps = {
    content: { kind: 'bytes', data: new Uint8Array() },
    useTabInfo: () => ({ tab: { id: TAB_ID, signal: new AbortController().signal } }),
    useStore: (selector: (state: PdfState) => unknown) => selector({ byTab: { [TAB_ID]: { page: 1, failedPages: [] } } }),
    useDocumentPortal: () => Portal, t: makeTranslate(pdfZh),
  } as unknown as PdfPageNoticeActionProps
  const emptyView = render(<PdfPageNoticeAction {...emptyProps} />)
  expect(emptyView.container.childElementCount).toBe(0)
  emptyView.unmount()

  renderNotice([2], makeTranslate(pdfZh))
  fireEvent.click(screen.getByRole('button', { name: makeTranslate(pdfZh)('viewFailedPages', { count: 1 }) }))
  const dialog = screen.getByRole('dialog', { name: pdfZh.failedPagesTitle })
  expect(dialog.textContent).toContain('PDF 第 2 页')
})

it('forwards PDF page warnings through OfficeFontAction alongside missing-font notices', () => {
  const office = createOfficeStore().create()
  const pdf = createPdfStore().create()
  office.actions.complete(TAB_ID, 1, {
    data: new Uint8Array([37, 80, 68, 70]), version: 'v1', absolutePath: '/doc.docx',
    offset: 0, eof: true, bytes: 4, generation: 'g1' as never, missingFonts: ['Missing Serif'],
  })
  pdf.actions.failPage(TAB_ID, 3)
  const useOffice = <T,>(selector: (state: OfficeState) => T): T =>
    selector(useSyncExternalStore(listener => office.subscribe(listener), () => office.getSnapshot()))
  const usePdf = <T,>(selector: (state: PdfState) => T): T =>
    selector(useSyncExternalStore(listener => pdf.subscribe(listener), () => pdf.getSnapshot()))
  const useTabInfo = () => ({ tab: { id: TAB_ID, signal: new AbortController().signal } })
  const content = { kind: 'renderer', revision: 1, loaded: () => {}, failed: () => {}, reload: () => {} } as const
  render(<OfficeFontAction {...{
    content, useTabInfo, useStore: useOffice, actions: office.actions,
    useDocumentPortal: () => Portal, t: makeTranslate(officeEn),
    renderSlot: (name: string, input: { content: typeof content }, options?: { entryKey?: string; hookContext?: typeof useTabInfo }) => {
      if (name !== 'sidebar.right.tab.document.office.pdf.action') return null
      expect(options?.entryKey).toBe('@deepseek-ai/dsh-client-ui-sidebar-documentpreview/office')
      return <PdfPageNoticeAction {...{
        ...input, useTabInfo: options?.hookContext ?? useTabInfo, useStore: usePdf, actions: pdf.actions,
        useDocumentPortal: () => Portal, t: makeTranslate(pdfEn),
      } as unknown as PdfPageNoticeActionProps} />
    },
  } as unknown as OfficeFontActionProps} />)
  expect(document.querySelector('[data-office-font-warning]')).not.toBeNull()
  expect(document.querySelector('[data-pdf-page-warning]')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: makeTranslate(pdfEn)('viewFailedPages', { count: 1 }) }))
  expect(screen.getByRole('dialog', { name: pdfEn.failedPagesTitle }).textContent).toContain('PDF page 3')
})
