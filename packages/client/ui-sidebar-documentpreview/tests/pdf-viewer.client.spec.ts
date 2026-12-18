// @vitest-environment jsdom
/** PDF.js integration, including requests that outlive the page views consuming them. */
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { mockResize, pdfDocument, PDFViewer } from './pdf-viewer-fixture.ts'

vi.mock('pdfjs-dist', () => import('./pdf-viewer-fixture.ts'))
vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => import('./pdf-viewer-fixture.ts'))
import { PreviewViewer } from '../src/client/pdf/viewer.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  PDFViewer.created.mockClear()
})

function mount(source = pdfDocument(), page = 1) {
  const resize = mockResize()
  const container = document.createElement('div')
  const viewer = document.createElement('div')
  container.append(viewer)
  document.body.append(container)
  onTestFinished(() => { container.remove() })
  const width = vi.spyOn(container, 'clientWidth', 'get').mockReturnValue(700)
  const onPage = vi.fn<(page: number) => void>()
  const onPageFailure = vi.fn<(page: number) => void>()
  const preview = new PreviewViewer(viewer, source, {
    page, zoom: 0.66, pageLabel: number => `Sheet ${number}`, failedPageLabel: number => `Broken sheet ${number}`,
    onPage, onPageFailure,
  })
  const pdf = PDFViewer.created.mock.lastCall![0]
  onTestFinished(() => { if (pdf.document !== null) preview.destroy() })
  return { preview, pdf, width, onPage, onPageFailure, resize: () => { resize(container) } }
}

it('keeps native selection and annotation appearances without loading the PDF.js locale or overriding bitmap limits', async () => {
  const { pdf } = mount()
  expect(pdf.options).toMatchObject({
    annotationMode: 1, annotationEditorMode: -1, enableAutoLinking: false, enableSelectionRendering: false,
  })
  const icon = new URL(`${pdf.options.imageResourcesPath}annotation-note.svg`)
  expect(icon.protocol).toBe('data:')
  expect(icon.hash).toBe('#annotation-note.svg')
  for (const key of ['textLayerMode', 'maxCanvasPixels', 'maxCanvasDim', 'capCanvasAreaFactor', 'enableDetailCanvas']) {
    expect(pdf.options).not.toHaveProperty(key)
  }
  const l10n = pdf.options.l10n!
  expect(l10n.getLanguage()).toBe(document.documentElement.lang)
  expect(l10n.getDirection()).toBe(document.documentElement.dir)
  await expect(l10n.get('pdfjs-page-landmark', undefined, 'Page')).resolves.toBe('')
  await l10n.translate(pdf.container)
  l10n.pause()
  await l10n.translateOnce(pdf.options.viewer)
  l10n.resume()
  await l10n.destroy()
})

it('holds the latest scale until a hidden preview is measurable and clamps an obsolete page number', () => {
  const { pdf, preview, width, resize } = mount(pdfDocument(3), 10)
  resize()
  preview.applyZoom(1.25)
  width.mockReturnValue(0)
  pdf.initialize()
  resize()
  expect(pdf.preset).not.toHaveBeenCalled()
  width.mockReturnValue(700)
  resize()
  expect(pdf.preset).toHaveBeenCalledExactlyOnceWith(1.25)
  expect(pdf.currentPageNumber).toBe(3)
  expect(pdf.update).toHaveBeenCalledOnce()
  preview.destroy()
  resize()
  expect(pdf.update).toHaveBeenCalledOnce()
})

it('fits the page crossing the middle of the pane at any current scale, and never above actual size', async () => {
  const { preview, pdf, width } = mount(pdfDocument(3, [750, 1500, 150]))
  width.mockReturnValue(524)
  vi.spyOn(pdf.container, 'clientHeight', 'get').mockReturnValue(800)
  expect(preview.fitZoom(24)).toBeUndefined()
  pdf.initialize()
  await pdf.loadPages()
  const tops = [12, 300, 1700]
  tops.forEach((_, index) => { vi.spyOn(pdf.getPageView(index).div, 'offsetTop', 'get').mockImplementation(() => tops[index]!) })
  // The short first page stays current in PDF.js while the second page fills most of the pane.
  expect(preview.fitZoom(24)).toBe(0.25)
  preview.applyZoom(2)
  expect(preview.fitZoom(24)).toBe(0.25)
  tops[1] = 500
  expect(preview.fitZoom(24)).toBe(0.5)
  pdf.container.scrollTop = 1400
  expect(preview.fitZoom(24)).toBe(1)
  // In single-page scrolling only the page in view is attached; the others report no offset.
  tops[0] = tops[2] = 0
  pdf.getPageView(0).div.remove()
  pdf.getPageView(2).div.remove()
  expect(preview.fitZoom(24)).toBe(0.25)
})

