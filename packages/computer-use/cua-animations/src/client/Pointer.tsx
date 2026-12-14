/** Play the animator's motion in the preview's coordinate system, independently of video frames. */
import { useState, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ease, PointerCue, reboundMs } from '../cue.ts'
import css from './Pointer.module.css'

type Props = PropsRuntime<'app-cast.overlay'>

/**
 * Ignore an unrecognized snapshot without affecting the window or other overlays.
 * @param props Provider snapshot and target dimensions supplied by the preview.
 * @returns A pointer for this action, or nothing for invalid data.
 */
export function Pointer({ data, width, height, frameRate }: Props): ReactNode {
  const cue = PointerCue.safeParse(data)
  if (!cue.success) return null
  return <Motion key={cue.data.sequence} cue={cue.data} frameRate={frameRate} width={width} height={height} />
}

// Each plateau holds the native easing value until the next preview frame. CSS advances independently of JS.
function cadence(ms: number, frameRate: number): string {
  const frames = Math.min(600, Math.floor(ms * frameRate / 1000))
  if (frames < 2) return 'step-end'
  const stops = Array.from({ length: frames }, (_, i) =>
    [ease(i / frames).position, String(i / frames * 100) + '%', String((i + 1) / frames * 100) + '%'].join(' '))
  return 'linear(' + stops.join(', ') + ', 1 100%)'
}

type MotionProps = Pick<Props, 'width' | 'height' | 'frameRate'> & { cue: z.infer<typeof PointerCue> }

function Motion({ cue, width, height, frameRate }: MotionProps): ReactNode {
  // Late mounts join the action in progress. Geometry-only updates keep its clock running.
  const [elapsed] = useState(() => Math.max(0, Date.now() - cue.startedAt))
  const { fromX, fromY, x, y, toX, toY, travelMs, contactMs, dispatchMs, releaseMs, clicks, drag, reducedMotion } = cue
  const translate = (dx: number, dy: number) => `translate(${dx / width * 100}%, ${dy / height * 100}%)`
  const travel = reducedMotion ? 0 : travelMs
  const slide = reducedMotion ? 0 : releaseMs - dispatchMs
  const delay = (at: number) => String(at - elapsed) + 'ms'
  const style = {
    '--from': translate(fromX, fromY), '--at': translate(x, y), '--delta': translate(toX - x, toY - y),
    '--begin': delay(0), '--travel': String(travel) + 'ms', '--approach-curve': cadence(travel, frameRate),
    '--press': delay(travel), '--down': String(contactMs - travelMs) + 'ms', '--contact': delay(contactMs),
    '--start': delay(reducedMotion ? 200 : dispatchMs), '--slide': String(slide) + 'ms', '--slide-curve': cadence(slide, frameRate),
    '--release': delay(releaseMs), '--rebound': String(reboundMs) + 'ms',
  } as CSSProperties
  return (
    <div className={css.motion} style={style} data-static={reducedMotion || undefined}>
      {drag && (
        <svg className={css.trace} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
          <line x1={x} y1={y} x2={toX} y2={toY} vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      <div className={css.travel}>
        {clicks > 0 && <span className={css.ripple} />}
        {clicks > 1 && <span className={css.ripple} />}
        <div className={drag ? css.slide : undefined}>
          <span className={css.tip} data-pressed={clicks > 0 || undefined} />
        </div>
      </div>
    </div>
  )
}
