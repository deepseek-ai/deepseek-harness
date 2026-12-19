// @vitest-environment jsdom
/** PDF.js integration, including exact PDF-coordinate anchor restoration and obsolete prefetch requests. */
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { mockResize, pdfDocument, PDFViewer } from './pdf-viewer-fixture.ts'

vi.mock('pdfjs-dist', () => import('./pdf-viewer-fixture.ts'))
vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => import('./pdf-viewer-fixture.ts'))
import { PreviewViewer } from '../src/client/pdf/viewer.ts'
import type { PdfPosition } from '../src/client/pdf/store.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  PDFViewer.created.mockClear()
})

function mount(
  source = pdfDocument(),
  position: PdfPosition = { page: 1 },
  initialPage?: PDFPageProxy | 'failed',
) {
  const resize = mockResize()
  const container = document.createElement('div')
  const viewer = document.createElement('div')
  container.append(viewer)
  document.body.append(container)
  onTestFinished(() => { container.remove() })
  const width = vi.spyOn(container, 'clientWidth', 'get').mockReturnValue(700)
  const onPosition = vi.fn<(next: PdfPosition) => void>()
  const onPageFailure = vi.fn<(page: number) => void>()
  const preview = new PreviewViewer(viewer, source, {
    position, ...(initialPage === undefined ? {} : { initialPage }),
    zoom: 0.66, pageLabel: number => `Sheet ${number}`, failedPageLabel: number => `Broken sheet ${number}`,
    onPosition, onPageFailure,
  })
  const pdf = PDFViewer.created.mock.lastCall![0]
  onTestFinished(() => { if (pdf.document !== null) preview.destroy() })
  return { preview, pdf, width, onPosition, onPageFailure, resize: () => { resize(container) } }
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

it('holds the latest scale until a hidden preview is measurable and clamps an obsolete page to the new last page top', () => {
  const { pdf, preview, width, resize } = mount(pdfDocument(3), { page: 10, top: 450, left: 120 })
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
  expect(pdf.scrollPageIntoView).toHaveBeenLastCalledWith({ pageNumber: 3 })
  expect(pdf.container.scrollLeft).toBe(0)
  expect(pdf.update).toHaveBeenCalledOnce()
  preview.destroy()
  resize()
  expect(pdf.update).toHaveBeenCalledOnce()
})

it('fits the page crossing the middle of the pane only after its own dimensions load, and never above actual size', async () => {
  const { preview, pdf, width } = mount(pdfDocument(3, [750, 1500, 150]))
  width.mockReturnValue(524)
  vi.spyOn(pdf.container, 'clientHeight', 'get').mockReturnValue(800)
  expect(preview.fitZoom(24)).toBeUndefined()
  pdf.initialize()
  const tops = [12, 300, 1700]
  tops.forEach((_, index) => { vi.spyOn(pdf.getPageView(index).div, 'offsetTop', 'get').mockImplementation(() => tops[index]!) })
  // Before page 2 loads its own PDFPageProxy, fitZoom refuses to commit page 1's placeholder width.
  expect(preview.fitZoom(24)).toBeUndefined()
  await pdf.loadPages()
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
  preview.applyZoom(0.25)
  expect(pdf.preset).toHaveBeenCalledTimes(3)
})

it('reports PDF-coordinate anchors from updateviewarea, omitting axes at 0 and stopping once detached', () => {
  const { preview, pdf, onPosition } = mount()
  // PDF.js binds the one selection listener for every viewer's text layers to the first viewer's abortSignal.
  expect(pdf.options).not.toHaveProperty('abortSignal')
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 900, left: 0 } })
  expect(onPosition).not.toHaveBeenCalled()
  pdf.initialize()
  pdf.options.eventBus.dispatch('updateviewarea', { location: null })
  expect(onPosition).not.toHaveBeenCalled()
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 900, left: -9 } })
  expect(onPosition).toHaveBeenLastCalledWith({ page: 1 })
  pdf.container.scrollTop = 180
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 2, top: 640, left: -9 } })
  expect(onPosition).toHaveBeenLastCalledWith({ page: 2, top: 640 })
  pdf.container.scrollTop = 0
  pdf.container.scrollLeft = 75
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 900, left: 110 } })
  expect(onPosition).toHaveBeenLastCalledWith({ page: 1, left: 110 })
  pdf.container.scrollTop = 180
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 2, top: 640, left: 110 } })
  expect(onPosition).toHaveBeenLastCalledWith({ page: 2, top: 640, left: 110 })
  preview.destroy()
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 3, top: 500, left: 0 } })
  expect(onPosition).toHaveBeenCalledTimes(4)
})

