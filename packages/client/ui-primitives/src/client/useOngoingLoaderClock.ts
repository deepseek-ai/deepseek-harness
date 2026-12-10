import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'
import { OngoingLoaderClock } from './ongoingLoaderClock.ts'

/**
 * Keep one ongoing loader's CSS animations aligned for the lifetime of its root.
 * @param root - ref to the ongoing loader element; attached before layout effects run.
 */
export function useOngoingLoaderClock(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = root.current
    /* v8 ignore next -- the ref is attached before layout effects run. */
    if (element === null) return
    const clock = new OngoingLoaderClock(element)
    clock.start()
    return () => { clock.stop() }
  }, [root])
}