it('keeps an axis at its start when a preset changes the scale, and leaves a scrolled axis where PDF.js puts it', () => {
  const { preview, pdf } = mount()
  pdf.initialize()
  // PDF.js scrolls to keep the top-left visible point in place.
  pdf.preset.mockImplementation(() => { pdf.container.scrollTop += 7; pdf.container.scrollLeft += 7 })
  pdf.container.scrollLeft = 30
  preview.applyZoom(0.5)
  expect([pdf.container.scrollTop, pdf.container.scrollLeft]).toEqual([0, 37])
  pdf.container.scrollTop = 90
  pdf.container.scrollLeft = 0
  preview.applyZoom(0.25)
  expect([pdf.container.scrollTop, pdf.container.scrollLeft]).toEqual([97, 0])
})

it('stops reporting pages once detached, without a signal that would end the selection listener shared by other previews', () => {
  const { preview, pdf, onPage } = mount()
  // PDF.js binds the one selection listener for every viewer's text layers to the first viewer's abortSignal.
  expect(pdf.options).not.toHaveProperty('abortSignal')
  pdf.initialize()
  pdf.options.eventBus.dispatch('pagechanging', { pageNumber: 2 })
  preview.destroy()
  pdf.options.eventBus.dispatch('pagechanging', { pageNumber: 3 })
  expect(onPage).toHaveBeenCalledExactlyOnceWith(2)
})

it('re-applies a saved page after pagesloaded without letting placeholder-size pagechanging overwrite it', async () => {
  const { pdf, onPage, width, resize } = mount(pdfDocument(3), 3)
  pdf.initialize()
  expect(pdf.currentPageNumber).toBe(3)
  // Resize before pagesloaded keeps the restore pending; layout expansion shifting back to page 1 is ignored.
  resize()
  pdf.currentPageNumber = 1
  pdf.options.eventBus.dispatch('pagechanging', { pageNumber: 1 })
  expect(onPage).not.toHaveBeenCalled()
  // Hiding the pane before pagesloaded defers the final restore until it becomes visible again.
  width.mockReturnValue(0)
  await pdf.loadPages()
  expect(pdf.currentPageNumber).toBe(1)
  width.mockReturnValue(700)
  resize()
  expect(pdf.currentPageNumber).toBe(3)
  // Subsequent reader scrolling reports normally.
  pdf.options.eventBus.dispatch('pagechanging', { pageNumber: 2 })
  expect(onPage).toHaveBeenCalledExactlyOnceWith(2)
})

it('cancels a pending page restore on user input and restores immediately when pagesloaded already settled while hidden', async () => {
  const interactive = mount(pdfDocument(3), 3)
  interactive.pdf.initialize()
  interactive.pdf.currentPageNumber = 2
  interactive.pdf.container.dispatchEvent(new WheelEvent('wheel'))
  interactive.pdf.options.eventBus.dispatch('pagechanging', { pageNumber: 2 })
  expect(interactive.onPage).toHaveBeenCalledExactlyOnceWith(2)
  await interactive.pdf.loadPages()
  expect(interactive.pdf.currentPageNumber).toBe(2)

  const hidden = mount(pdfDocument(3), 3)
  hidden.width.mockReturnValue(0)
  hidden.pdf.initialize()
  await hidden.pdf.loadPages()
  expect(hidden.pdf.currentPageNumber).toBe(1)
  hidden.width.mockReturnValue(700)
  hidden.resize()
  expect(hidden.pdf.currentPageNumber).toBe(3)
  hidden.pdf.options.eventBus.dispatch('pagechanging', { pageNumber: 2 })
  expect(hidden.onPage).toHaveBeenCalledExactlyOnceWith(2)
})

