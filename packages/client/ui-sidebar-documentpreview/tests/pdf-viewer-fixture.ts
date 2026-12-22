/** Controllable PDF.js events and DOM; the browser smoke covers actual layout, painting, and selection. */
import { vi } from 'vitest'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { PDFViewer as Viewer } from 'pdfjs-dist/web/pdf_viewer.mjs'

/** Engine constants used by the preview without loading the browser graphics runtime in jsdom. */
export const AnnotationEditorType = { DISABLE: -1 }
/** Paint annotation appearances on the canvas. */
export const AnnotationMode = { ENABLE: 1 }
/** One PDF point in CSS pixels. */
export const PixelsPerInch = { PDF_TO_CSS_UNITS: 96 / 72 }

const PAGE_GAP_PX = 12

/** Events and listener disposal follow each simulated viewer independently. */
export class EventBus extends EventTarget {
  on(name: string, listener: (detail: object) => void, options: AddEventListenerOptions): void {
    this.addEventListener(name, (event) => { listener((event as CustomEvent<object>).detail) }, options)
  }
  dispatch(name: string, detail: object = {}): void {
    this.dispatchEvent(new CustomEvent(name, { detail }))
  }
}

type ViewerOptions = Omit<ConstructorParameters<typeof Viewer>[0], 'eventBus' | 'viewer'> & {
  viewer: HTMLDivElement
  eventBus: EventBus
}

export interface MockPageView {
  readonly div: HTMLDivElement
  pdfPage: PDFPageProxy | null
  readonly rotation: 0
  viewport: { readonly rotation: number; readonly viewBox: readonly number[] }
  readonly scale: number
  readonly width: number
  readonly height: number
  setPdfPage: (pdfPage: PDFPageProxy) => void
}

