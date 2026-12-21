/** The add-workspace flow's attempt to open one execution host before its directory browser. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ExecHostOptionConnectProgress, ExecHostOptionConnectStage, ExecHostOptionHost } from '../types.ts'

/**
 * Open or reuse one execution host's connection.
 * @param handle - execution host handle from the listed hosts.
 * @param signal - aborts connecting.
 * @param onProgress - receives each stage the open enters and each line of its diagnostic log, in order.
 * @returns success, or the failure the connection dialog reports.
 */
export type ConnectHost = (
  handle: string, signal: AbortSignal, onProgress: (progress: ExecHostOptionConnectProgress) => void,
) => Promise<RemoteResult<void>>

/** How long an attempt runs before its dialog shows, so an already open connection shows none. */
const DIALOG_DELAY_MS = 180
/** Diagnostic lines kept for one attempt; older lines are discarded first. */
const MAX_LOG_LINES = 200

/** A connection attempt whose dialog shows. */
export interface Opening {
  readonly host: ExecHostOptionHost
  /** Stage the attempt entered last; absent before the first one. */
  readonly stage?: ExecHostOptionConnectStage
  /** Lines of the attempt's diagnostic log, oldest first. */
  readonly logs: readonly string[]
  /** Why the attempt failed; absent while it runs. */
  readonly failure?: RemoteFailure
}

/** The current attempt and the commands that start and end one. */
export interface HostConnection {
  /** The attempt once it outlasted the dialog delay or failed; undefined before that and when there is none. */
  readonly opening: Opening | undefined
  /**
   * Open a host, replacing any attempt in flight.
   * @param host - the execution host to open.
   */
  readonly start: (host: ExecHostOptionHost) => void
  /** Open the failed attempt's host again, keeping the dialog shown. */
  readonly retry: () => void
  /** Abort the attempt and close its dialog. */
  readonly cancel: () => void
}

/**
 * Track one connection attempt at a time, with the progress it reports. The attempt's dialog shows once it outlasts a
 * short delay or fails, and an attempt aborted by `cancel`, by a later `start`, or by unmounting reports nothing.
 * @param connect - the flow's connect call.
 * @param onConnected - receives the host once its connection is open.
 * @returns the attempt and its commands.
 */
export function useHostConnection(connect: ConnectHost, onConnected: (host: ExecHostOptionHost) => void): HostConnection {
  const [opening, setOpening] = useState<Opening & { readonly visible: boolean } | undefined>(undefined)
  const attempt = useRef<{ readonly abort: AbortController; readonly reveal: number | undefined } | undefined>(undefined)
  const stop = useCallback((): void => {
    window.clearTimeout(attempt.current?.reveal)
    attempt.current?.abort.abort()
    attempt.current = undefined
  }, [])
  useEffect(() => stop, [stop])
  const run = useCallback((host: ExecHostOptionHost, visible: boolean): void => {
    stop()
    const abort = new AbortController()
    let view: NonNullable<typeof opening> = { host, visible, logs: [] }
    const show = (change: Partial<typeof view>): void => {
      if (abort.signal.aborted) return
      view = { ...view, ...change }
      setOpening(view)
    }
    const reveal = visible ? undefined : window.setTimeout(() => { show({ visible: true }) }, DIALOG_DELAY_MS)
    attempt.current = { abort, reveal }
    setOpening(view)
    void connect(host.handle, abort.signal, (progress) => {
      switch (progress.kind) {
        case 'stage':
          show({ stage: progress.stage })
          return
        case 'log':
          show({ logs: [...view.logs, progress.line].slice(-MAX_LOG_LINES) })
          return
        default:
          assertNever(progress, 'execution-host connection progress')
      }
    }).then((answer) => {
      if (abort.signal.aborted) return
      window.clearTimeout(reveal)
      if (answer.ok) {
        setOpening(undefined)
        onConnected(host)
      } else {
        show({ visible: true, failure: answer.error })
      }
    })
  }, [connect, onConnected, stop])
  const start = useCallback((host: ExecHostOptionHost): void => { run(host, false) }, [run])
  const retry = useCallback((): void => {
    /* v8 ignore next -- the dialog that offers the retry renders only for an attempt. */
    if (opening !== undefined) run(opening.host, true)
  }, [opening, run])
  const cancel = useCallback((): void => {
    stop()
    setOpening(undefined)
  }, [stop])
  return { opening: opening?.visible === true ? opening : undefined, start, retry, cancel }
}
