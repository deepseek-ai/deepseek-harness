/** One mounted PDF.js viewer. The document session owns the Worker and must outlive this instance. */
// The viewer resolves its engine through the global pdfjsLib installed by this import.
import { AnnotationEditorType, AnnotationMode, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import { EventBus, PDFViewer, type PDFPageView } from 'pdfjs-dist/web/pdf_viewer.mjs'
import type { ZoomViewportProps } from '../zoom/ZoomViewport.tsx'
import type { PdfPosition } from './store.ts'

const DRAWING_DELAY_MS = 400
const PAGE_GAP_PX = 12

interface ViewerLocation {
  readonly pageNumber: number
  readonly top: number
  readonly left: number
}

interface ViewerOptions {
  readonly zoom: number
  readonly position: PdfPosition
  readonly initialPage?: PDFPageProxy | 'failed'
  readonly pageLabel: (page: number) => string
  readonly failedPageLabel: (page: number) => string
  readonly onPosition: (position: PdfPosition) => void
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

function pageRotation(view: PDFPageView): number {
  return ((view.viewport.rotation % 360) + 360) % 360
}

// Viewport top-left (0, 0) in unrotated PDF user space for each quarter-turn page rotation.
function pageOrigin(view: PDFPageView): readonly [left: number, top: number] {
  const [x0, y0, x1, y1] = view.viewport.viewBox as [number, number, number, number]
  const rotation = pageRotation(view)
  if (rotation === 90) return [x0, y0]
  if (rotation === 180) return [x1, y0]
  if (rotation === 270) return [x1, y1]
  return [x0, y1]
}

/** PDF.js page layout, redraw and scroll position for a single preview. */
export class PreviewViewer {
  private readonly lifetime = new AbortController()
  private readonly pdf: PDFViewer
  private readonly resize: ResizeObserver
  private readonly failedPages = new Set<number>()
  private readonly settledPages = new Set<number>([1])
  private settledPrefix = 1
  private readonly onPageFailure: ViewerOptions['onPageFailure']
  private readonly beforeLayoutMutation: () => void
  private readonly cancelRestore: () => void
  private readonly checkReaderScroll: () => void
  private readonly scheduleRestore: () => void
  private readonly syncRestore: () => boolean
  private initialZoom: number | undefined
  private pageLabel: ViewerOptions['pageLabel']
  private failedPageLabel: ViewerOptions['failedPageLabel']

  /**
   * Mount a PDF.js viewer into the scrollport for a loaded document.
   * @param viewer - unpositioned page host directly inside the zoom scrollport.
   * @param document - loaded PDF, with its first page already available.
   * @param options - measured zoom, saved reading anchor, optional preloaded target page, and tab-local callbacks.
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
    let pendingAnchor: PdfPosition | undefined
    let restoreFrame: number | undefined
    let restored = false
    let expectedTop = 0
    let expectedLeft = 0
    const clearRestoreFrame = (): void => {
      if (restoreFrame === undefined) return
      cancelAnimationFrame(restoreFrame)
      restoreFrame = undefined
    }
    this.cancelRestore = (): void => {
      clearRestoreFrame()
      pendingAnchor = undefined
    }
    this.checkReaderScroll = (): void => {
      if (pendingAnchor === undefined || !restored) return
      // While a frame batch is queued, a shorter settled page may clamp scroll offsets downward before flush.
      const targetTop = restoreFrame === undefined
        ? expectedTop
        : Math.min(expectedTop, Math.max(0, container.scrollHeight - container.clientHeight))
      const targetLeft = restoreFrame === undefined
        ? expectedLeft
        : Math.min(expectedLeft, Math.max(0, container.scrollWidth - container.clientWidth))
      if (Math.abs(container.scrollTop - targetTop) <= 1 && Math.abs(container.scrollLeft - targetLeft) <= 1) return
      this.cancelRestore()
    }
    this.beforeLayoutMutation = (): void => {
      if (restoreFrame === undefined) this.checkReaderScroll()
    }
    const applyPosition = (target: PdfPosition): void => {
      const view = pdf.getPageView(target.page - 1) as PDFPageView
      const sideways = pageRotation(view) % 180 !== 0
      const vertical = sideways ? target.left : target.top
      const horizontal = sideways ? target.top : target.left
      if (vertical !== undefined || horizontal !== undefined) {
        const [originLeft, originTop] = pageOrigin(view)
        pdf.scrollPageIntoView({
          pageNumber: target.page,
          destArray: [null, { name: 'XYZ' }, target.left ?? originLeft, target.top ?? originTop, null],
          allowNegativeOffset: true,
          ignoreDestinationZoom: true,
        })
      } else {
        pdf.scrollPageIntoView({ pageNumber: target.page })
      }
      if (vertical === undefined) {
        if (target.page === 1) container.scrollTop = 0
      } else if (view.div.clientHeight > 0) {
        const minTop = target.page === 1 ? 0 : Math.max(0, view.div.offsetTop - PAGE_GAP_PX)
        const maxTop = view.div.offsetTop + view.div.clientTop + view.div.clientHeight
        container.scrollTop = Math.min(maxTop, Math.max(minTop, container.scrollTop))
      }
      if (horizontal === undefined) {
        container.scrollLeft = 0
      } else if (view.div.clientWidth > 0) {
        const maxLeft = view.div.offsetLeft + view.div.clientLeft + view.div.clientWidth
        container.scrollLeft = Math.min(maxLeft, Math.max(0, container.scrollLeft))
      }
      restored = true
      expectedTop = container.scrollTop
      expectedLeft = container.scrollLeft
    }
    const syncRestore = (): boolean => {
      if (pendingAnchor === undefined || this.initialZoom !== undefined || container.clientWidth === 0) return false
      clearRestoreFrame()
      applyPosition(pendingAnchor)
      const view = pdf.getPageView(pendingAnchor.page - 1) as PDFPageView
      const sideways = pageRotation(view) % 180 !== 0
      const vertical = sideways ? pendingAnchor.left : pendingAnchor.top
      const horizontal = sideways ? pendingAnchor.top : pendingAnchor.left
      const prefixReady = this.settledPrefix >= pendingAnchor.page
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      const bottomClamped = container.clientHeight > 0 && container.scrollTop >= maxScrollTop - 1
        && (pendingAnchor.page > 1 || vertical !== undefined)
      const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth)
      const rightClamped = container.clientWidth > 0 && container.scrollLeft >= maxScrollLeft - 1
        && horizontal !== undefined
      if (this.settledPages.size >= pdf.pagesCount || (prefixReady && !bottomClamped && !rightClamped)) {
        pendingAnchor = undefined
      }
      return true
    }
    this.syncRestore = syncRestore
    this.scheduleRestore = (): void => {
      if (
        pendingAnchor === undefined
        || restoreFrame !== undefined
        || this.initialZoom !== undefined
        || container.clientWidth === 0
      ) return
      restoreFrame = requestAnimationFrame(() => {
        this.checkReaderScroll()
        restoreFrame = undefined
        if (syncRestore()) pdf.update()
      })
    }
    const initialize = (): void => {
      if (this.initialZoom === undefined || container.clientWidth === 0) return
      pdf.currentScale = this.initialZoom
      this.initialZoom = undefined
      syncRestore()
    }
    // Any scroll away from the last restored offset — wheel, keyboard, scrollbar, or touch — yields to the reader.
    container.addEventListener('scroll', this.checkReaderScroll, { passive: true, signal })
    eventBus.on('pagesinit', () => {
      const clamped = options.position.page > pdf.pagesCount
      const targetPage = clamped ? pdf.pagesCount : Math.max(1, options.position.page)
      pendingAnchor = clamped ? { page: targetPage } : { ...options.position, page: targetPage }
      if (targetPage > 1) {
        if (options.initialPage === 'failed') {
          this.markPageFailed(targetPage)
        } else if (options.initialPage !== undefined) {
          ;(pdf.getPageView(targetPage - 1) as PDFPageView).setPdfPage(options.initialPage)
          this.recordSettled(targetPage)
        }
      }
      for (let index = 1; index < pdf.pagesCount; index++) {
        const page = index + 1
        const view = pdf.getPageView(index) as PDFPageView
        const setPdfPage = view.setPdfPage.bind(view)
        view.setPdfPage = (pdfPage: PDFPageProxy): void => {
          // Check live offsets once before the frame's first page resize mutates layout; skip redundant reads mid-batch.
          this.beforeLayoutMutation()
          setPdfPage(pdfPage)
          this.settlePage(page)
        }
      }
      this.labelPages(this.pageLabel, this.failedPageLabel)
      initialize()
    }, { signal })
    eventBus.on('updateviewarea', ({ location }: { location?: ViewerLocation | null }) => {
      if (location == null || this.initialZoom !== undefined || pendingAnchor !== undefined) return
      const view = pdf.getPageView(location.pageNumber - 1) as PDFPageView
      const sideways = pageRotation(view) % 180 !== 0
      const keepVertical = container.scrollTop > 0
      const keepHorizontal = container.scrollLeft > 0
      const keepTop = sideways ? keepHorizontal : keepVertical
      const keepLeft = sideways ? keepVertical : keepHorizontal
      options.onPosition({
        page: location.pageNumber,
        ...(keepTop ? { top: location.top } : {}),
        ...(keepLeft ? { left: location.left } : {}),
      })
    }, { signal })
    eventBus.on('pagerendered', ({ pageNumber, error }: { pageNumber: number; error?: unknown }) => {
      if (error != null) this.markPageFailed(pageNumber)
    }, { signal })
    // PDF.js watches scrolls but does not schedule newly visible pages on resize.
    this.resize = new ResizeObserver(() => {
      if (pdf.pagesCount === 0 || container.clientWidth === 0) return
      if (this.initialZoom !== undefined) initialize()
      else syncRestore()
      pdf.update()
    })
    this.resize.observe(container)
    pdf.setDocument(viewerDocument(document, signal, (page) => { this.markPageFailed(page) }))
  }

  private recordSettled(page: number): void {
    this.settledPages.add(page)
    while (this.settledPages.has(this.settledPrefix + 1)) this.settledPrefix++
  }

  private settlePage(page: number): void {
    this.recordSettled(page)
    this.scheduleRestore()
  }

  private markPageFailed(page: number): void {
    this.beforeLayoutMutation()
    const first = !this.failedPages.has(page)
    this.failedPages.add(page)
    if (this.pdf.pagesCount >= page) {
      const view = this.pdf.getPageView(page - 1) as PDFPageView
      view.div.setAttribute('data-pdf-page-failed', '')
      view.div.setAttribute('aria-label', this.failedPageLabel(page))
    }
    if (first) this.onPageFailure(page)
    this.settlePage(page)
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
   *   actual size; undefined until that page's own dimensions have loaded.
   */
  fitZoom(inset: number): number | undefined {
    const { pdf } = this
    const { container } = pdf
    // Not the PDF.js current page: a fully visible page stays current while the next one fills the pane.
    const middle = container.scrollTop + container.clientHeight / 2
    let page: PDFPageView | undefined
    for (let index = 0; index < pdf.pagesCount; index++) {
      const candidate = pdf.getPageView(index) as PDFPageView
      if (candidate.div.offsetTop > middle && page !== undefined) break
      // Single-page scrolling, which PDF.js forces for very long documents, attaches only the page in view.
      if (candidate.div.isConnected) page = candidate
    }
    if (page === undefined || page.pdfPage == null) return undefined
    return Math.min(1, Math.max(1, container.clientWidth - inset) / (page.width / page.scale))
  }

  /**
   * Apply a preset, fit-width, or gesture-anchored scale to the PDF.js viewer.
   * @param zoom - display multiplier at 96 DPI (direct `currentScale` accepts positive values below 0.1).
   * @param options - optional gesture anchor or automatic fit-width flag.
   */
  readonly applyZoom: NonNullable<ZoomViewportProps['applyZoom']> = (zoom, options) => {
    if (this.initialZoom !== undefined) {
      this.initialZoom = zoom
      return
    }
    const { pdf } = this
    if (zoom === pdf.currentScale) return
    const { container } = pdf
    const origin = options?.origin
    const autoFit = origin === undefined && options?.autoFit === true
    if (!autoFit) this.cancelRestore()
    if (origin === undefined) {
      // PDF.js keeps the top-left visible point in place. At the start of an axis that point lies in
      // the inset before the first page, and a smaller scale would scroll part of the inset away.
      const { scrollTop, scrollLeft } = container
      pdf.currentScale = zoom
      if (autoFit && this.syncRestore()) return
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
    this.cancelRestore()
    this.resize.disconnect()
    // PDF.js accepts null for teardown even though its declaration requires a document.
    ;(this.pdf.setDocument as (document: PDFDocumentProxy | null) => void)(null)
    this.lifetime.abort()
  }
}
