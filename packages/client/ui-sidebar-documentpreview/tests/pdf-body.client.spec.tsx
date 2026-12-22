// @vitest-environment jsdom
/** Tab-local PDF state, loading and interaction with a controlled PDF.js viewer. */
import { useMemo, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { openPdf } from '../src/client/pdf/runtime.ts'
import { mockResize, pdfDocument, PDFViewer } from './pdf-viewer-fixture.ts'

const open = vi.hoisted(() => vi.fn<typeof openPdf>())
vi.mock('../src/client/pdf/runtime.ts', () => ({ openPdf: open }))
vi.mock('pdfjs-dist', () => import('./pdf-viewer-fixture.ts'))
vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => import('./pdf-viewer-fixture.ts'))
import type { DocumentBodyOwner } from '../src/client/document/contract.ts'
import { PdfBody, type PdfBodyProps } from '../src/client/pdf/pdf.tsx'
import { pdfBodyDefinition } from '../src/client/pdf/index.ts'
import { createPdfStore, type PdfState } from '../src/client/pdf/store.ts'
import { en, zh } from '../src/client/pdf/locales.ts'
import { LoadingIndicator } from '../src/client/LoadingIndicator.tsx'
import { PdfWorkerFailure } from '../src/client/pdf/errors.ts'
import { TextPreview, type TextPreviewProps } from '../src/client/TextPreview.tsx'
import { ZoomViewport } from '../src/client/zoom/ZoomViewport.tsx'
import { byteResult, harness as previewHarness, settle, TAB_ID } from './fixtures.client.ts'

let resize: ReturnType<typeof mockResize>
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(524)
  resize = mockResize()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  PDFViewer.created.mockClear()
  open.mockReset()
})

function nextLoad() {
  const pending = Promise.withResolvers<PDFDocumentProxy>()
  const dispose = vi.fn(async () => {})
  open.mockReturnValueOnce({ document: pending.promise, dispose })
  return {
    ...pending, dispose,
    async show(document = pdfDocument()) {
      await act(async () => { pending.resolve(document) })
      return PDFViewer.created.mock.lastCall![0]
    },
  }
}

function harness() {
  const instance = createPdfStore().create()
  const controller = new AbortController()
  const tabId = 'pdf-tab' as TabId
  const scrollportRef = vi.fn()
  const retainTab = vi.fn()
  const english = makeTranslate(en)
  const subscribe = (listener: () => void) => instance.subscribe(listener)
  const snapshot = () => instance.getSnapshot()
  function useStore<T>(selector: (state: PdfState) => T): T {
    return selector(useSyncExternalStore(subscribe, snapshot))
  }
  function View({ data = 'one', text = false, t = english }: { data?: string; text?: boolean; t?: typeof english }) {
    const bytes = useMemo(() => new TextEncoder().encode(data), [data])
    const props = {
      resourceAddress: 'dsh-resource://file/session/s/report.pdf', wrap: false,
      content: text ? { kind: 'text', text: '', pages: [], eof: true } : { kind: 'bytes', data: bytes },
      useTabInfo: () => ({ tab: { id: tabId, signal: controller.signal } }),
      useStore, actions: instance.actions, retainTab, t, scrollportRef, ZoomViewport,
    } as PdfBodyProps
    return <PdfBody {...props} loading={<LoadingIndicator label={en.loading} />} />
  }
  return { instance, controller, tabId, scrollportRef, View }
}

function expectDisposed(viewer: PDFViewer, load: ReturnType<typeof nextLoad>): void {
  expect(viewer.setDocument).toHaveBeenLastCalledWith(null)
  expect(load.dispose).toHaveBeenCalledOnce()
  expect(viewer.setDocument.mock.invocationCallOrder.at(-1)).toBeLessThan(load.dispose.mock.invocationCallOrder[0]!)
}

