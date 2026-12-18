/** Shared zoom viewport, gesture handling, anchoring, and fit-width measurement. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent,
  type ReactNode, type RefCallback } from 'react'
import { DOCUMENT_ZOOM, ZoomControls, type ZoomControlsHandle } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { FIT_WIDTH, type ZoomLabels, type ZoomPreference } from './types.ts'
import css from './ZoomViewport.module.css'

const PINCH_SETTLE_DELAY_MS = 120
const CONTROLS_HIDE_DELAY_MS = 420
const CONTROLS_REVEAL_HEIGHT_PX = 72

interface ZoomOrigin {
  readonly clientX: number
  readonly clientY: number
}

interface PointerAnchor extends ZoomOrigin {
  readonly surface: HTMLElement
  readonly x: number
  readonly y: number
}

function pointerAnchor(clientX: number, clientY: number): PointerAnchor | undefined {
  const lookup: unknown = Reflect.get(document, 'elementFromPoint')
  if (typeof lookup !== 'function') return undefined
  const hit: unknown = Reflect.apply(lookup, document, [clientX, clientY])
  const surface = (hit as Element | null)?.closest<HTMLElement>('[data-document-zoom-surface]')
  if (surface == null) return undefined
  const bounds = surface.getBoundingClientRect()
  return { surface, x: clientX - bounds.left, y: clientY - bounds.top, clientX, clientY }
}

/** @returns an actual-size scale that only shrinks content wider than the viewport. */
export function fitWidthZoom(viewportWidth: number, intrinsicWidth: number | undefined, horizontalInset = 0): number {
  if (intrinsicWidth === undefined || intrinsicWidth <= 0) return 1
  return Math.min(1, Math.max(1, viewportWidth - horizontalInset) / intrinsicWidth)
}

/** Shared viewport inputs for renderer-owned content and tab state. */
export interface ZoomViewportProps {
  readonly preference: ZoomPreference
  readonly intrinsicWidth: number | undefined
  readonly horizontalInset?: number
  readonly labels: ZoomLabels
  readonly signal: AbortSignal
  readonly scrollportRef: RefCallback<HTMLElement>
  /** Reports the reader's choice. The viewport shows the preference its owner then passes back. */
  readonly onPreference: (preference: ZoomPreference) => void
  /** The renderer scales and anchors its own content; otherwise the viewport scales a CSS surface. */
  readonly applyZoom?: (zoom: number, origin?: ZoomOrigin) => void
  readonly children: ReactNode
}

/**
 * Keep zoom controls and trackpad gestures independent from document rendering.
 * @param props - renderer content, intrinsic width, tab preference, and localized labels.
 * @returns the owned scrollport and floating zoom controls.
 */
