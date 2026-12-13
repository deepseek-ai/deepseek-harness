/** One capture's floating preview panel: the picture moves it, a corner resizes it, and a round button closes it. */
import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { IconCloseOutlineRegular, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AppCastMedia, AppCastPointer, AppCastState, AppCastWindow } from '../types.ts'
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
} & Pick<FloatLayerProps, 't' | 'raise' | 'move' | 'resize' | 'dismiss' | 'retry' | 'openPermissions' | 'attach' | 'reducedMotion'>

/** A press being followed: its pointer, the dragged corner (none for a move), and the panel as drawn at the press. */
interface Gesture {
  readonly pointerId: number
  readonly corner: FloatCorner | undefined
  readonly x: number
  readonly y: number
  readonly start: FloatRect
  readonly bounds: FloatBounds
  readonly resist: boolean
}

const CORNERS: readonly FloatCorner[] = ['nw', 'ne', 'sw', 'se']

/** Keep the pointer's events on the pressed element until the gesture ends; jsdom has no pointer capture. */
function capture(element: HTMLElement, pointerId: number): void {
  if (typeof element.setPointerCapture === 'function') element.setPointerCapture(pointerId)
}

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
 * the eased return starts from the position the panel keeps.
 * @param props Capture, panel record, viewport, stacking rank, copy and layer operations.
 * @returns The panel.
 */
export function Panel({
  state, panel, bounds, depth, t, raise, move, resize, dismiss, retry, openPermissions, attach, reducedMotion,
}: PanelProps): ReactNode {
  const gesture = useRef<Gesture | undefined>(undefined)
  const [preview, setPreview] = useState<FloatRect>()
  const [returning, setReturning] = useState(false)
  const rest = drawnRect(panel.rect, panel.ratio, bounds)
  const rect = preview ?? rest
  const label = [state.window?.appName, state.window?.title].filter(Boolean).join(' · ') || t('title')

  const press = (corner: FloatCorner | undefined) => (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || event.target instanceof Element && event.target.closest('button')) return
    gesture.current = {
      pointerId: event.pointerId, corner, x: event.clientX, y: event.clientY, start: rest, bounds, resist: !reducedMotion(),
    }
    setReturning(false)
    capture(event.currentTarget, event.pointerId)
  }
  /** The gesture `event` belongs to; another pointer's events change nothing. */
  const ongoing = (event: PointerEvent<HTMLElement>): Gesture | undefined =>
    gesture.current?.pointerId === event.pointerId ? gesture.current : undefined
  const follow = (event: PointerEvent<HTMLElement>): void => {
    const active = ongoing(event)
    if (active !== undefined) setPreview(frameOf(active, event.clientX, event.clientY, panel.ratio).drawn)
  }
  const release = (event: PointerEvent<HTMLElement>): void => {
    const active = ongoing(event)
    if (active === undefined) return
    gesture.current = undefined
    setPreview(undefined)
    const { drawn, kept } = frameOf(active, event.clientX, event.clientY, panel.ratio)
    if (!sameRect(kept, active.start)) {
      if (active.corner === undefined) move(state.id, kept.x, kept.y)
      else resize(state.id, kept)
    }
    setReturning(!sameRect(drawn, kept))
  }
  const cancel = (event: PointerEvent<HTMLElement>): void => {
    if (ongoing(event) === undefined) return
    gesture.current = undefined
    setPreview(undefined)
  }

  return (
    <section
      className={css.panel}
      aria-label={label}
      aria-busy={state.status === 'starting'}
      data-returning={returning || undefined}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, zIndex: depth }}
      onPointerDown={() => { raise(state.id) }}
      onPointerMove={follow}
      onPointerUp={release}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onTransitionEnd={(event) => { if (event.target === event.currentTarget) setReturning(false) }}
    >
      <div className={css.surface} onPointerDown={press(undefined)}>
        {state.status === 'streaming' && state.media !== undefined && (
          <Screen key={state.media.rx} media={state.media} attach={attach} failure={t('failureDisplay')}
            pointer={state.pointer} source={state.window} />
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
 * @param props Transport, attach operation, failure prefix and virtual pointer in source window coordinates.
 * @returns The frame element and any failure that ended the display.
 */
function Screen({ media, attach, failure, pointer, source }: {
  readonly pointer: AppCastPointer | undefined
  readonly source: AppCastWindow | undefined
  readonly media: AppCastMedia
  readonly attach: AttachDisplay
  readonly failure: string
}): ReactNode {
  const [error, setError] = useState<string>()
  const [connect] = useState(() => (element: HTMLDivElement) => attach(element, media, setError))
  return <>
    <div ref={connect} className={css.screen} />
    {error === undefined && pointer && source && <Pointer pointer={pointer} source={source} />}
    {error !== undefined && <p className={css.notice} role="alert">{failure} {error}</p>}
  </>
}

/** Both translated boxes span the picture. Resizing the panel scales travel distances but keeps the tip legible. */
function Pointer({ pointer, source }: { readonly pointer: AppCastPointer; readonly source: AppCastWindow }): ReactNode {
  const { x, y, gesture, reducedMotion } = pointer
  const translate = (dx: number, dy: number): string => `translate(${dx / source.width * 100}%, ${dy / source.height * 100}%)`
  const drag = gesture.kind === 'drag' ? gesture : undefined
  const endX = drag?.toX ?? x
  const endY = drag?.toY ?? y
  return (
    <div aria-hidden="true" className={css.pointer} data-gesture={gesture.kind} data-static={reducedMotion || undefined}
      style={{ transform: translate(endX, endY) }}>
      <div key={pointer.sequence} className={css.travel}
        style={drag && { '--drag-from': translate(x - endX, y - endY), animationDuration: `${drag.durationMs}ms` } as CSSProperties}>
        {gesture.kind === 'click' && <span className={css.ripple} style={{ animationIterationCount: gesture.count }} />}
        <span className={css.tip} />
      </div>
    </div>
  )
}
