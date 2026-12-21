/** PDF page presentation; binary content and tab information come from the document owner. */
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { PixelsPerInch, type PDFPageProxy } from 'pdfjs-dist'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { DocumentPreviewProps } from '../document/contract.ts'
import type { PdfPosition, PdfStore, PdfView } from './store.ts'
import { openPdf } from './runtime.ts'
import { PdfWorkerFailure } from './errors.ts'
import { PreviewViewer } from './viewer.ts'
import type { ZoomViewportProps } from '../zoom/ZoomViewport.tsx'
import type { ZoomLabels, ZoomPreference } from '../zoom/types.ts'
import type {} from './locales.ts'
import css from './PdfBody.module.css'

/** A record's viewing preferences survive body unmounts and leave with the tab. */
export interface PdfBodyInjected {
  /**
   * Retain viewing preferences until the tab record ends.
   * @param tabId - owning tab.
   * @param signal - tab-record lifetime, not body visibility.
   */
  readonly retainTab: (tabId: TabId, signal: AbortSignal) => void
  /** Main-bundle viewport reused by the lazy PDF body. */
  readonly ZoomViewport: ComponentType<ZoomViewportProps>
}

/** Standard document props plus the PDF entry's locale, viewing store, and lifetime callback. */
export type PdfBodyProps = DocumentPreviewProps & PropsLocale<'sidebarPdf'> & PropsStore<PdfStore> & PdfBodyInjected

type LoadState =
  | {
    readonly kind: 'loaded'
    readonly data: Uint8Array<ArrayBuffer>
    readonly width: number
    readonly applyZoom: NonNullable<ZoomViewportProps['applyZoom']>
  }
  | { readonly kind: 'failed'; readonly data: Uint8Array<ArrayBuffer>; readonly error: unknown }

const DEFAULT_PDF_VIEW: PdfView = { position: { page: 1 } }
const FIT_WIDTH: ZoomPreference = { kind: 'fit-width' }
/** Document background kept visible beside a fitted page: 12px on each side. */
const SIDE_INSETS = 24

/**
 * Present a PDF with tab-local viewing preferences and component-owned rendering resources.
 * @param props - complete bytes, framework-owned tab/store/locale seats, and main-bundle loading content.
 * @returns the PDF reader.
 */
export function PdfBody(props: PdfBodyProps & { readonly loading: ReactNode }): ReactNode {
  const { tab } = props.useTabInfo()
  const view = props.useStore(state => state.byTab[tab.id] ?? DEFAULT_PDF_VIEW)
  const data = props.content.kind === 'bytes' ? props.content.data : undefined
  const [load, setLoad] = useState<LoadState>()
  const [attempt, setAttempt] = useState(0)
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<PreviewViewer>(undefined)
  const { retainTab, actions, t, ZoomViewport } = props
  const preference = view.zoom ?? FIT_WIDTH
  const labels: ZoomLabels = {
    controls: t('zoomControls'), menu: t('zoomMenu'), out: t('zoomOut'), into: t('zoomIn'),
    fitWidth: t('zoomFitWidth'), value: percent => t('zoomValue', { percent }),
  }
  const pageLabel = useCallback((page: number) => t('pageImage', { page }), [t])
  const failedPageLabel = useCallback((page: number) => t('pageFailed', { page }), [t])
  const latest = useRef({ position: view.position, pageLabel, failedPageLabel })
  latest.current = { position: view.position, pageLabel, failedPageLabel }
  const positionChanged = useCallback((position: PdfPosition): void => {
    actions.position(tab.id, position)
  }, [actions, tab.id])
  const pageFailed = useCallback((page: number): void => {
    actions.failPage(tab.id, page)
  }, [actions, tab.id])
  const setPreference = useCallback((value: ZoomPreference): void => {
    // Choosing Fit width sets the scale that fits the page in view. Only a tab without a chosen scale
    // keeps fitting its first page as the pane resizes. Before that page's dimensions load there is nothing to fit.
    const scale = value.kind === 'fixed' ? value.scale : viewer.current?.fitZoom(SIDE_INSETS)
    if (scale !== undefined) actions.zoom(tab.id, { kind: 'fixed', scale })
  }, [actions, tab.id])
  const retry = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => { viewer.current?.labelPages(pageLabel, failedPageLabel) }, [pageLabel, failedPageLabel])
  useEffect(() => { retainTab(tab.id, tab.signal) }, [retainTab, tab.id, tab.signal])
  useEffect(() => {
    if (data === undefined || tab.signal.aborted) return
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, tab.signal])
    setLoad(undefined)
    actions.clearFailedPages(tab.id)
    const fail = (error: unknown): void => {
      if (signal.aborted) return
      lifetime.abort()
      setLoad({ kind: 'failed', data, error })
    }
    const session = openPdf(data, signal, fail)
    signal.addEventListener('abort', () => {
      viewer.current?.destroy()
      viewer.current = undefined
      actions.clearFailedPages(tab.id)
      void session.dispose()
    }, { once: true })
    void session.document.then(async (document) => {
      signal.throwIfAborted()
      const savedPosition = latest.current.position
      const targetPage = Math.min(savedPosition.page, document.numPages)
      // PDF.js caches loaded pages. Preload the saved target page in parallel so pagesinit sizes it on first paint.
      const firstRequest = document.getPage(1)
      const targetOutcome = targetPage > 1
        ? (await Promise.allSettled([firstRequest, document.getPage(targetPage)]))[1]
        : undefined
      const first = await firstRequest
      signal.throwIfAborted()
      let initialPage: PDFPageProxy | 'failed' | undefined
      if (targetOutcome !== undefined) {
        initialPage = targetOutcome.status === 'fulfilled' ? targetOutcome.value : 'failed'
      }
      const { width } = first.getViewport({ scale: PixelsPerInch.PDF_TO_CSS_UNITS })
      setLoad({
        kind: 'loaded', data, width,
        applyZoom(zoom, options) {
          if (signal.aborted) return
          if (viewer.current !== undefined) {
            viewer.current.applyZoom(zoom, options)
            return
          }
          // The viewport supplies its first measured zoom after its DOM ref is attached.
          viewer.current = new PreviewViewer(host.current as HTMLDivElement, document, {
            pageLabel: latest.current.pageLabel, failedPageLabel: latest.current.failedPageLabel,
            position: savedPosition, ...(initialPage === undefined ? {} : { initialPage }),
            zoom, onPosition: positionChanged, onPageFailure: pageFailed,
          })
        },
      })
    }).catch(fail)
    return () => { lifetime.abort() }
  }, [actions, attempt, data, pageFailed, positionChanged, tab.id, tab.signal])

  if (data === undefined) return <p className={css.status} role="alert">{t('unsupported')}</p>
  if (load?.data !== data) return props.loading
  if (load.kind === 'failed') {
    return <div className={css.status} role="alert">
      <span>{failureText(load.error, t)}</span>
      <Button size="sm" onClick={retry}>{t('retry')}</Button>
    </div>
  }
  return <ZoomViewport preference={preference} intrinsicWidth={load.width} horizontalInset={SIDE_INSETS} labels={labels}
    signal={tab.signal} onPreference={setPreference} applyZoom={load.applyZoom}>
    <div ref={host} className={css.body} data-pdf-preview />
  </ZoomViewport>
}

function failureText(error: unknown, t: PropsLocale<'sidebarPdf'>['t']): string {
  if (error instanceof PdfWorkerFailure) return t('workerFailed')
  if (error instanceof Error && error.name === 'PasswordException') return t('password')
  return t('failed', { message: error instanceof Error ? error.message : String(error) })
}