/** The document is attached first; a test controls when page regions are ready and drawing can start. */
export class PDFViewer {
  static readonly created = vi.fn<(viewer: PDFViewer) => void>()
  private scale = 1
  private pageViews: MockPageView[] = []
  currentPageNumber = 1
  document: PDFDocumentProxy | null = null
  readonly update = vi.fn<() => void>()
  readonly preset = vi.fn<(zoom: number) => void>()
  readonly scrollPageIntoView = vi.fn(({ pageNumber, destArray }: {
    pageNumber: number
    destArray?: readonly [null, { readonly name: string }, number | null, number | null, null]
  }) => {
    this.currentPageNumber = pageNumber
    const view = this.pageViews[pageNumber - 1]!
    const unit = this.scale * PixelsPerInch.PDF_TO_CSS_UNITS
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = view.viewport.viewBox
    const rotation = ((view.viewport.rotation % 360) + 360) % 360
    let spotLeft = 0
    let spotTop = 0
    if (destArray !== undefined) {
      const x = destArray[2] ?? 0
      const y = destArray[3] ?? (y1 - y0)
      if (rotation === 90) {
        spotLeft = (y - y0) * unit
        spotTop = (x - x0) * unit
      } else if (rotation === 180) {
        spotLeft = (x1 - x) * unit
        spotTop = (y - y0) * unit
      } else if (rotation === 270) {
        spotLeft = (y1 - y) * unit
        spotTop = (x1 - x) * unit
      } else {
        spotLeft = (x - x0) * unit
        spotTop = (y1 - y) * unit
      }
    }
    this.container.scrollTop = view.div.offsetTop + view.div.clientTop + spotTop
    if (destArray !== undefined) this.container.scrollLeft = view.div.offsetLeft + view.div.clientLeft + spotLeft
  })
  readonly setDocument = vi.fn((source: PDFDocumentProxy | null) => {
    this.document = source
    this.options.viewer.replaceChildren()
    this.pageViews = []
  })
  readonly updateScale = vi.fn(({ scaleFactor }: { scaleFactor: number }) => {
    this.scale = Math.round(this.scale * scaleFactor * 100) / 100
  })
  constructor(readonly options: ViewerOptions) {
    Object.defineProperties(this.options.container, {
      scrollHeight: {
        configurable: true,
        get: () => this.pageViews.reduce((sum, view) => sum + (view.div.isConnected ? view.height + PAGE_GAP_PX : 0), PAGE_GAP_PX),
      },
      scrollWidth: {
        configurable: true,
        get: () => Math.max(this.options.container.clientWidth, ...this.pageViews.map(view => view.div.isConnected ? view.width : 0)),
      },
    })
    PDFViewer.created(this)
  }
  get container(): HTMLDivElement { return this.options.container }
  get pagesCount(): number { return this.pageViews.length }
  /** As in PDF.js, a page view reports its dimensions at the current scale and holds `pdfPage` only after `setPdfPage`. */
  getPageView(index: number): MockPageView {
    return this.pageViews[index]!
  }
  get currentScale(): number { return this.scale }
  set currentScale(scale: number) {
    if (this.pagesCount === 0) throw new Error('Cannot scale before pagesinit')
    this.scale = scale
    this.preset(scale)
  }
  /** As in PDF.js, page 1 starts with its loaded `pdfPage` while pages 2..N use page 1's placeholder size. */
  initialize(firstWidth = 1000, firstHeight = 1200, firstRotation = 0): void {
    const getScale = () => this.scale
    const views = (): readonly MockPageView[] => this.pageViews
    const unrotatedWidthPt = (firstRotation % 180 !== 0 ? firstHeight : firstWidth) / PixelsPerInch.PDF_TO_CSS_UNITS
    const unrotatedHeightPt = (firstRotation % 180 !== 0 ? firstWidth : firstHeight) / PixelsPerInch.PDF_TO_CSS_UNITS
    const defaultBox: readonly [number, number, number, number] = [0, 0, unrotatedWidthPt, unrotatedHeightPt]
    const firstProxy = {
      rotate: firstRotation,
      view: [...defaultBox],
      getViewport: ({ scale }: { scale: number }) => ({
        width: (firstWidth / PixelsPerInch.PDF_TO_CSS_UNITS) * scale,
        height: (firstHeight / PixelsPerInch.PDF_TO_CSS_UNITS) * scale,
        rotation: firstRotation,
        viewBox: [...defaultBox],
      }),
    } as PDFPageProxy
    this.pageViews = Array.from({ length: this.document!.numPages }, (_, index) => {
      const div = document.createElement('div')
      div.setAttribute('role', 'region')
      div.dataset.pageNumber = String(index + 1)
      this.options.viewer.append(div)
      let cssWidth = firstWidth
      let cssHeight = firstHeight
      const view: MockPageView = {
        div,
        pdfPage: index === 0 ? firstProxy : null,
        rotation: 0,
        viewport: { rotation: firstRotation, viewBox: defaultBox },
        get scale() { return getScale() },
        get width() { return cssWidth * getScale() },
        get height() { return cssHeight * getScale() },
        setPdfPage(pdfPage: PDFPageProxy) {
          view.pdfPage = pdfPage
          const viewport = pdfPage.getViewport({ scale: PixelsPerInch.PDF_TO_CSS_UNITS })
          cssWidth = viewport.width
          cssHeight = viewport.height
          const box: readonly number[] | undefined = viewport.viewBox
          view.viewport = {
            rotation: viewport.rotation ?? pdfPage.rotate ?? 0,
            viewBox: box ?? [0, 0, cssWidth / PixelsPerInch.PDF_TO_CSS_UNITS, cssHeight / PixelsPerInch.PDF_TO_CSS_UNITS],
          }
        },
      }
      Object.defineProperties(div, {
        offsetTop: {
          configurable: true,
          get: () => {
            if (!div.isConnected) return 0
            let top = PAGE_GAP_PX
            for (let prior = 0; prior < index; prior++) {
              const previous = views()[prior]!
              if (previous.div.isConnected) top += previous.height + PAGE_GAP_PX
            }
            return top
          },
        },
        clientWidth: { configurable: true, get: () => view.width },
        clientHeight: { configurable: true, get: () => view.height },
      })
      return view
    })
    this.options.eventBus.dispatch('pagesinit')
  }
  /** PDF.js fetches pages 2..N after the first paint and skips views already populated via `setPdfPage`. */
  async loadPages(): Promise<void> {
    await Promise.all(this.pageViews.map(async (view, index) => {
      if (index === 0 || view.pdfPage !== null) return
      await this.document!.getPage(index + 1).then(
        (loaded) => { if (view.pdfPage === null) view.setPdfPage(loaded) },
        () => {},
      )
    }))
    this.options.eventBus.dispatch('pagesloaded', { pagesCount: this.pageViews.length })
    await new Promise<void>(resolve => requestAnimationFrame(() => { resolve() }))
  }
}

/** @returns a PDF whose pages are 1,000 × 1,200 CSS pixels at actual size unless custom point sizes are given. */
export function pdfDocument(
  numPages = 3,
  widthsPt: readonly number[] = [],
  heightsPt: readonly number[] = [],
  rotations: readonly number[] = [],
): PDFDocumentProxy {
  const pages = Array.from({ length: numPages }, (_, index) => {
    const widthPt = widthsPt[index] ?? 750
    const heightPt = heightsPt[index] ?? 900
    const rotation = rotations[index] ?? 0
    const sideways = rotation % 180 !== 0
    return {
      rotate: rotation,
      view: [0, 0, widthPt, heightPt],
      getViewport: ({ scale }: { scale: number }) => ({
        width: (sideways ? heightPt : widthPt) * scale,
        height: (sideways ? widthPt : heightPt) * scale,
        rotation,
        viewBox: [0, 0, widthPt, heightPt],
      }),
    } as PDFPageProxy
  })
  const source: Pick<PDFDocumentProxy, 'numPages' | 'getPage'> = { numPages, getPage: async number => pages[number - 1]! }
  return source as PDFDocumentProxy
}

/** @returns a way to deliver resize notifications to a mounted scrollport. */
export function mockResize(): (target: Element) => void {
  const listeners = new Map<() => void, Element>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: () => void) {}
    observe(target: Element): void { listeners.set(this.callback, target) }
    disconnect(): void { listeners.delete(this.callback) }
  })
  return (target) => {
    for (const [notify, node] of listeners) if (node === target) notify()
  }
}
