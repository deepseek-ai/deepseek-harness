/** Host-owned question timeout lifetime, Client claims, and permanent holds; durable question state stays in the projection. */
import type { QuestionTimeoutEvent } from './types.ts'

/** One live Host question timeout with Client observation (`attach`) and permanent cancellation of expiry (`hold`). */
export class QuestionTimeout {
  private readonly controller = new AbortController()
  private readonly completion = Promise.withResolvers<void>()
  private readonly claims = new Set<() => void>()
  private readonly holdWatchers = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private held = false
  private expired = false

  /**
   * @param deadline - Host-clock deadline in epoch milliseconds.
   * @param parent - Calling Turn's cancellation signal.
   * @param timeoutError - Business error used to settle an expired timeout.
   * @param pauseOnClaim - When true, pauses the Host timer while any Client holds an `attach` stream (`onExpire: 'continue'`).
   *   When false, the Host timer remains active until `hold()` is called (`onExpire: 'reject'`).
   */
  constructor(
    readonly deadline: number,
    private readonly parent: AbortSignal | undefined,
    readonly timeoutError: Error,
    private readonly pauseOnClaim = true,
  ) {
    parent?.addEventListener('abort', this.parentAborted, { once: true })
    if (parent?.aborted === true) this.parentAborted()
    else this.schedule()
  }

  /** Cancellation shared with the foreground waterfall, not with the calling Turn. */
  get signal(): AbortSignal { return this.controller.signal }

  /** Settles when the timeout is cancelled, expires, or is disposed. */
  get done(): Promise<void> { return this.completion.promise }

  /** Whether the Host timer expired before the timeout was held, answered, or aborted. */
  get timedOut(): boolean { return this.expired }

  private isHeld(): boolean { return this.held }

  private isEnded(signal: AbortSignal): boolean { return signal.aborted || this.signal.aborted }

  private readonly parentAborted = (): void => { this.close(this.parent?.reason) }

  private expire(): void {
    this.expired = true
    this.close(this.timeoutError)
  }

  private schedule(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.signal.aborted || this.held || (this.pauseOnClaim && this.claims.size > 0)) return
    this.timer = setTimeout(() => { this.expire() }, Math.max(0, this.deadline - Date.now()))
  }

  /**
   * Permanently cancel expiry while the question stays open, and notify attached Clients.
   * @returns Whether the timeout was still open when held.
   */
  hold(): boolean {
    if (this.signal.aborted) return false
    if (!this.held) {
      this.held = true
      clearTimeout(this.timer)
      this.timer = undefined
      for (const wake of [...this.holdWatchers]) wake()
    }
    return true
  }

  /**
   * Observe and optionally claim the timeout for one answer UI until its stream closes or the question settles.
   * @param signal - This business stream's cancellation lifetime.
   * @returns Remaining duration while counting, followed by `{ held: true }` if held; completion releases the claim.
   */
  async *attach(signal: AbortSignal): AsyncIterable<QuestionTimeoutEvent> {
    if (this.isEnded(signal)) return
    if (this.pauseOnClaim && !this.isHeld() && this.claims.size === 0 && Date.now() >= this.deadline) {
      this.expire()
      return
    }
    const ended = Promise.withResolvers<void>()
    let wakeHold: (() => void) | undefined
    const notifyHold = (): void => { wakeHold?.() }
    const release = (): void => {
      if (!this.claims.delete(release)) return
      this.holdWatchers.delete(notifyHold)
      signal.removeEventListener('abort', release)
      this.signal.removeEventListener('abort', release)
      wakeHold?.()
      ended.resolve()
      this.schedule()
    }
    this.claims.add(release)
    this.holdWatchers.add(notifyHold)
    signal.addEventListener('abort', release, { once: true })
    this.signal.addEventListener('abort', release, { once: true })
    this.schedule()
    try {
      if (this.isHeld()) {
        yield { held: true }
        await ended.promise
        return
      }
      yield { held: false, remainingMs: Math.max(0, this.deadline - Date.now()) }
      if (!this.isHeld() && !this.isEnded(signal)) {
        await new Promise<void>((resolve) => { wakeHold = resolve })
        wakeHold = undefined
      }
      if (this.isHeld() && !this.isEnded(signal)) {
        yield { held: true }
        await ended.promise
      }
    } finally {
      release()
    }
  }

  /**
   * Release timers, parent cancellation, and all Client claims.
   * @param reason - Cancellation delivered to the foreground waterfall.
   */
  close(reason: unknown): void {
    if (this.signal.aborted) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.parent?.removeEventListener('abort', this.parentAborted)
    this.controller.abort(reason)
    this.completion.resolve()
  }
}