it('reports non-byte content and does not load a closed tab', () => {
  const h = harness()
  const view = render(<h.View text />)
  expect(screen.getByRole('alert').textContent).toBe(en.unsupported)
  h.controller.abort()
  view.rerender(<h.View />)
  expect(open).not.toHaveBeenCalled()
})

it('waits for the first page, keeps scroll ownership local, and labels all pages in the active locale', async () => {
  const h = harness()
  const load = nextLoad()
  const view = render(<h.View />)
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  const first = Promise.withResolvers<PDFPageProxy>()
  const source = pdfDocument()
  const page = await source.getPage(1)
  vi.spyOn(source, 'getPage').mockReturnValueOnce(first.promise)
  await act(async () => { load.resolve(source) })
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  expect(PDFViewer.created).not.toHaveBeenCalled()
  await act(async () => { first.resolve(page) })
  const viewer = PDFViewer.created.mock.lastCall![0]
  expect(viewer.document?.numPages).toBe(3)
  expect(viewer.options.viewer.parentElement).toBe(viewer.container)
  expect(h.scrollportRef).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('50%')
  expect(viewer.preset).not.toHaveBeenCalled()
  viewer.initialize()
  expect(viewer.preset).toHaveBeenCalledExactlyOnceWith(0.5)
  expect(screen.getAllByRole('region').map(node => node.getAttribute('aria-label')))
    .toEqual(['PDF page 1', 'PDF page 2', 'PDF page 3'])
  view.rerender(<h.View t={makeTranslate(zh)} />)
  expect(screen.getByRole('region', { name: 'PDF 第 2 页' })).toBe(viewer.getPageView(1).div)
  view.unmount()
  expectDisposed(viewer, load)
})

it('fits on resize until a scale is chosen, commits Fit width (including sub-10% ultra-wide pages), and anchors Ctrl+wheel', async () => {
  const h = harness()
  const load = nextLoad()
  render(<h.View />)
  const viewer = await load.show(pdfDocument(2, [750, 5250]))
  const node = viewer.container
  viewer.initialize()
  await act(async () => { await viewer.loadPages() })
  vi.useFakeTimers()
  const menu = screen.getByRole('button', { name: 'Choose zoom' })
  function changeWidth(value: number) {
    Object.defineProperty(node, 'clientWidth', { configurable: true, value })
    act(() => { resize(node) })
  }
  changeWidth(350)
  expect(viewer.currentScale).toBe(0.326)
  changeWidth(524)
  expect(viewer.currentScale).toBe(0.5)

  // Fit width locks in the fixed scale of the page crossing the pane midpoint, including <10% ultra-wide pages.
  const secondTop = vi.spyOn(viewer.getPageView(1).div, 'offsetTop', 'get').mockReturnValue(0)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(viewer.currentScale).toBeCloseTo(500 / 7000)
  expect(menu.textContent).toContain('7%')
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 500 / 7000 })
  changeWidth(1024)
  expect(viewer.currentScale).toBeCloseTo(500 / 7000)
  secondTop.mockReturnValue(5000)

  // Preset selection and Ctrl+wheel offset anchoring update scale without redundant redraws.
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: '150%' }))
  expect(viewer.currentScale).toBe(1.5)
  viewer.preset.mockClear()
  Object.defineProperties(node, { offsetLeft: { value: 15 }, offsetTop: { value: 8 } })
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(210, 100, 524, 400))
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -10, clientX: 250, clientY: 170 })
  expect(viewer.updateScale).toHaveBeenCalledExactlyOnceWith({ scaleFactor: 1.66 / 1.5, origin: [55, 78], drawingDelay: 400 })
  act(() => { vi.advanceTimersByTime(120) })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 1.66 })
  expect(viewer.preset).not.toHaveBeenCalled()
})

it('keeps the chosen scale when Fit width is chosen before a hidden pane has a viewer to measure', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0)
  const h = harness()
  h.instance.actions.zoom(h.tabId, { kind: 'fixed', scale: 1.5 })
  const load = nextLoad()
  render(<h.View />)
  await act(async () => { load.resolve(pdfDocument()) })
  expect(PDFViewer.created).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Choose zoom' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 1.5 })
})

