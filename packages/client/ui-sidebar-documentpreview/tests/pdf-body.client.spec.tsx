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
import { PdfBody, type PdfBodyProps } from '../src/client/pdf/pdf.tsx'
import { createPdfStore, type PdfState } from '../src/client/pdf/store.ts'
import { en, zh } from '../src/client/pdf/locales.ts'
import { LoadingIndicator } from '../src/client/LoadingIndicator.tsx'
import { PdfWorkerFailure } from '../src/client/pdf/errors.ts'
import { ZoomViewport } from '../src/client/zoom/ZoomViewport.tsx'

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

it('waits for the first page, hands the scrollport to the owner, and labels all pages in the active locale', async () => {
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
  expect(h.scrollportRef).toHaveBeenLastCalledWith(viewer.container)
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('50%')
  expect(viewer.preset).not.toHaveBeenCalled()
  viewer.initialize()
  expect(viewer.preset).toHaveBeenCalledExactlyOnceWith(0.5)
  expect(screen.getAllByRole('region').map(node => node.getAttribute('aria-label')))
    .toEqual(['PDF page 1', 'PDF page 2', 'PDF page 3'])
  view.rerender(<h.View t={makeTranslate(zh)} />)
  expect(screen.getByRole('region', { name: 'PDF 第 2 页' })).toBe(viewer.getPageView(1).div)
  view.unmount()
  expect(h.scrollportRef).toHaveBeenLastCalledWith(null)
  expectDisposed(viewer, load)
})

it('fits the first page on resize until a scale is chosen, and rechecks newly visible pages at a fixed scale', async () => {
  const h = harness()
  const load = nextLoad()
  render(<h.View />)
  const viewer = await load.show()
  const node = viewer.container
  viewer.initialize()
  const menu = screen.getByRole('button', { name: 'Choose zoom' })
  function changeWidth(value: number) {
    Object.defineProperty(node, 'clientWidth', { configurable: true, value })
    act(() => { resize(node) })
  }
  changeWidth(350)
  expect(viewer.currentScale).toBe(0.326)
  changeWidth(1300)
  expect(viewer.currentScale).toBe(1)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: '150%' }))
  expect(viewer.currentScale).toBe(1.5)
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 1.5 })
  changeWidth(0)
  viewer.update.mockClear()
  changeWidth(424)
  expect(viewer.currentScale).toBe(1.5)
  expect(viewer.update).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
  expect(viewer.currentScale).toBe(1.25)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(viewer.currentScale).toBe(0.4)
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 0.4 })
})

it('sets Fit width once to the page in view as an ordinary percentage that no longer follows the pane', async () => {
  const h = harness()
  const load = nextLoad()
  render(<h.View />)
  const viewer = await load.show(pdfDocument(2, [750, 1500]))
  viewer.initialize()
  await act(async () => { await viewer.loadPages() })
  const menu = screen.getByRole('button', { name: 'Choose zoom' })
  expect(menu.textContent).toContain('50%')
  // The reader has scrolled until the wider second page crosses the middle of the pane.
  const secondTop = vi.spyOn(viewer.getPageView(1).div, 'offsetTop', 'get').mockReturnValue(0)
  expect(viewer.currentScale).toBe(0.5)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(viewer.currentScale).toBe(0.25)
  expect(menu.textContent).toContain('25%')
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 0.25 })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1024)
  act(() => { resize(viewer.container) })
  expect(viewer.currentScale).toBe(0.25)
  secondTop.mockReturnValue(5000)
  fireEvent.click(menu)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fit width' }))
  expect(viewer.currentScale).toBe(1)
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

