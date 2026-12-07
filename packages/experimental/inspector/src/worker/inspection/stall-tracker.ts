/** Host main-thread stall detection over a heartbeat, independent of timers and the V8 inspector. */

/** Limits in nanoseconds on the process monotonic clock (`process.hrtime.bigint()`). */
export interface StallTiming {
  /** A heartbeat gap longer than this is a stall. */
  readonly thresholdNs: bigint
  /** Profile length after which a stall-free profile is discarded and restarted. */
  readonly windowNs: bigint
  /** Stall length after which the profile is written while the stall continues. */
  readonly maxCaptureNs: bigint
}

/** Profiler operation the stall profiler performs after one observation. */
export type StallAction =
  | { readonly kind: 'none' }
  | { readonly kind: 'rotate' }
  | {
    readonly kind: 'capture'
    /** Heartbeat gap covered by the profile. */
    readonly stallNs: bigint
    /** Whether the main thread was still stalled when the profile was taken. */
    readonly ongoing: boolean
  }

const NONE: StallAction = { kind: 'none' }
const ROTATE: StallAction = { kind: 'rotate' }

/**
 * Decide when to discard, keep, or write the rolling profile.
 *
 * Every returned `rotate` or `capture` assumes the caller restarts the profile at `now`. A stall produces one
 * `capture`: when the heartbeat resumes, once when the stall reaches `maxCaptureNs`, or, when a window rotation itself
 * waited past the threshold, through {@link StallTracker.rotationStall}. A stall observed while the
 * Host debugger is paused produces none. The latest rotation's duration is not counted toward a gap: rotation work on
 * the main thread, such as creating a CPU profiler for a newly connected DevTools session, belongs to the profiler
 * rather than to the Host, while a rotation served during a Host stall takes only its own brief share. A gap in which
 * this Worker's own observation was also late beyond the threshold, such as system sleep, suspended the whole process
 * rather than the main thread and produces no capture.
 */
export class StallTracker {
  private windowStart: bigint
  private observed: bigint
  /** Stalls that began before this time have no covering profile and produce no capture. */
  private uncoveredBefore = 0n
  private rotation: { readonly start: bigint; readonly end: bigint } | undefined
  private stall: { readonly start: bigint; settled: boolean } | undefined

  /**
   * @param timing - Validated limits.
   * @param now - Start time of the first profile.
   */
  constructor(private timing: StallTiming, now: bigint) {
    this.windowStart = now
    this.observed = now
  }

  /**
   * Replace the limits; later observations judge a stall or profile window already in progress by them. The caller
   * replaces them only between observations, after any profile restart the previous observation requested.
   * @param timing - Validated limits.
   */
  retime(timing: StallTiming): void {
    this.timing = timing
  }

  /**
   * Record the interval in which the caller restarted the profile.
   * @param start - Time the restart request was sent.
   * @param end - Time the restart completed.
   */
  rotated(start: bigint, end: bigint): void {
    this.rotation = { start, end }
  }

  /**
   * Decide whether the latest window rotation waited on a main-thread stall, which the profile it ended covers.
   * A heartbeat gap continuing past the rotation belongs to that stall and produces no further capture.
   * @param paused - Whether a debugger session holds the main thread paused.
   * @param heartbeatGapNs - Largest heartbeat gap sampled during the rotation, or undefined when the Worker itself
   * was late, such as during system sleep.
   * @returns The stall to retain as one capture, or undefined.
   */
  rotationStall(paused: boolean, heartbeatGapNs: bigint | undefined): bigint | undefined {
    const rotation = this.rotation
    if (rotation === undefined || paused || heartbeatGapNs === undefined || this.stall?.settled === true) return undefined
    if (heartbeatGapNs <= this.timing.thresholdNs) return undefined
    this.uncoveredBefore = rotation.end
    const waitedNs = rotation.end - rotation.start
    return heartbeatGapNs < waitedNs ? heartbeatGapNs : waitedNs
  }

  /**
   * Record that no profile covered the main thread before `cutoff`; a stall that began earlier produces no capture.
   * @param cutoff - Time the replacement profile was requested.
   */
  discardBefore(cutoff: bigint): void {
    this.uncoveredBefore = cutoff
    if (this.stall !== undefined) this.stall.settled = true
  }

  /**
   * Record one heartbeat observation.
   * @param now - Current monotonic time.
   * @param lastBeat - Time of the latest main-thread heartbeat.
   * @param paused - Whether a debugger session holds the main thread paused.
   * @returns The profiler operation to perform.
   */
  observe(now: bigint, lastBeat: bigint, paused: boolean): StallAction {
    const stalled = now - lastBeat > this.timing.thresholdNs
    const rotationEnd = this.rotation?.end
    const resumed = rotationEnd !== undefined && rotationEnd > this.observed ? rotationEnd : this.observed
    this.observed = now
    if (paused || now - resumed > this.timing.thresholdNs) {
      this.stall = paused || stalled ? { start: this.stall?.start ?? lastBeat, settled: true } : undefined
      // The Host answers inspector requests while paused, so a long pause still bounds the running profile.
      return paused ? this.rotateAtWindow(now) : NONE
    }
    const stall = this.stall
    if (stall === undefined) {
      if (stalled) {
        this.stall = { start: lastBeat, settled: lastBeat < this.uncoveredBefore }
        return NONE
      }
      return this.rotateAtWindow(now)
    }
    if (!stalled) {
      this.stall = undefined
      if (stall.settled || this.hostNs(stall.start, lastBeat) <= this.timing.thresholdNs) return NONE
      this.windowStart = now
      return { kind: 'capture', stallNs: this.hostNs(stall.start, lastBeat), ongoing: false }
    }
    // A captured or discarded stall that continues keeps rotating so the running profile stays bounded.
    if (stall.settled) return this.rotateAtWindow(now)
    const hostNs = this.hostNs(stall.start, now)
    if (hostNs < this.timing.maxCaptureNs) return NONE
    stall.settled = true
    this.windowStart = now
    return { kind: 'capture', stallNs: hostNs, ongoing: true }
  }

  private rotateAtWindow(now: bigint): StallAction {
    if (now - this.windowStart < this.timing.windowNs) return NONE
    this.windowStart = now
    return ROTATE
  }

  private hostNs(from: bigint, to: bigint): bigint {
    const rotation = this.rotation
    if (rotation === undefined) return to - from
    const overlapStart = rotation.start > from ? rotation.start : from
    const overlapEnd = rotation.end < to ? rotation.end : to
    return overlapEnd > overlapStart ? to - from - (overlapEnd - overlapStart) : to - from
  }
}