it('restores exact PDF coordinates across heterogeneous page heights, bottom clamping, and shrunken reloaded pages', async () => {
  const source = pdfDocument(4, [600, 600, 1200, 600], [100, 1000, 1000, 1000])
  const page3 = await source.getPage(3)
  // Same-scale applyZoom (e.g. ZoomViewport re-measuring after a temporary 0-width hide) keeps pendingAnchor alive.
  const { pdf, preview, onPosition, width, resize } = mount(source, { page: 3, top: 750, left: 200 }, page3)
  vi.spyOn(pdf.container, 'clientHeight', 'get').mockReturnValue(1500)
  let rawTop = 0
  vi.spyOn(pdf.container, 'scrollTop', 'get').mockImplementation(() => rawTop)
  vi.spyOn(pdf.container, 'scrollTop', 'set').mockImplementation((next) => {
    const max = Math.max(0, pdf.container.scrollHeight - pdf.container.clientHeight)
    rawTop = Math.max(0, Math.min(next, max))
  })
  pdf.initialize(800, 133.33333333333334)
  preview.applyZoom(0.66)
  // Our own programmatic scroll event while pendingAnchor is active does not cancel restoration.
  pdf.container.dispatchEvent(new Event('scroll'))
  // Intermediate updateviewarea while page 2 and bottom-clamping page 4 are pending does not overwrite saved position.
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 100, left: 0 } })
  expect(onPosition).not.toHaveBeenCalled()

  // Hiding the pane while page 2 loads defers re-anchoring until visible again.
  width.mockReturnValue(0)
  pdf.getPageView(1).setPdfPage(await source.getPage(2))
  width.mockReturnValue(700)
  resize()
  // Still bottom-clamped until page 4 expands scrollHeight past clientHeight + desiredTop.
  expect(onPosition).not.toHaveBeenCalled()
  pdf.getPageView(3).setPdfPage(await source.getPage(4))
  await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
  // Now all pages are settled; scrollTop sits on page 3 at top=750pt and subsequent updates report normally.
  const expectedPage3Top = pdf.getPageView(2).div.offsetTop + (1000 - 750) * 0.66 * (96 / 72)
  expect(pdf.container.scrollTop).toBeCloseTo(expectedPage3Top)
  expect(pdf.container.scrollLeft).toBeCloseTo(200 * 0.66 * (96 / 72))
  pdf.container.dispatchEvent(new Event('scroll'))
  pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 3, top: 750, left: 200 } })
  expect(onPosition).toHaveBeenCalledExactlyOnceWith({ page: 3, top: 750, left: 200 })

  // Opening at { page: 1 } inside a tall viewport never treats scrollTop = 0 as bottom-clamped.
  const shortAtStart = mount(pdfDocument(2, [400, 400], [100, 100]), { page: 1 })
  vi.spyOn(shortAtStart.pdf.container, 'clientHeight', 'get').mockReturnValue(1500)
  shortAtStart.pdf.initialize(400, 133)
  shortAtStart.pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 100, left: 0 } })
  expect(shortAtStart.onPosition).toHaveBeenCalledExactlyOnceWith({ page: 1 })

  // Clamping into page bounds when a reloaded page 1 shrank below the previously saved coordinates.
  const shrunk = pdfDocument(1, [300], [200])
  const reloaded = mount(shrunk, { page: 1, top: 900, left: 900 })
  reloaded.pdf.initialize(400, 266)
  expect(reloaded.pdf.container.scrollTop).toBe(0)
  expect(reloaded.pdf.container.scrollLeft).toBeCloseTo(400 * 0.66)

  // Also cover restoring when page DOM dimensions are unmeasured (0x0).
  const unmeasured = mount(shrunk, { page: 1, top: 100, left: 50 })
  const originalInit = unmeasured.pdf.options.eventBus.dispatch.bind(unmeasured.pdf.options.eventBus)
  vi.spyOn(unmeasured.pdf.options.eventBus, 'dispatch').mockImplementation((name, detail) => {
    if (name === 'pagesinit') {
      vi.spyOn(unmeasured.pdf.getPageView(0).div, 'clientHeight', 'get').mockReturnValue(0)
      vi.spyOn(unmeasured.pdf.getPageView(0).div, 'clientWidth', 'get').mockReturnValue(0)
    }
    originalInit(name, detail)
  })
  unmeasured.pdf.initialize(400, 266)
  expect(unmeasured.pdf.container.scrollLeft).toBeGreaterThan(0)
})

