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

/** The document is attached first; a test controls when page regions are ready and drawing can start. */
export class PDFViewer {
  static readonly created = vi.fn<(viewer: PDFViewer) => void>()
  private scale = 1
  private pages: HTMLDivElement[] = []
  private widths: number[] = []
  currentPageNumber = 1
  document: PDFDocumentProxy | null = null
  readonly update = vi.fn<() => void>()
  readonly preset = vi.fn<(zoom: number) => void>()
  readonly setDocument = vi.fn((source: PDFDocumentProxy | null) => {
    this.document = source
    this.options.viewer.replaceChildren()
    this.pages = []
    this.widths = []
  })
  readonly updateScale = vi.fn(({ scaleFactor }: { scaleFactor: number }) => {
    this.scale = Math.round(this.scale * scaleFactor * 100) / 100
  })
  constructor(readonly options: ViewerOptions) { PDFViewer.created(this) }
  get container(): HTMLDivElement { return this.options.container }
  get pagesCount(): number { return this.pages.length }
  /** As in PDF.js, a page view reports its width at the current scale. */
  getPageView(index: number) {
    return { div: this.pages[index]!, scale: this.scale, width: this.widths[index]! * this.scale }
  }
  get currentScale(): number { return this.scale }
  set currentScale(scale: number) {
    if (this.pagesCount === 0) throw new Error('Cannot scale before pagesinit')
    this.scale = scale
    this.preset(scale)
  }
  /** As in PDF.js, every page view starts with the first page's size. */
  initialize(first = 1000): void {
    this.widths = Array.from({ length: this.document!.numPages }, () => first)
    this.pages = Array.from({ length: this.document!.numPages }, (_, index) => {
      const page = document.createElement('div')
      page.setAttribute('role', 'region')
      page.dataset.pageNumber = String(index + 1)
      this.options.viewer.append(page)
      return page
    })
    this.options.eventBus.dispatch('pagesinit')
  }
  /** PDF.js fetches the remaining pages after the first paint and then knows their own sizes. */
  async loadPages(): Promise<void> {
    const loaded = await Promise.all(this.pages.map((_, index) => this.document!.getPage(index + 1)))
    this.widths = loaded.map(page => page.getViewport({ scale: PixelsPerInch.PDF_TO_CSS_UNITS }).width)
    this.options.eventBus.dispatch('pagesloaded', { pagesCount: this.pages.length })
  }
}

/** @returns a PDF whose pages are 1,000 CSS pixels wide at actual size, or as wide as the given points. */
export function pdfDocument(numPages = 3, points: readonly number[] = []): PDFDocumentProxy {
  const pages = Array.from({ length: numPages }, (_, index) => (
    { getViewport: ({ scale }: { scale: number }) => ({ width: (points[index] ?? 750) * scale }) } as PDFPageProxy))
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