it('remembers the PDF reading anchor and preloads the saved target page across remounts and reloads, including when damaged', async () => {
  const h = harness()
  const first = nextLoad()
  const view = render(<h.View />)
  const viewer = await first.show(pdfDocument(3, [750, 1500, 750]))
  viewer.initialize()
  viewer.container.scrollTop = 240
  viewer.container.scrollLeft = 90
  act(() => { viewer.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 2, top: 610, left: 140 } }) })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.position).toEqual({ page: 2, top: 610, left: 140 })
  view.unmount()

  const second = nextLoad()
  const remounted = render(<h.View />)
  const restored = await second.show(pdfDocument(3, [750, 1500, 750]))
  restored.initialize()
  expect(restored.currentPageNumber).toBe(2)
  expect(restored.getPageView(1).pdfPage).not.toBeNull()

  const reloadDoc = pdfDocument(3)
  const realGetPage = reloadDoc.getPage.bind(reloadDoc)
  vi.spyOn(reloadDoc, 'getPage').mockImplementation(async (page) => {
    if (page === 2) throw new Error('corrupt reloaded page')
    return realGetPage(page)
  })
  const third = nextLoad()
  remounted.rerender(<h.View data="reloaded" />)
  const damaged = await third.show(reloadDoc)
  damaged.initialize()
  expect(damaged.getPageView(1).div.hasAttribute('data-pdf-page-failed')).toBe(true)
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toEqual([2])
})

it('surfaces document-level load, first-page, password, and Worker failures with retry while isolating single-page failures', async () => {
  const h = harness()
  const first = nextLoad()
  const view = render(<h.View />)
  await act(async () => { first.reject(new Error('invalid PDF')) })
  expect(screen.getByRole('alert').textContent).toContain('Cannot display PDF: invalid PDF')

  // First-page non-Error rejection stays document-level without mounting PDFViewer.
  const brokenFirst = nextLoad()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const brokenFirstDoc = pdfDocument(2)
  vi.spyOn(brokenFirstDoc, 'getPage').mockRejectedValueOnce('first page corrupt')
  await act(async () => { brokenFirst.resolve(brokenFirstDoc) })
  expect(screen.getByRole('alert').textContent).toContain('Cannot display PDF: first page corrupt')
  expect(PDFViewer.created).not.toHaveBeenCalled()

  // PasswordException uses localized password copy.
  const encrypted = nextLoad()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const password = new Error('encrypted')
  password.name = 'PasswordException'
  await act(async () => { encrypted.reject(password) })
  expect(screen.getByRole('alert').textContent).toContain(en.password)

  // Healthy pages stay interactive when page 2/3 fail; fatal Worker failure and byte replacement clear failedPages.
  const live = nextLoad()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const viewer = await live.show(pdfDocument(3))
  viewer.initialize()
  act(() => { viewer.options.eventBus.dispatch('pagerendered', { pageNumber: 2, error: 'bad stream' }) })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toEqual([2])
  view.rerender(<h.View t={makeTranslate(zh)} />)
  expect(viewer.getPageView(1).div.getAttribute('aria-label')).toBe('PDF 第 2 页无法显示')
  act(() => { open.mock.calls[3]![2](new PdfWorkerFailure(new MessageEvent('messageerror'))) })
  expect(screen.getByRole('alert').textContent).toContain(zh.workerFailed)
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toBeUndefined()
  expectDisposed(viewer, live)

  const recovered = nextLoad()
  fireEvent.click(screen.getByRole('button', { name: zh.retry }))
  const replacement = await recovered.show()
  replacement.initialize()
  expect(open.mock.calls[4]![0]).toBe(open.mock.calls[0]![0])
})