it('forwards document values, getters and methods with their original receiver and reports page load failures once', async () => {
  const page = await pdfDocument().getPage(1)
  const failure = new Error('page is unavailable')
  class Source {
    #data = new Uint8Array([1, 2])
    readonly fingerprints = ['fixture', null]
    readonly getPage = vi.fn<PDFDocumentProxy['getPage']>()
      .mockResolvedValueOnce(page)
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure)
    get numPages() { return this.#data.length }
    async getData() { return this.#data }
  }
  const source: Pick<PDFDocumentProxy, 'numPages' | 'getPage' | 'getData' | 'fingerprints'> = new Source()
  const { preview, pdf, onPageFailure } = mount(source as PDFDocumentProxy)
  const forwarded = pdf.document!
  expect(forwarded.fingerprints).toBe(source.fingerprints)
  expect(forwarded.numPages).toBe(2)
  await expect(forwarded.getData()).resolves.toBe(await source.getData())
  await expect(forwarded.getPage(1)).resolves.toBe(page)
  // A failure arriving before pagesinit notifies immediately and marks the page once pagesinit creates its container.
  await expect(forwarded.getPage(2)).rejects.toBe(failure)
  expect(onPageFailure).toHaveBeenCalledExactlyOnceWith(2)
  pdf.initialize()
  expect(pdf.getPageView(0).div.hasAttribute('data-pdf-page-failed')).toBe(false)
  expect(pdf.getPageView(0).div.getAttribute('aria-label')).toBe('Sheet 1')
  expect(pdf.getPageView(1).div.hasAttribute('data-pdf-page-failed')).toBe(true)
  expect(pdf.getPageView(1).div.getAttribute('aria-label')).toBe('Broken sheet 2')
  // A repeat rejection after pagesinit updates the marker without firing duplicate notifications.
  await expect(forwarded.getPage(2)).rejects.toBe(failure)
  expect(onPageFailure).toHaveBeenCalledExactlyOnceWith(2)
  // Locale updates preserve the failed-page label while relabeling readable pages.
  preview.labelPages(n => `Page ${n}`, n => `Damaged ${n}`)
  expect(pdf.getPageView(0).div.getAttribute('aria-label')).toBe('Page 1')
  expect(pdf.getPageView(1).div.getAttribute('aria-label')).toBe('Damaged 2')
  expect(source.getPage).toHaveBeenNthCalledWith(1, 1)
  expect(source.getPage).toHaveBeenNthCalledWith(2, 2)
  expect(source.getPage).toHaveBeenNthCalledWith(3, 2)
})

it('marks individual pagerendered failures on the affected page without blocking healthy pages', () => {
  const { pdf, onPageFailure } = mount(pdfDocument(3))
  pdf.initialize()
  pdf.options.eventBus.dispatch('pagerendered', { pageNumber: 1, error: null })
  expect(onPageFailure).not.toHaveBeenCalled()
  pdf.options.eventBus.dispatch('pagerendered', { pageNumber: 3, error: new Error('corrupt stream') })
  expect(onPageFailure).toHaveBeenCalledExactlyOnceWith(3)
  expect(pdf.getPageView(2).div.hasAttribute('data-pdf-page-failed')).toBe(true)
  expect(pdf.getPageView(2).div.getAttribute('aria-label')).toBe('Broken sheet 3')
  expect(pdf.getPageView(0).div.hasAttribute('data-pdf-page-failed')).toBe(false)
})

it('leaves both prefetch continuations pending when the viewer detaches before getPage settles', async () => {
  const source = pdfDocument()
  const page = await source.getPage(1)
  const success = Promise.withResolvers<PDFPageProxy>()
  const failure = Promise.withResolvers<PDFPageProxy>()
  const getPage = vi.spyOn(source, 'getPage').mockReturnValueOnce(success.promise).mockReturnValueOnce(failure.promise)
  const { preview, pdf, onPageFailure } = mount(source)
  const forwarded = pdf.document!
  const settled = vi.fn()
  const first = forwarded.getPage(1).then(settled, settled)
  const second = forwarded.getPage(2).then(settled, settled)
  preview.destroy()
  const late = forwarded.getPage(3).then(settled, settled)
  success.resolve(page)
  failure.reject(new Error('Transport destroyed'))
  await Promise.allSettled([success.promise, failure.promise])
  await expect(Promise.race([first, second, late, Promise.resolve('pending')])).resolves.toBe('pending')
  expect(settled).not.toHaveBeenCalled()
  expect(onPageFailure).not.toHaveBeenCalled()
  expect(getPage).toHaveBeenCalledTimes(2)
})