it('yields immediately to any reader scroll, zoom change, or move away from a failed target page', async () => {
  // 1. Reader scrolls (e.g. keyboard Home setting scrollTop = 0) before preceding pages finish sizing.
  const doc = pdfDocument(4)
  const keyboard = mount(doc, { page: 4, top: 500, left: 80 }, await doc.getPage(4))
  keyboard.pdf.initialize()
  expect(keyboard.pdf.currentPageNumber).toBe(4)
  keyboard.pdf.container.scrollTop = 0
  keyboard.pdf.currentPageNumber = 1
  keyboard.pdf.container.dispatchEvent(new Event('scroll'))
  keyboard.pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 900, left: 80 } })
  expect(keyboard.onPosition).toHaveBeenCalledExactlyOnceWith({ page: 1, left: 80 })
  await keyboard.pdf.loadPages()
  expect(keyboard.pdf.currentPageNumber).toBe(1)

  // 2. Horizontal reader panning and zooming before preceding pages settle both yield to the reader.
  const panned = mount(doc, { page: 3, left: 120 }, await doc.getPage(3))
  panned.pdf.initialize()
  panned.pdf.container.scrollLeft += 90
  panned.pdf.container.dispatchEvent(new Event('scroll'))
  const pannedLeft = panned.pdf.container.scrollLeft
  await panned.pdf.loadPages()
  expect(panned.pdf.container.scrollLeft).toBe(pannedLeft)

  const zoomed = mount(doc, { page: 3, left: 120 }, await doc.getPage(3))
  zoomed.pdf.initialize()
  zoomed.preview.applyZoom(1)
  zoomed.pdf.container.scrollLeft = 240
  await zoomed.pdf.loadPages()
  expect(zoomed.pdf.container.scrollLeft).toBe(240)

  // 3. Target page 3 and neighbor page 4 are corrupted: preloaded 'failed' marks page 3 immediately, and moving
  //    to page 1 is never yanked back when remaining pages load after page 1 renders.
  const corrupt = pdfDocument(6)
  const realGetPage = corrupt.getPage.bind(corrupt)
  vi.spyOn(corrupt, 'getPage').mockImplementation(async (page) => {
    if (page === 3 || page === 4) throw new Error('corrupt page')
    return realGetPage(page)
  })
  const damaged = mount(corrupt, { page: 3, top: 600 }, 'failed')
  damaged.pdf.initialize()
  expect(damaged.onPageFailure).toHaveBeenCalledExactlyOnceWith(3)
  expect(damaged.pdf.getPageView(2).div.hasAttribute('data-pdf-page-failed')).toBe(true)
  expect(damaged.preview.fitZoom(24)).toBeUndefined()
  // Reader moves to page 1 and page 2 resolves from the Worker before the browser dispatches its coalesced scroll event.
  damaged.pdf.container.scrollTop = 0
  damaged.pdf.currentPageNumber = 1
  await damaged.pdf.loadPages()
  expect(damaged.pdf.currentPageNumber).toBe(1)
  expect(damaged.pdf.container.scrollTop).toBe(0)

  // 4. Reader scrolls after a frame batch was already queued (before rAF flushes), or viewer destroys with a queued frame.
  const midBatch = mount(doc, { page: 4, top: 500 }, await doc.getPage(4))
  midBatch.pdf.initialize()
  midBatch.pdf.getPageView(1).setPdfPage(await doc.getPage(2))
  midBatch.pdf.container.scrollTop = 0
  midBatch.pdf.currentPageNumber = 1
  await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
  expect(midBatch.pdf.currentPageNumber).toBe(1)
  expect(midBatch.pdf.update).not.toHaveBeenCalled()

  const destroyedMidBatch = mount(doc, { page: 4, top: 500 }, await doc.getPage(4))
  destroyedMidBatch.pdf.initialize()
  destroyedMidBatch.pdf.getPageView(1).setPdfPage(await doc.getPage(2))
  destroyedMidBatch.preview.destroy()
  await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
  expect(destroyedMidBatch.pdf.update).not.toHaveBeenCalled()
})

