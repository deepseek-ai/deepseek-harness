/** One capture's floating preview panel: the picture moves it, a corner resizes it, and a round button closes it. */
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { IconCloseOutlineRegular, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AppCastOverlay, AppCastMedia, AppCastState, AppCastWindow } from '../types.ts'
import type { AttachDisplay } from './display.ts'
import type { FloatLayerProps } from './FloatLayer.tsx'
import type { CastPanel } from './floats.ts'
import { failureKey } from './locales.ts'
import {
  drawnRect, movedFrame, resizedRect, sameRect, type DragFrame, type FloatBounds, type FloatCorner, type FloatRect,
} from './float-geometry.ts'
import css from './FloatLayer.module.css'

/** One panel's capture, geometry and copy, with the layer operations it calls. */
export type PanelProps = {
  readonly state: AppCastState
  readonly panel: CastPanel
  readonly bounds: FloatBounds
  /** Stacking rank among the shown panels; 1 is the lowest. */
  readonly depth: number
} & Pick<FloatLayerProps, 'renderSlot' | 't' | 'raise' | 'move' | 'resize' | 'dismiss' | 'retry' | 'openPermissions' | 'attach' | 'reducedMotion'>

/** The dragged corner (none for a move) and the panel as drawn at the press. */
interface Gesture {
  readonly corner: FloatCorner | undefined
  readonly x: number
  readonly y: number
  readonly start: FloatRect
  readonly bounds: FloatBounds
  readonly resist: boolean
}

const CORNERS: readonly FloatCorner[] = ['nw', 'ne', 'sw', 'se']

/** Where a gesture draws the panel for a pointer position, and what its release keeps. */
function frameOf(gesture: Gesture, x: number, y: number, ratio: number): DragFrame {
  const dx = x - gesture.x
  const dy = y - gesture.y
  if (gesture.corner === undefined) return movedFrame(gesture.start, dx, dy, gesture.bounds, gesture.resist)
  const resized = resizedRect(gesture.start, gesture.corner, dx, dy, ratio, gesture.bounds)
  return { drawn: resized, kept: resized }
}

/**
 * Show a capture in a panel without a title bar. Pressing the panel raises it; dragging the picture moves it, with
 * resistance past a viewport edge and an eased return on release unless reduced motion is requested; dragging a corner
 * resizes it proportionally around the opposite corner. A press released in place records nothing, and a press during
 * the eased return starts from the position the panel keeps. The window follows the pointer through capture loss
 * until release, cancellation or loss of window focus. The pressed handle covers embedded pages for that lifetime.
 * @param props Capture, panel record, viewport, stacking rank, copy and layer operations.
 * @returns The panel.
 */
