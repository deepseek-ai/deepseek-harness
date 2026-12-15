/** Host-owned timeout for a blocking user question; cleared permanently once a Client attends to it. */
import type { BlockingQuestionTimeoutEvent } from './types.ts'

/** One pending blocking-question timeout with live Client observation and permanent clearing. */
export class BlockingQuestionTimeout {
  /** Host-clock deadline in epoch milliseconds while uncleared. */
  readonly deadline: number
  private readonly controller = new AbortController()
  private readonly watchers = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private cleared = false
  private expired = false

  /**
   * @param timeoutMs - Positive timeout duration in milliseconds.
   * @param parent - Calling Turn's cancellation signal.
   * @param timeoutError - Error raised when the timeout expires before clearing or settlement.
   */
  constructor(
    timeoutMs: number,
    private readonly parent: AbortSignal | undefined,
    readonly timeoutError: Error,
  ) {
    this.deadline = Date.now() + timeoutMs
    parent?.addEventListener('abort', this.parentAborted, { once: true })
    if (parent?.aborted === true) {
      this.parentAborted()
    } else {
      this.timer = setTimeout(this.onTimeout, timeoutMs)
    }
  }

  /** Cancellation shared with the pending waterfall; aborts on parent cancellation, expiry, or disposal. */
  get signal(): AbortSignal { return this.controller.signal }

  /** Whether this timeout expired before being cleared or closed. */
  get timedOut(): boolean { return this.expired }

  private isClosed(signal: AbortSignal): boolean {
    return signal.aborted || this.controller.signal.aborted
  }

  private isCleared(): boolean {
    return this.cleared
  }

  private readonly parentAborted = (): void => {
    this.close(this.parent?.reason)
  }

  private readonly onTimeout = (): void => {
    this.timer = undefined
    this.expired = true
    this.close(this.timeoutError)
  }

  private notifyWatchers(): void {
    for (const wake of [...this.watchers]) wake()
  }

  /**
   * Permanently cancel the countdown while the request stays open.
   * @returns Whether the request was still open when the timeout was cleared.
   */
  clear(): boolean {
    if (this.controller.signal.aborted) return false
    if (!this.cleared) {
      this.cleared = true
      clearTimeout(this.timer)
      this.timer = undefined
      this.notifyWatchers()
    }
    return true
  }

  /**
   * Stream remaining duration and permanent-clear notifications until cleared, settled, or cancelled.
   * @param signal - Stream cancellation lifetime.
   * @returns Remaining milliseconds while counting, followed by `{ cleared: true }` when cleared.
   */
  async *observe(signal: AbortSignal): AsyncIterable<BlockingQuestionTimeoutEvent> {
    if (this.isClosed(signal)) return
    if (this.isCleared()) {
      yield { cleared: true }
      return
    }
    yield { cleared: false, remainingMs: Math.max(0, this.deadline - Date.now()) }
    if (this.isClosed(signal)) return
    if (!this.isCleared()) {
      const waiter = Promise.withResolvers<void>()
      const wake = (): void => { waiter.resolve() }
      this.watchers.add(wake)
      signal.addEventListener('abort', wake, { once: true })
      this.controller.signal.addEventListener('abort', wake, { once: true })
      try {
        await waiter.promise
      } finally {
        this.watchers.delete(wake)
        signal.removeEventListener('abort', wake)
        this.controller.signal.removeEventListener('abort', wake)
      }
    }
    if (this.isCleared() && !this.isClosed(signal)) {
      yield { cleared: true }
    }
  }

  /**
   * Release timers, parent cancellation, and all observation streams.
   * @param reason - Cancellation delivered to the pending waterfall.
   */
  close(reason: unknown): void {
    if (this.controller.signal.aborted) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.parent?.removeEventListener('abort', this.parentAborted)
    this.controller.abort(reason)
    this.notifyWatchers()
  }
}
