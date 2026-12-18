/** One mounted PDF.js viewer. The document session owns the Worker and must outlive this instance. */
// The viewer resolves its engine through the global pdfjsLib installed by this import.
import { AnnotationEditorType, AnnotationMode, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import { EventBus, PDFViewer, type PDFPageView } from 'pdfjs-dist/web/pdf_viewer.mjs'
import type { ZoomViewportProps } from '../zoom/ZoomViewport.tsx'

const DRAWING_DELAY_MS = 400

interface ViewerOptions {
  readonly zoom: number
  readonly page: number
  readonly pageLabel: (page: number) => string
  readonly failedPageLabel: (page: number) => string
  readonly onPage: (page: number) => void
  readonly onPageFailure: (page: number) => void
}

// Supplying the public localization methods prevents PDF.js from loading its own catalog.
type ViewerL10n = NonNullable<PDFViewer['l10n']>
const l10n: Omit<ViewerL10n, '_setL10n'> = {
  getLanguage: () => document.documentElement.lang,
  getDirection: () => document.documentElement.dir,
  get: () => Promise.resolve(''),
  translate: () => Promise.resolve(),
  translateOnce: () => Promise.resolve(),
  destroy: () => Promise.resolve(),
  pause: () => {},
  resume: () => {},
}

// PDF.js prefetch callbacks read page views even after setDocument(null) has discarded them.
// Leave obsolete requests pending on both outcomes rather than calling either continuation, and
// report live page-load failures while letting PDF.js finish its own prefetch bookkeeping.
function viewerDocument(
  document: PDFDocumentProxy,
  signal: AbortSignal,
  onPageFailure: (page: number) => void,
): PDFDocumentProxy {
  const getPage = (page: number): Promise<PDFPageProxy> => {
    const request = Promise.withResolvers<PDFPageProxy>()
    if (!signal.aborted) {
      void document.getPage(page).then(
        (value) => { if (!signal.aborted) request.resolve(value) },
        (error: unknown) => {
          if (signal.aborted) return
          onPageFailure(page)
          request.reject(error)
        },
      )
    }
    return request.promise
  }
  return new Proxy(document, {
    get(target, key): unknown {
      if (key === 'getPage') return getPage
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** PDF.js page layout, redraw and scroll position for a single preview. */
export class PreviewViewer {
  private readonly lifetime = new AbortController()
  private readonly pdf: PDFViewer
  private readonly resize: ResizeObserver
  private readonly failedPages = new Set<number>()
  private readonly onPageFailure: ViewerOptions['onPageFailure']
  private initialZoom: number | undefined
  private pageLabel: ViewerOptions['pageLabel']
  private failedPageLabel: ViewerOptions['failedPageLabel']

  /**
   * Mount a PDF.js viewer into the scrollport for a loaded document.
   * @param viewer - unpositioned page host directly inside the zoom scrollport.
   * @param document - loaded PDF, with its first page already available.
   * @param options - measured zoom, saved page and tab-local callbacks.
   */
  constructor(viewer: HTMLDivElement, document: PDFDocumentProxy, options: ViewerOptions) {
    const container = viewer.parentElement as HTMLDivElement
    const eventBus = new EventBus()
    const { signal } = this.lifetime
    // No abortSignal: PDF.js would tie the selection listener shared by every viewer's text layers
    // to it, and closing this preview would remove that listener from the previews still open.
    const settings = {
      // PDF.js declares l10n as its concrete class.
      container, viewer, eventBus, l10n: l10n as ViewerL10n,
      annotationMode: AnnotationMode.ENABLE, annotationEditorMode: AnnotationEditorType.DISABLE,
      enableAutoLinking: false, enableSelectionRendering: false,
      // Even hidden annotation icons create images. Keep their filenames in a local URL fragment.
      imageResourcesPath: 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E#',
    }
    const pdf = new PDFViewer(settings)
    this.pdf = pdf
    this.initialZoom = options.zoom
    this.pageLabel = options.pageLabel
    this.failedPageLabel = options.failedPageLabel
    this.onPageFailure = options.onPageFailure
    // Scale setters scroll to a page. Wait for its DOM and a visible scrollport, but set the
    // measured scale synchronously in pagesinit before PDF.js queues the first paint.
    // Pages 2..N start with the first page's dimensions until PDF.js finishes loading their own
    // sizes; re-apply a saved page > 1 on pagesloaded so a short first page cannot clamp scrollTop
    // and let intermediate layout shifts overwrite the saved page.
    let pagesLoaded = false
    let pendingPage: number | undefined
    const cancelRestore = (): void => { pendingPage = undefined }
    const finishRestore = (): void => {
      if (pendingPage === undefined || !pagesLoaded || container.clientWidth === 0) return
      const target = pendingPage
      pendingPage = undefined
      pdf.currentPageNumber = target
      container.scrollLeft = 0
    }
    const initialize = (): void => {
      if (this.initialZoom === undefined || container.clientWidth === 0) return
      pdf.currentScale = this.initialZoom
      this.initialZoom = undefined
      const page = Math.min(options.page, pdf.pagesCount)
      if (page > 1) {
        if (!pagesLoaded) pendingPage = page
        pdf.currentPageNumber = page
      } else {
        container.scrollTop = 0
      }
      container.scrollLeft = 0
    }
    container.addEventListener('wheel', cancelRestore, { passive: true, signal })
    container.addEventListener('pointerdown', cancelRestore, { passive: true, signal })
    eventBus.on('pagesinit', () => {
      this.labelPages(this.pageLabel, this.failedPageLabel)
      initialize()
    }, { signal })
    eventBus.on('pagesloaded', () => {
      pagesLoaded = true
      finishRestore()
    }, { signal })
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
      if (pendingPage === undefined) options.onPage(pageNumber)
    }, { signal })
    eventBus.on('pagerendered', ({ pageNumber, error }: { pageNumber: number; error?: unknown }) => {
      if (error != null) this.markPageFailed(pageNumber)
    }, { signal })
    // PDF.js watches scrolls but does not schedule newly visible pages on resize.
    this.resize = new ResizeObserver(() => {
      if (pdf.pagesCount === 0 || container.clientWidth === 0) return
      initialize()
      finishRestore()
      pdf.update()
    })
    this.resize.observe(container)
    pdf.setDocument(viewerDocument(document, signal, (page) => { this.markPageFailed(page) }))
  }

  private markPageFailed(page: number): void {
    const first = !this.failedPages.has(page)
    this.failedPages.add(page)
    if (this.pdf.pagesCount >= page) {
      const view = this.pdf.getPageView(page - 1) as PDFPageView
      view.div.setAttribute('data-pdf-page-failed', '')
      view.div.setAttribute('aria-label', this.failedPageLabel(page))
    }
    if (first) this.onPageFailure(page)
  }

  /**
   * Set the localized accessible label on every page container, preserving failed-page state.
   * @param label - localized accessible name for each readable 1-based page, including detached pages.
   * @param failedLabel - localized accessible name for each 1-based page that failed to load or render.
   */
  labelPages(label: ViewerOptions['pageLabel'], failedLabel: ViewerOptions['failedPageLabel']): void {
    this.pageLabel = label
    this.failedPageLabel = failedLabel
    for (let index = 0; index < this.pdf.pagesCount; index++) {
      const page = index + 1
      const view = this.pdf.getPageView(index) as PDFPageView
      if (this.failedPages.has(page)) {
        view.div.setAttribute('data-pdf-page-failed', '')
        view.div.setAttribute('aria-label', failedLabel(page))
      } else {
        view.div.setAttribute('aria-label', label(page))
      }
    }
  }

  /**
   * Compute the width-fitting scale for the page crossing the scrollport midpoint.
   * @param inset - horizontal space kept free beside the page, in CSS pixels.
   * @returns the scale at which the page crossing the middle of the scrollport spans it, never above
   *   actual size; undefined until PDF.js has laid out the pages.
   */
  fitZoom(inset: number): number | undefined {
    const { pdf } = this
    const { container } = pdf
    // Not the PDF.js current page: a fully visible page stays current while the next one fills the pane.
    const middle = container.scrollTop + container.clientHeight / 2
    let page: PDFPageView | undefined
    for (let index = 0; index < pdf.pagesCount; index++) {
      const candidate = pdf.getPageView(index) as PDFPageView
      if (candidate.div.offsetTop > middle) break
      // Single-page scrolling, which PDF.js forces for very long documents, attaches only the page in view.
      if (candidate.div.isConnected) page = candidate
    }
    return page && Math.min(1, Math.max(1, container.clientWidth - inset) / (page.width / page.scale))
  }

  /**
   * Apply a preset or gesture-anchored scale to the PDF.js viewer.
   * @param zoom - display multiplier at 96 DPI.
   * @param origin - gesture anchor in client coordinates, absent for presets.
   */
  readonly applyZoom: NonNullable<ZoomViewportProps['applyZoom']> = (zoom, origin) => {
    if (this.initialZoom !== undefined) {
      this.initialZoom = zoom
      return
    }
    const { pdf } = this
    if (zoom === pdf.currentScale) return
    const { container } = pdf
    if (origin === undefined) {
      // PDF.js keeps the top-left visible point in place. At the start of an axis that point lies in
      // the inset before the first page, and a smaller scale would scroll part of the inset away.
      const { scrollTop, scrollLeft } = container
      pdf.currentScale = zoom
      if (scrollTop === 0) container.scrollTop = 0
      if (scrollLeft === 0) container.scrollLeft = 0
      return
    }
    const bounds = container.getBoundingClientRect()
    pdf.updateScale({
      scaleFactor: zoom / pdf.currentScale,
      origin: [origin.clientX - bounds.left + container.offsetLeft, origin.clientY - bounds.top + container.offsetTop],
      drawingDelay: DRAWING_DELAY_MS,
    })
  }

  /** Cancel rendering and detach the viewer before the session destroys its document. */
  destroy(): void {
    this.resize.disconnect()
    // PDF.js accepts null for teardown even though its declaration requires a document.
    ;(this.pdf.setDocument as (document: PDFDocumentProxy | null) => void)(null)
    this.lifetime.abort()
  }
}