export function Panel({
  state, panel, bounds, depth, renderSlot, t, raise, move, resize, dismiss, retry, openPermissions, attach, reducedMotion,
}: PanelProps): ReactNode {
  const tracking = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { tracking.current?.abort() }, [])
  const ratio = useRef(panel.ratio)
  ratio.current = panel.ratio
  const [preview, setPreview] = useState<FloatRect>()
  const [returning, setReturning] = useState(false)
  const rest = drawnRect(panel.rect, panel.ratio, bounds)
  const rect = preview ?? rest
  const label = [state.window?.appName, state.window?.title].filter(Boolean).join(' · ') || t('title')

  const press = (corner: FloatCorner | undefined) => (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || event.target instanceof Element && event.target.closest('button')) return
    const { currentTarget, pointerId } = event
    const view = currentTarget.ownerDocument.defaultView
    /* v8 ignore if -- A pointer press on a mounted preview has an owner window. */
    if (view === null) return
    const active: Gesture = {
      corner, x: event.clientX, y: event.clientY, start: rest, bounds, resist: !reducedMotion(),
    }
    tracking.current?.abort()
    setPreview(undefined)
    setReturning(false)

    // Chromium can drop capture before pointerup. The release may then land outside the panel.
    if (typeof currentTarget.setPointerCapture === 'function') currentTarget.setPointerCapture(pointerId)
    const controller = new view.AbortController()
    tracking.current = controller
    const { signal } = controller
    currentTarget.setAttribute('data-dragging', '')
    signal.addEventListener('abort', () => { currentTarget.removeAttribute('data-dragging') }, { once: true })
    const end = (): void => {
      controller.abort()
      tracking.current = undefined
      setPreview(undefined)
    }
    view.addEventListener('pointermove', (moved) => {
      if (moved.pointerId !== pointerId) return
      setPreview(frameOf(active, moved.clientX, moved.clientY, ratio.current).drawn)
    }, { signal, capture: true })
    view.addEventListener('pointerup', (released) => {
      if (released.pointerId !== pointerId) return
      end()
      const { drawn, kept } = frameOf(active, released.clientX, released.clientY, ratio.current)
      if (!sameRect(kept, active.start)) {
        if (corner === undefined) move(state.id, kept.x, kept.y)
        else resize(state.id, kept)
      }
      setReturning(!sameRect(drawn, kept))
    }, { signal, capture: true })
    view.addEventListener('pointercancel', (cancelled) => {
      if (cancelled.pointerId === pointerId) end()
    }, { signal, capture: true })
    view.addEventListener('blur', end, { signal })
  }

  return (
    <section
      className={css.panel}
      aria-label={label}
      aria-busy={state.status === 'starting'}
      data-returning={returning || undefined}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, zIndex: depth }}
      onPointerDown={() => { raise(state.id) }}
      onTransitionEnd={(event) => { if (event.target === event.currentTarget) setReturning(false) }}
    >
      <div className={css.surface} onPointerDown={press(undefined)}>
        {state.status === 'streaming' && state.media !== undefined && (
          <Screen key={state.media.rx} media={state.media} attach={attach} failure={t('failureDisplay')}
            renderSlot={renderSlot} overlays={state.overlays} source={state.window} />
        )}
        {state.status === 'starting' && <IconLoadingOutlineRegular className={css.spinner} size={24} />}
        {state.status === 'failed' && state.failure !== undefined && (
          <div className={css.notice} role="alert">
            <p title={state.failure.detail}>{t(failureKey(state.failure.code))}</p>
            <div className={css.actions}>
              {state.failure.code === 'screen-recording-required' && (
                <button type="button" onClick={() => { openPermissions() }}>{t('openPermissions')}</button>
              )}
              <button type="button" onClick={() => { retry(state) }}>{t('retry')}</button>
            </div>
          </div>
        )}
        <span className={css.caption}>{label}{state.active && <> · {t('active')}</>}</span>
      </div>
      {CORNERS.map(corner => <div key={corner} className={css.corner} data-corner={corner} onPointerDown={press(corner)} />)}
      <button type="button" className={css.close} aria-label={t('close', { name: label })} onClick={() => { dismiss(state) }}>
        <IconCloseOutlineRegular size={16} />
      </button>
    </section>
  )
}

/**
 * The capture's frames. The element attaches the receive channel when it mounts and detaches it when it unmounts, so
 * one instance shows one channel for its whole life.
 * @param props Document channel and overlays, source dimensions, attach operation and localized failure prefix.
 * @returns The frame element and any failure that ended the display.
 */
function Screen({ media, attach, failure, overlays, source, renderSlot }: Pick<FloatLayerProps, 'renderSlot'> & {
  readonly overlays: readonly AppCastOverlay[] | undefined
  readonly source: AppCastWindow | undefined
  readonly media: AppCastMedia
  readonly attach: AttachDisplay
  readonly failure: string
}): ReactNode {
  const [error, setError] = useState<string>()
  const [connect] = useState(() => (element: HTMLDivElement) => attach(element, media, setError))
  return <>
    <div ref={connect} className={css.screen} />
    {error === undefined && source && overlays?.map(layer => (
      <Overlay key={layer.key} layer={layer} source={source} renderSlot={renderSlot} />
    ))}
    {error !== undefined && <p className={css.notice} role="alert">{failure} {error}</p>}
  </>
}

/** Position the slot relative to the document even when its target is a moving transient. */
function Overlay({ layer, source, renderSlot }: Pick<FloatLayerProps, 'renderSlot'> & {
  readonly layer: AppCastOverlay
  readonly source: AppCastWindow
}): ReactNode {
  const { rect, key, data, frameRate } = layer
  const { width, height } = rect ?? source
  const placement = rect && {
    left: `${rect.x / source.width * 100}%`, top: `${rect.y / source.height * 100}%`,
    width: `${rect.width / source.width * 100}%`, height: `${rect.height / source.height * 100}%`,
  }
  return <div className={css.overlay} style={placement} aria-hidden="true">
    {renderSlot('app-cast.overlay', { data, width, height, frameRate }, { entryKey: key })}
  </div>
}
