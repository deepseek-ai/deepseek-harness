/** Animate the preview locally from window coordinates and the latest pointer action. */
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PointerCue } from '../cue.ts'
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

// Sample the preview's cubic-bezier(0.2, 0, 0.2, 1) once per step, then let CSS advance it.
function position(progress: number): number {
  let t = progress
  for (let i = 0; i < 8; i++) {
    const x = t * (0.6 + t * (t - 0.6))
    const slope = 0.6 - 1.2 * t + 3 * t * t
    t = Math.min(1, Math.max(0, t - (x - progress) / slope))
  }
  return t * t * (3 - 2 * t)
}

function cadence(ms: number, frameRate: number): string {
  // Hold each sample for one preview interval, clipping only the last interval to the end of the move.
  const interval = Math.max(1000 / frameRate, ms / 600)
  const frames = Math.ceil(ms / interval)
  if (frames < 2) return 'step-end'
  const stops = Array.from({ length: frames }, (_, i) => {
    const start = i * interval / ms
    const end = Math.min(1, (i + 1) * interval / ms)
    return `${position(start)} ${start * 100}% ${end * 100}%`
  })
  return 'linear(' + stops.join(', ') + ', 1 100%)'
}

type MotionProps = Pick<Props, 'width' | 'height' | 'frameRate'> & { cue: z.infer<typeof PointerCue> }

function Motion({ cue, width, height, frameRate }: MotionProps): ReactNode {
  // Late mounts join the action in progress. Geometry-only updates keep its clock running.
  const [elapsed] = useState(() => Math.max(0, Date.now() - cue.startedAt))
  const { fromX, fromY, x, y, toX, toY, travelMs, dragMs, clicks, holdMs, reducedMotion } = cue
  const translate = (dx: number, dy: number) => `translate(${dx / width * 100}%, ${dy / height * 100}%)`
  const drag = toX !== x || toY !== y
  const travel = reducedMotion ? 0 : travelMs
  const slide = drag && !reducedMotion ? Math.max(60, dragMs) : 0
  const approachCurve = useMemo(() => cadence(travel, frameRate), [travel, frameRate])
  const slideCurve = useMemo(() => cadence(slide, frameRate), [slide, frameRate])

  // All offsets start at the same action epoch. The grip starts at contact, after the press.
  const down = 75
  const contact = travel + down
  const slideStart = reducedMotion ? 200 : contact + 200
  const lift = contact + holdMs
  const pressAgain = lift + 60
  const lastContact = clicks > 1 ? pressAgain + 58.5 : contact
  const release = drag ? slideStart + slide : lastContact + holdMs
  const delay = (at: number) => `${at - elapsed}ms`
  const style = {
    '--from': translate(fromX, fromY), '--at': translate(x, y), '--delta': translate(toX - x, toY - y),
    '--begin': delay(0), '--travel': `${travel}ms`, '--approach-curve': approachCurve,
    '--press': delay(travel), '--down': `${down}ms`, '--contact': delay(contact),
    '--lift': delay(lift), '--press-again': delay(pressAgain), '--second': delay(lastContact),
    '--start': delay(slideStart), '--slide': `${slide}ms`, '--slide-curve': slideCurve,
    '--release': delay(release),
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
          <span className={css.tip} data-pressed={clicks > 0 || undefined} data-double={clicks > 1 || undefined} />
        </div>
      </div>
    </div>
  )
}
