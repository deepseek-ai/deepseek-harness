/** Play the animator's motion in the preview's coordinate system, independently of video frames. */
import { useState, type CSSProperties, type ReactNode } from 'react'
import type { z } from 'zod'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PointerCue } from '../cue.ts'
import css from './Pointer.module.css'

type Props = PropsRuntime<'app-cast.post-effect'>

/**
 * Ignore an unrecognized snapshot without affecting the window or other post-effects.
 * @param props Provider snapshot and target dimensions supplied by the preview.
 * @returns A pointer for this action, or nothing for invalid data.
 */
export function Pointer({ data, width, height }: Props): ReactNode {
  const cue = PointerCue.safeParse(data)
  if (!cue.success) return null
  return <Motion key={cue.data.sequence} cue={cue.data} width={width} height={height} />
}

function Motion({ cue, width, height }: Pick<Props, 'width' | 'height'> & { cue: z.infer<typeof PointerCue> }): ReactNode {
  // A late mount joins the action in progress. A geometry update keeps its original animation clock.
  const [elapsed] = useState(() => Math.max(0, Date.now() - cue.startedAt))
  const { fromX, fromY, x, y, toX, toY, travelMs, dragMs, clicks, holdMs, reducedMotion } = cue
  const drag = toX !== x || toY !== y
  const translate = (dx: number, dy: number) => `translate(${dx / width * 100}%, ${dy / height * 100}%)`
  const travel = reducedMotion ? 0 : travelMs
  const grip = reducedMotion ? 200 : 275
  const slide = reducedMotion ? 0 : Math.max(60, dragMs)
  const style = {
    '--from': translate(fromX, fromY), '--at': translate(x, y), '--delta': translate(toX - x, toY - y),
    '--travel': `${travel}ms`, '--elapsed': `${-elapsed}ms`, '--contact': `${travel + 75 - elapsed}ms`,
    '--slide': `${slide}ms`, '--start': `${travel + grip - elapsed}ms`,
    '--press': `${travel - elapsed}ms`, '--hold': `${drag ? grip + slide : holdMs}ms`,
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