export function ZoomViewport(props: ZoomViewportProps): ReactNode {
  const { applyZoom } = props
  const [viewportWidth, setViewportWidth] = useState(0)
  const [controlsVisible, setControlsVisible] = useState(false)
  const fitZoom = fitWidthZoom(viewportWidth, props.intrinsicWidth, props.horizontalInset)
  const zoom = props.preference.kind === 'fit-width' ? fitZoom : props.preference.scale
  const zoomRef = useRef(zoom)
  const modeRef = useRef(props.preference.kind)
  const frame = useRef<HTMLElement | null>(null)
  const scrollport = useRef<HTMLDivElement | null>(null)
  const controls = useRef<ZoomControlsHandle>(null)
  const pinchZoomRef = useRef<number | undefined>(undefined)
  const pinchTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const controlsHideTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pointerInRevealZone = useRef(false)
  const controlsActive = useRef(false)
  const clearControlsHide = useCallback((): void => {
    clearTimeout(controlsHideTimer.current)
    controlsHideTimer.current = undefined
  }, [])
  const showControls = useCallback((): void => {
    clearControlsHide()
    setControlsVisible(true)
  }, [clearControlsHide])
  const scheduleControlsHide = useCallback((): void => {
    clearControlsHide()
    if (pointerInRevealZone.current || controlsActive.current || pinchTimer.current !== undefined) return
    controlsHideTimer.current = setTimeout(() => {
      controlsHideTimer.current = undefined
      setControlsVisible(false)
    }, CONTROLS_HIDE_DELAY_MS)
  }, [clearControlsHide])
  const handleControlsActive = useCallback((active: boolean): void => {
    controlsActive.current = active
    if (active) showControls()
    else scheduleControlsHide()
  }, [scheduleControlsHide, showControls])
  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLElement>): void => {
    const inRevealZone = event.pointerType === 'mouse'
      && event.clientY >= event.currentTarget.getBoundingClientRect().bottom - CONTROLS_REVEAL_HEIGHT_PX
    pointerInRevealZone.current = inRevealZone
    if (inRevealZone) showControls()
    else scheduleControlsHide()
  }, [scheduleControlsHide, showControls])
  const handlePointerLeave = useCallback((): void => {
    pointerInRevealZone.current = false
    scheduleControlsHide()
  }, [scheduleControlsHide])
  const attachScrollport = useCallback((node: HTMLDivElement | null): void => {
    scrollport.current = node
    props.scrollportRef(node)
  }, [props.scrollportRef])
  const display = useCallback((next: number, mode: ZoomPreference['kind'], origin?: ZoomOrigin): void => {
    zoomRef.current = next
    modeRef.current = mode
    frame.current?.setAttribute('data-document-zoom-mode', mode)
    controls.current?.showZoom(next)
    if (applyZoom === undefined) frame.current?.style.setProperty('--document-zoom', String(next))
    else if (origin === undefined) applyZoom(next)
    else applyZoom(next, origin)
  }, [applyZoom])
  const showZoom = useCallback((next: number, origin?: ZoomOrigin): number => {
    const node = scrollport.current as HTMLDivElement
    const previous = zoomRef.current
    next = Math.min(DOCUMENT_ZOOM.maximum, Math.max(DOCUMENT_ZOOM.minimum, next))
    // The viewer rounds gesture scales to whole percentages. Keep the next step and saved zoom in sync.
    if (applyZoom !== undefined && origin !== undefined) next = Math.round(next * 100) / 100
    if (next === previous) return previous
    if (applyZoom !== undefined) {
      display(next, 'fixed', origin)
      return next
    }
    const bounds = node.getBoundingClientRect()
    const x = origin === undefined ? node.clientWidth / 2 : origin.clientX - bounds.left
    const y = origin === undefined ? node.clientHeight / 2 : origin.clientY - bounds.top
    const anchor = pointerAnchor(bounds.left + x, bounds.top + y)
    const previousScrollLeft = node.scrollLeft
    const previousScrollTop = node.scrollTop
    const ratio = next / previous
    display(next, 'fixed')
    if (anchor === undefined) {
      node.scrollLeft = (previousScrollLeft + x) * ratio - x
      node.scrollTop = (previousScrollTop + y) * ratio - y
    } else {
      const nextBounds = anchor.surface.getBoundingClientRect()
      node.scrollLeft += nextBounds.left + anchor.x * ratio - anchor.clientX
      node.scrollTop += nextBounds.top + anchor.y * ratio - anchor.clientY
    }
    return next
  }, [applyZoom, display])
  const setZoom = useCallback((next: number): void => {
    clearTimeout(pinchTimer.current)
    pinchTimer.current = undefined
    pinchZoomRef.current = undefined
    props.onPreference({ kind: 'fixed', scale: showZoom(next) })
  }, [props.onPreference, showZoom])
  const fitWidth = useCallback((): void => {
    // The owner decides what fits. An unsettled pinch first returns to the committed scale.
    if (pinchTimer.current !== undefined) {
      clearTimeout(pinchTimer.current)
      pinchTimer.current = undefined
      pinchZoomRef.current = undefined
      display(zoom, props.preference.kind)
    }
    props.onPreference(FIT_WIDTH)
  }, [display, props.onPreference, props.preference.kind, zoom])

  useLayoutEffect(() => {
    const node = scrollport.current as HTMLDivElement
    const measure = (): void => { setViewportWidth(node.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [])
  const measurable = applyZoom === undefined || viewportWidth > 0
  useEffect(() => {
    if (pinchTimer.current === undefined && measurable) display(zoom, props.preference.kind)
  }, [display, measurable, props.preference.kind, zoom])
  useEffect(() => {
    const node = scrollport.current as HTMLDivElement
    const clearPendingPinch = (): void => {
      clearTimeout(pinchTimer.current)
      pinchTimer.current = undefined
      pinchZoomRef.current = undefined
      clearControlsHide()
    }
    const wheel = (event: WheelEvent): void => {
      if (!event.ctrlKey || props.signal.aborted) return
      event.preventDefault()
      showControls()
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? node.clientHeight : 1
      const delta = Math.max(-40, Math.min(40, event.deltaY * unit))
      // Accumulate the unrounded target across consecutive gesture events so small deltas at low
      // zoom still cross percentage boundaries instead of rounding back to the same step.
      const target = Math.min(DOCUMENT_ZOOM.maximum,
        Math.max(DOCUMENT_ZOOM.minimum, (pinchZoomRef.current ?? zoomRef.current) * Math.exp(-delta * 0.01)))
      pinchZoomRef.current = target
      showZoom(target, { clientX: event.clientX, clientY: event.clientY })
      clearTimeout(pinchTimer.current)
      pinchTimer.current = setTimeout(() => {
        pinchTimer.current = undefined
        pinchZoomRef.current = undefined
        props.onPreference({ kind: 'fixed', scale: zoomRef.current })
        scheduleControlsHide()
      }, PINCH_SETTLE_DELAY_MS)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    props.signal.addEventListener('abort', clearPendingPinch, { once: true })
    return () => {
      node.removeEventListener('wheel', wheel)
      props.signal.removeEventListener('abort', clearPendingPinch)
      clearPendingPinch()
    }
  }, [clearControlsHide, props.onPreference, props.signal, scheduleControlsHide, showControls, showZoom])

  return <section ref={frame} className={css.frame} data-document-zoom-frame
    data-document-zoom-mode={modeRef.current} style={{ '--document-zoom': applyZoom === undefined ? zoomRef.current : undefined,
      '--document-zoom-reveal-height': `${String(CONTROLS_REVEAL_HEIGHT_PX)}px` } as CSSProperties}
    onPointerMove={handlePointerMove} onPointerLeave={handlePointerLeave}>
    <div ref={attachScrollport} className={css.scrollport} data-document-zoom-scrollport>{props.children}</div>
    <div className={css.revealZone} data-document-zoom-reveal-zone aria-hidden="true" />
    {props.intrinsicWidth !== undefined && <ZoomControls ref={controls} zoom={zoomRef.current}
      // An unsettled pinch has left Fit width; otherwise the committed preference decides.
      fit={{ label: props.labels.fitWidth, onSelect: fitWidth,
        selected: pinchTimer.current === undefined && props.preference.kind === 'fit-width' }}
      labels={props.labels} visible={controlsVisible} onZoom={setZoom} onActiveChange={handleControlsActive} />}
  </section>
}

/** Shared surface class for actual-size and fit-width layout. */
export const zoomSurfaceClass = css.surface as string