it('anchors Ctrl+wheel in offset coordinates and commits the viewer scale without another redraw', async () => {
  vi.useFakeTimers()
  const h = harness()
  const load = nextLoad()
  h.instance.actions.zoom(h.tabId, { kind: 'fixed', scale: 1.5 })
  render(<h.View />)
  const viewer = await load.show()
  viewer.initialize()
  expect(viewer.preset).toHaveBeenCalledExactlyOnceWith(1.5)
  const node = viewer.container
  Object.defineProperties(node, { offsetLeft: { value: 15 }, offsetTop: { value: 8 } })
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(210, 100, 524, 400))
  fireEvent.wheel(node, { ctrlKey: true, deltaY: -10, clientX: 250, clientY: 170 })
  expect(viewer.updateScale).toHaveBeenCalledExactlyOnceWith({ scaleFactor: 1.66 / 1.5, origin: [55, 78], drawingDelay: 400 })
  expect(viewer.currentScale).toBe(1.66)
  expect(screen.getByRole('button', { name: 'Choose zoom' }).textContent).toContain('166%')
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 1.5 })
  act(() => { vi.advanceTimersByTime(120) })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.zoom).toEqual({ kind: 'fixed', scale: 1.66 })
  expect(viewer.preset).toHaveBeenCalledExactlyOnceWith(1.5)
  expect(viewer.updateScale).toHaveBeenCalledOnce()
})

it('remembers the current page and restores it on the first scaled layout after remount', async () => {
  const h = harness()
  const first = nextLoad()
  const view = render(<h.View />)
  const viewer = await first.show()
  viewer.initialize()
  act(() => { viewer.options.eventBus.dispatch('pagechanging', { pageNumber: 2 }) })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.page).toBe(2)
  view.unmount()
  const second = nextLoad()
  render(<h.View />)
  const restored = await second.show()
  expect(restored.currentPageNumber).toBe(1)
  restored.initialize()
  expect(restored.currentPageNumber).toBe(2)
})

it('shows load failures and retries the same PDF bytes', async () => {
  const h = harness()
  const first = nextLoad()
  render(<h.View />)
  await act(async () => { first.reject(new Error('invalid PDF')) })
  expect(screen.getByRole('alert').textContent).toContain('Cannot display PDF: invalid PDF')
  const retry = nextLoad()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  const viewer = await retry.show()
  viewer.initialize()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('region', { name: 'PDF page 1' })).toBeTruthy()
  expect(open.mock.calls[1]![0]).toBe(open.mock.calls[0]![0])
})

it('explains password protection in the PDF locale', async () => {
  const h = harness()
  const load = nextLoad()
  render(<h.View />)
  const password = new Error('encrypted')
  password.name = 'PasswordException'
  await act(async () => { load.reject(password) })
  expect(screen.getByRole('alert').textContent).toContain(en.password)
})

it('detaches the viewer and explains a fatal Worker error after loading', async () => {
  const h = harness()
  const load = nextLoad()
  render(<h.View />)
  const viewer = await load.show()
  viewer.initialize()
  act(() => { open.mock.calls[0]![2](new PdfWorkerFailure(new MessageEvent('messageerror'))) })
  expect(screen.getByRole('alert').textContent).toContain(en.workerFailed)
  expectDisposed(viewer, load)
})

