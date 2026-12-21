/** Animate the preview locally from window coordinates and the latest pointer action. */
import { useState, type CSSProperties, type ReactNode } from 'react'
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
export function Pointer({ data, width, height }: Props): ReactNode {
  const cue = PointerCue.safeParse(data)
  if (!cue.success) return null
  return <Motion key={cue.data.sequence} cue={cue.data} width={width} height={height} />
}

type MotionProps = Pick<Props, 'width' | 'height'> & { cue: z.infer<typeof PointerCue> }

function Motion({ cue, width, height }: MotionProps): ReactNode {
  // Late mounts join the action in progress. Geometry-only updates keep its clock running.
  const [elapsed] = useState(() => Math.max(0, Date.now() - cue.startedAt))
  const { fromX, fromY, x, y, toX, toY, travelMs, dragMs, clicks, holdMs, reducedMotion } = cue
  const translate = (dx: number, dy: number) => `translate(${dx / width * 100}%, ${dy / height * 100}%)`
  const drag = toX !== x || toY !== y
  const style = {
    '--from': translate(fromX, fromY), '--at': translate(x, y), '--delta': translate(toX - x, toY - y),
    '--begin': `${-elapsed}ms`, '--press': `${travelMs - elapsed}ms`,
    '--travel': `${travelMs}ms`, '--drag': `${dragMs}ms`, '--hold': `${holdMs}ms`,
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
