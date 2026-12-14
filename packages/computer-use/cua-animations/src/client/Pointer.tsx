/** Play the animator's motion in the preview's coordinate system, independently of video frames. */
import { useCallback, type CSSProperties, type ReactNode } from 'react'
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
export function Pointer({ data, width, height, frameRate }: Props): ReactNode {
  const cue = PointerCue.safeParse(data)
  if (!cue.success) return null
  return <Motion key={cue.data.sequence} cue={cue.data} frameRate={frameRate} width={width} height={height} />
}

/** Sample the browser's easing curves at the preview rate, even if the document delivers no frames. */
function play(element: HTMLElement, startedAt: number, frameRate: number): () => void {
  const animations = element.getAnimations({ subtree: true })
  const start = performance.now() - Math.max(0, Date.now() - startedAt)
  const end = Math.max(0, ...animations.map(animation => Number(animation.effect?.getComputedTiming().endTime ?? 0)))
  for (const animation of animations) animation.pause()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = (): void => {
    const elapsed = Math.min(end, performance.now() - start)
    for (const animation of animations) animation.currentTime = elapsed
    if (elapsed < end) timer = setTimeout(tick, Math.min(1000 / frameRate, end - elapsed))
  }
  tick()
  return () => { clearTimeout(timer) }
}

type MotionProps = Pick<Props, 'width' | 'height' | 'frameRate'> & { cue: z.infer<typeof PointerCue> }

function Motion({ cue, width, height, frameRate }: MotionProps): ReactNode {
  // Late mounts join the action in progress. Geometry-only updates keep its clock running.
  const mount = useCallback((node: HTMLDivElement) => play(node, cue.startedAt, frameRate), [cue.startedAt, frameRate])
  const { fromX, fromY, x, y, toX, toY, travelMs, dragMs, clicks, holdMs, reducedMotion } = cue
  const drag = toX !== x || toY !== y
  const translate = (dx: number, dy: number) => `translate(${dx / width * 100}%, ${dy / height * 100}%)`
  const travel = reducedMotion ? 0 : travelMs
  const grip = reducedMotion ? 200 : 275
  const slide = reducedMotion ? 0 : Math.max(60, dragMs)
  const style = {
    '--from': translate(fromX, fromY), '--at': translate(x, y), '--delta': translate(toX - x, toY - y),
    '--travel': `${travel}ms`, '--contact': `${travel + 75}ms`,
    '--slide': `${slide}ms`, '--start': `${travel + grip}ms`,
    '--press': `${travel}ms`, '--hold': `${drag ? grip + slide : holdMs}ms`,
  } as CSSProperties
  return (
    <div ref={mount} className={css.motion} style={style} data-static={reducedMotion || undefined}>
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