it('maps rotated page axes, waits for wide later pages when horizontally clamped, and coalesces multi-page bursts per frame', async () => {
  // 1. Quarter-turn and half-turn page rotations (90, 180, 270 degrees).
  const rot90Doc = pdfDocument(1, [700], [1000], [90])
  const saving90 = mount(rot90Doc)
  saving90.pdf.initialize(1333.3333333333333, 933.3333333333334, 90)
  saving90.pdf.container.scrollTop = 250
  saving90.pdf.container.scrollLeft = 0
  saving90.pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: -9, left: 178.5 } })
  expect(saving90.onPosition).toHaveBeenLastCalledWith({ page: 1, left: 178.5 })
  saving90.pdf.container.scrollTop = 0
  saving90.pdf.container.scrollLeft = 160
  saving90.pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 120, left: -9 } })
  expect(saving90.onPosition).toHaveBeenLastCalledWith({ page: 1, top: 120 })

  const restored90 = mount(rot90Doc, { page: 1, left: 178.5 })
  restored90.pdf.initialize(1333.3333333333333, 933.3333333333334, 90)
  expect(restored90.pdf.container.scrollTop).toBeCloseTo(12 + 178.5 * 0.66 * (96 / 72))
  expect(restored90.pdf.container.scrollLeft).toBe(0)

  const restored90Horizontal = mount(rot90Doc, { page: 1, top: 120 })
  restored90Horizontal.pdf.initialize(1333.3333333333333, 933.3333333333334, 90)
  expect(restored90Horizontal.pdf.container.scrollTop).toBe(0)
  expect(restored90Horizontal.pdf.container.scrollLeft).toBeCloseTo(120 * 0.66 * (96 / 72))

  const rot180Doc = pdfDocument(1, [700], [1000], [180])
  const restored180 = mount(rot180Doc, { page: 1, top: 178.5 })
  restored180.pdf.initialize(933.3333333333334, 1333.3333333333333, 180)
  expect(restored180.pdf.container.scrollTop).toBeCloseTo(12 + 178.5 * 0.66 * (96 / 72))
  expect(restored180.pdf.container.scrollLeft).toBe(0)

  const rot270Doc = pdfDocument(1, [700], [1000], [270])
  const restored270 = mount(rot270Doc, { page: 1, left: 521.5 })
  restored270.pdf.initialize(1333.3333333333333, 933.3333333333334, 270)
  expect(restored270.pdf.container.scrollTop).toBeCloseTo(12 + (700 - 521.5) * 0.66 * (96 / 72))
  expect(restored270.pdf.container.scrollLeft).toBe(0)

  // 2. Narrow first page (300x1000 pt) scrolled horizontally because page 2 is wide (1000x1000 pt).
  const mixedWidths = pdfDocument(2, [300, 1000], [1000, 1000])
  const wideLater = mount(mixedWidths, { page: 1, top: 850, left: 112.5 })
  wideLater.width.mockReturnValue(600)
  wideLater.preview.applyZoom(1)
  let rawLeft = 0
  vi.spyOn(wideLater.pdf.container, 'scrollLeft', 'get').mockImplementation(() => rawLeft)
  vi.spyOn(wideLater.pdf.container, 'scrollLeft', 'set').mockImplementation((next) => {
    const max = Math.max(0, wideLater.pdf.container.scrollWidth - wideLater.pdf.container.clientWidth)
    rawLeft = Math.max(0, Math.min(next, max))
  })
  wideLater.pdf.initialize(400, 1333.3333333333333)
  expect(wideLater.pdf.container.scrollLeft).toBe(0)
  // Still horizontally clamped; pendingAnchor stays active until page 2 widens scrollWidth.
  wideLater.pdf.options.eventBus.dispatch('updateviewarea', { location: { pageNumber: 1, top: 850, left: 0 } })
  expect(wideLater.onPosition).not.toHaveBeenCalled()
  await wideLater.pdf.loadPages()
  expect(wideLater.pdf.container.scrollLeft).toBeCloseTo(150)

  // 3. Multi-page setPdfPage burst within one frame coalesces into a single re-anchor + pdf.update(), and a shorter
  //    settling page clamping scrollTop downward mid-batch does not falsely cancel restoration.
  const burstDoc = pdfDocument(5, [600, 600, 600, 600, 600], [1000, 100, 100, 100, 1000])
  const burst = mount(burstDoc, { page: 5, top: 800 }, await burstDoc.getPage(5))
  vi.spyOn(burst.pdf.container, 'clientHeight', 'get').mockReturnValue(600)
  let burstTop = 0
  vi.spyOn(burst.pdf.container, 'scrollTop', 'get').mockImplementation(() => burstTop)
  const clampBurst = () => {
    const max = Math.max(0, burst.pdf.container.scrollHeight - burst.pdf.container.clientHeight)
    burstTop = Math.max(0, Math.min(burstTop, max))
  }
  vi.spyOn(burst.pdf.container, 'scrollTop', 'set').mockImplementation((next) => {
    burstTop = next
    clampBurst()
  })
  burst.pdf.initialize(800, 1333.3333333333333)
  // Automatic fit-width re-measurement (e.g. when a vertical scrollbar appears) keeps pendingAnchor alive at the new scale.
  const frame = document.createElement('section')
  frame.setAttribute('data-document-zoom-mode', 'fit-width')
  document.body.append(frame)
  onTestFinished(() => { frame.remove() })
  frame.append(burst.pdf.container)
  burst.preview.applyZoom(0.6)
  burst.pdf.scrollPageIntoView.mockClear()
  for (const page of [2, 3, 4]) {
    burst.pdf.getPageView(page - 1).setPdfPage(await burstDoc.getPage(page))
    clampBurst()
  }
  // Browser dispatches a clamp scroll event before requestAnimationFrame flushes.
  burst.pdf.container.dispatchEvent(new Event('scroll'))
  expect(burst.pdf.scrollPageIntoView).not.toHaveBeenCalled()
  expect(burst.pdf.update).not.toHaveBeenCalled()
  await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
  expect(burst.pdf.scrollPageIntoView).toHaveBeenCalledOnce()
  expect(burst.pdf.update).toHaveBeenCalledOnce()
  expect(burst.pdf.container.scrollTop).toBeCloseTo(burst.pdf.getPageView(4).div.offsetTop + (1000 - 800) * 0.6 * (96 / 72))
  // Once restoration is finished, later automatic fit-width resizes scale normally.
  burst.preview.applyZoom(0.5)
  expect(burst.pdf.currentScale).toBe(0.5)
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