it('disposes independently across tabs and ignores superseded documents, late Worker errors, and aborted scale callbacks', async () => {
  const a = harness()
  const b = harness()
  const stale = nextLoad()
  const left = render(<a.View />)
  const measuring = nextLoad()
  left.rerender(<a.View data="second" />)
  const firstPage = Promise.withResolvers<PDFPageProxy>()
  const midDoc = pdfDocument()
  vi.spyOn(midDoc, 'getPage').mockReturnValueOnce(firstPage.promise)
  await act(async () => { measuring.resolve(midDoc) })
  const current = nextLoad()
  left.rerender(<a.View data="third" />)
  const leftViewer = await current.show(pdfDocument(2))
  leftViewer.initialize()
  await act(async () => {
    stale.resolve(pdfDocument(99))
    open.mock.calls[0]![2](new PdfWorkerFailure(new ErrorEvent('error')))
    firstPage.resolve(await midDoc.getPage(1))
  })
  expect(screen.queryByRole('alert')).toBeNull()

  const rightLoad = nextLoad()
  render(<b.View />)
  const rightViewer = await rightLoad.show()
  rightViewer.initialize()
  act(() => { a.controller.abort() })
  expectDisposed(leftViewer, current)
  // Aborted tab ignores late zoom updates while sibling preview remains active.
  act(() => { a.instance.actions.zoom(a.tabId, { kind: 'fixed', scale: 2 }) })
  rightViewer.container.scrollTop = 100
  act(() => { rightViewer.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 3, top: 480, left: 0 } }) })
  expect(b.instance.getSnapshot().byTab[b.tabId]?.position).toEqual({ page: 3, top: 480 })
  expect(rightViewer.setDocument).not.toHaveBeenCalledWith(null)
  left.unmount()
})

it('does not let TextPreview record or replay pixel scrollTop when a mounted PDF tab is revealed again', async () => {
  const outer = previewHarness({}, TAB_ID, 'dsh-resource://file/session/s-1/work/report.pdf')
  outer.bytes.mockResolvedValue(byteResult(new TextEncoder().encode('%PDF-1.4')))
  const pdfStore = createPdfStore().create()
  const subscribe = (listener: () => void) => pdfStore.subscribe(listener)
  const snapshot = () => pdfStore.getSnapshot()
  const usePdfStore = <T,>(selector: (state: PdfState) => T): T => selector(useSyncExternalStore(subscribe, snapshot))
  const definition = pdfBodyDefinition(() => 'PDF')
  const english = makeTranslate(en)
  const compose = (revision: number): TextPreviewProps => {
    const base = outer.props({ revision })
    return {
      ...base,
      useDocumentPreviews: selector => selector([definition]),
      renderSlot: ((name: string, owner: unknown) => {
        if (name !== 'sidebar.right.tab.document') return null
        const props: PdfBodyProps = {
          ...base, ...(owner as DocumentBodyOwner),
          useStore: usePdfStore, actions: pdfStore.actions, retainTab: () => {}, t: english, ZoomViewport,
        }
        return <PdfBody {...props} loading={<LoadingIndicator label={en.loading} />} />
      }) as TextPreviewProps['renderSlot'],
    }
  }
  const load = nextLoad()
  const view = render(<TextPreview {...compose(1)} />)
  await settle()
  const viewer = await load.show(pdfDocument(2))
  viewer.initialize()
  const menu = screen.getByRole('button', { name: 'Choose zoom' })
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: '200%' }))
  viewer.container.scrollTop = 1374
  fireEvent.scroll(viewer.container)
  expect(outer.instance.getSnapshot().byTab[TAB_ID]?.scrollTop).toBe(0)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: '25%' }))
  viewer.container.scrollTop = 0
  fireEvent.scroll(viewer.container)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: '100%' }))
  expect(viewer.container.scrollTop).toBe(0)
  view.rerender(<TextPreview {...compose(2)} />)
  await settle()
  expect(viewer.container.scrollTop).toBe(0)
})
