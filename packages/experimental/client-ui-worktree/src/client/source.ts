/** The worktree state of one Session, streamed from the Host while a surface reads it. */

import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorktreeUiState } from '../types.ts'

/** What the worktree surfaces of one Session read; `state` is null before the first state arrives and after the Host's stream ended. */
export interface WorktreeSnapshot {
  readonly state: WorktreeUiState | null
}

/** One open Host stream of worktree states. */
export interface WorktreeStream extends AsyncIterable<WorktreeUiState> {
  /** Close the stream. */
  dispose: () => void
}

/** Stream opener and connection-reset subscription of one Session's source. */
export interface WorktreeSourceDeps {
  /**
   * Open the Host stream.
   * @param signal - aborts the stream.
   * @returns the stream.
   */
  readonly open: (signal: AbortSignal) => WorktreeStream
  /**
   * Subscribe to transport resets, after which an open stream no longer delivers.
   * @param listener - called on each reset.
   * @returns the unsubscribe function.
   */
  readonly subscribeReset: (listener: () => void) => () => void
}

/** Worktree state of one Session, streamed only while a surface subscribes. */
export interface WorktreeSource {
  /** Snapshot observable; the renderer binds it as `useWorktree`. */
  readonly hooks: { readonly worktree: HostObservable<WorktreeSnapshot> }
  /** Close the stream and the reset subscription and drop every subscriber. */
  readonly close: () => void
}

/**
 * Create the source of one Session: the latest state the Host streamed. The first subscriber opens the stream and
 * the last one closes it; the state stays readable for the next subscriber. A transport reset opens the stream
 * again. A stream that ends or fails while subscribed clears the state, so the surfaces show nothing until the
 * next reset or first subscriber opens one again.
 * @param deps - stream opener and reset subscription.
 * @returns the source.
 */
export function createWorktreeSource(deps: WorktreeSourceDeps): WorktreeSource {
  let snapshot: WorktreeSnapshot = { state: null }
  const readers = new Set<() => void>()
  let reading: { readonly stop: AbortController; readonly stream: WorktreeStream } | undefined
  let stopReset: (() => void) | undefined
  const publish = (state: WorktreeUiState | null): void => {
    snapshot = { state }
    for (const reader of [...readers]) reader()
  }
  const end = (): void => {
    const ended = reading
    reading = undefined
    ended?.stop.abort()
    ended?.stream.dispose()
  }
  const begin = (): void => {
    const stop = new AbortController()
    const opened = { stop, stream: deps.open(stop.signal) }
    reading = opened
    void (async () => {
      try {
        for await (const state of opened.stream) {
          if (reading !== opened) return
          publish(state)
        }
      } catch (error) {
        void error // A failed stream reads as an ended one.
      }
      if (reading !== opened) return
      reading = undefined
      publish(null)
    })()
  }
  const close = (): void => {
    readers.clear()
    stopReset?.()
    stopReset = undefined
    end()
  }
  return {
    hooks: {
      worktree: {
        getSnapshot: () => snapshot,
        subscribe(reader) {
          readers.add(reader)
          if (readers.size === 1) {
            stopReset = deps.subscribeReset(() => {
              end()
              begin()
            })
            begin()
          }
          return () => {
            readers.delete(reader)
            if (readers.size === 0) close()
          }
        },
      },
    },
    close,
  }
}