it('keeps healthy pages interactive when an individual page fails to load or render, and clears failed pages on reload or fatal failure', async () => {
  const h = harness()
  const first = nextLoad()
  const source = pdfDocument(3)
  const realGetPage = source.getPage.bind(source)
  vi.spyOn(source, 'getPage').mockImplementation(async (number) => {
    if (number === 2) throw new Error('corrupt page dictionary')
    return realGetPage(number)
  })
  const view = render(<h.View />)
  const viewer = await first.show(source)
  viewer.initialize()
  const bus = viewer.options.eventBus
  bus.dispatch('pagerendered', { pageNumber: 1, error: null })
  expect(screen.queryByRole('alert')).toBeNull()
  // Trigger both failure modes: getPage(2) rejection and pagerendered error on page 3.
  await act(async () => {
    await expect(viewer.document!.getPage(2)).rejects.toThrow('corrupt page dictionary')
    bus.dispatch('pagerendered', { pageNumber: 3, error: 'bad stream' })
  })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toEqual([2, 3])
  expect(viewer.getPageView(0).div.hasAttribute('data-pdf-page-failed')).toBe(false)
  expect(viewer.getPageView(1).div.hasAttribute('data-pdf-page-failed')).toBe(true)
  expect(viewer.getPageView(1).div.getAttribute('aria-label')).toBe('PDF page 2 could not be displayed')
  expect(viewer.getPageView(2).div.hasAttribute('data-pdf-page-failed')).toBe(true)
  expect(viewer.getPageView(2).div.getAttribute('aria-label')).toBe('PDF page 3 could not be displayed')
  // Zooming and locale changes preserve failed-page state and re-label failed pages cleanly.
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toEqual([2, 3])
  view.rerender(<h.View t={makeTranslate(zh)} />)
  expect(viewer.getPageView(1).div.getAttribute('aria-label')).toBe('PDF 第 2 页无法显示')
  // A fatal Worker failure tears down the viewer, clears failedPages, and shows the document-level error with Retry.
  act(() => { open.mock.calls[0]![2](new PdfWorkerFailure(new MessageEvent('messageerror'))) })
  expect(screen.getByRole('alert').textContent).toContain(zh.workerFailed)
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toBeUndefined()
  expectDisposed(viewer, first)
  const retry = nextLoad()
  fireEvent.click(screen.getByRole('button', { name: zh.retry }))
  const replacement = await retry.show()
  replacement.initialize()
  bus.dispatch('pagerendered', { pageNumber: 2, error: new Error('late') })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toBeUndefined()
  expect(screen.getByRole('region', { name: 'PDF 第 2 页' })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(open.mock.calls[1]![0]).toBe(open.mock.calls[0]![0])
})

it('shows a document-level error when the first page cannot be loaded', async () => {
  const h = harness()
  const load = nextLoad()
  const source = pdfDocument(2)
  vi.spyOn(source, 'getPage').mockRejectedValueOnce('first page corrupt')
  render(<h.View />)
  await act(async () => { load.resolve(source) })
  expect(screen.getByRole('alert').textContent).toContain('Cannot display PDF: first page corrupt')
  expect(PDFViewer.created).not.toHaveBeenCalled()
})

it('clears failed pages when the document bytes are replaced', async () => {
  const h = harness()
  const first = nextLoad()
  const view = render(<h.View />)
  const viewer = await first.show()
  viewer.initialize()
  act(() => { viewer.options.eventBus.dispatch('pagerendered', { pageNumber: 2, error: 'bad' }) })
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toEqual([2])
  const second = nextLoad()
  view.rerender(<h.View data="replacement" />)
  expect(h.instance.getSnapshot().byTab[h.tabId]?.failedPages).toBeUndefined()
  await second.show()
})

it('disposes on content replacement and tab closure, independently of a second preview', async () => {
  const a = harness()
  const b = harness()
  const first = nextLoad()
  const left = render(<a.View />)
  const previous = await first.show()
  previous.initialize()
  const other = nextLoad()
  render(<b.View />)
  const right = await other.show()
  right.initialize()
  const second = nextLoad()
  left.rerender(<a.View data="new" />)
  expectDisposed(previous, first)
  const replacement = await second.show()
  replacement.initialize()
  act(() => { a.controller.abort() })
  expectDisposed(replacement, second)
  act(() => { a.instance.actions.zoom(a.tabId, { kind: 'fixed', scale: 2 }) })
  act(() => { right.options.eventBus.dispatch('pagechanging', { pageNumber: 3 }) })
  expect(b.instance.getSnapshot().byTab[b.tabId]?.page).toBe(3)
  expect(a.instance.getSnapshot().byTab[a.tabId]?.page).toBe(1)
  expect(right.setDocument).not.toHaveBeenCalledWith(null)
  expect(other.dispose).not.toHaveBeenCalled()
  expect(screen.getAllByRole('region')).toHaveLength(3)
  left.unmount()
  expect(second.dispose).toHaveBeenCalledOnce()
})

it('ignores a superseded document, its Worker errors and a page measurement that completes too late', async () => {
  const h = harness()
  const stale = nextLoad()
  const view = render(<h.View />)
  const measuring = nextLoad()
  view.rerender(<h.View data="second" />)
  const firstPage = Promise.withResolvers<PDFPageProxy>()
  const document = pdfDocument()
  vi.spyOn(document, 'getPage').mockReturnValueOnce(firstPage.promise)
  await act(async () => { measuring.resolve(document) })
  const current = nextLoad()
  view.rerender(<h.View data="third" />)
  const viewer = await current.show(pdfDocument(2))
  viewer.initialize()
  await act(async () => {
    stale.resolve(pdfDocument(99))
    open.mock.calls[0]![2](new PdfWorkerFailure(new ErrorEvent('error')))
    firstPage.resolve(await document.getPage(1))
  })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getAllByRole('region')).toHaveLength(2)
})
