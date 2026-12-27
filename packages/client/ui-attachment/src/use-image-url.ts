/** One durable image's browser URL, with retry. @module */
import { useCallback, useEffect, useState } from 'react'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types'
import type { ImageLoader } from './MessageImage.tsx'

/** Load state of one durable image. */
export interface ImageUrl {
  /** Displayable URL, or null while it loads and after a failure without a cached copy. */
  readonly url: string | null
  /** Whether the last attempt failed. */
  readonly failed: boolean
  /** Start another attempt under the same rules as the first. */
  readonly retry: () => void
}

/**
 * Resolve a durable image through its authorized loader, showing a cached URL at once.
 * @param attachment - durable reference; undefined loads nothing.
 * @param load - authorized URL loader.
 * @param enabled - whether loading may start; a cached URL shows either way.
 * @returns the URL, the failure state, and the retry action.
 */
export function useImageUrl(attachment: ImageAttachmentRef | undefined, load: ImageLoader, enabled = true): ImageUrl {
  const [url, setUrl] = useState<string | null>(() =>
    attachment === undefined ? null : (load.peek?.(attachment) ?? null))
  const [failed, setFailed] = useState(false)
  // Retry re-arms the one load effect below, so every attempt — first load or
  // retry — runs under the same liveness guard and the same reset.
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => { setAttempt(count => count + 1) }, [])
  useEffect(() => {
    if (attachment === undefined || !enabled) return
    let live = true
    setFailed(false)
    setUrl(load.peek?.(attachment) ?? null)
    void load(attachment).then((loaded) => { if (live) setUrl(loaded) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [attachment, load, attempt, enabled])
  return { url, failed, retry }
}
