/**
 * Worker-owned rolling CPU profile of the Host main thread that retains the profile covering each stall.
 *
 * The inspector session serves requests through V8 interrupts, so rotation completes while main-thread JavaScript is
 * still running.
 */

import { Session } from 'node:inspector/promises'
import type { Profiler } from 'node:inspector/promises'
import type { InspectorStallConfig } from '../../shared/bridge/messages/control.ts'
import { StallTracker, type StallTiming } from './stall-tracker.ts'
import { InspectorError } from '../../shared/error.ts'
import { inspectorId } from '../../shared/identity.ts'
import { STALL_ROTATION_SOURCE_URL, type StallProfileSummary } from '../../shared/stalls.ts'

/** Title prefix of the console profiles used for rotation; DevTools connections never receive them. */
export const STALL_ROTATION_TITLE_PREFIX = 'dsh-inspector-stall-rotation '

/** One captured stall. */
export interface StallProfile extends StallProfileSummary {
  /** Human-readable stall length and local capture time. */
  readonly title: string
  /** UTF-8 JSON of the V8 CPU profile covering the stall, in the `.cpuprofile` file format. */
  readonly profile: Buffer
}

/** Read access to captured stalls. */
export interface StallProfileFeed {
  /**
   * Read retained stalls, oldest first.
   * @returns At most `maxProfiles` captured stalls.
   */
  retained(): readonly StallProfile[]
  /**
   * Observe later captures.
   * @param listener - Consumer invoked once per capture.
   * @returns A disposer removing the consumer.
   */
  subscribe(listener: (stall: StallProfile) => void): () => void
}

// Node occasionally leaves a main-thread inspector response undelivered to this Worker until another session in the
// Worker connects. A request that has not settled after this interval connects and disconnects a spare session.
const FLUSH_INTERVAL_MS = 1000
// A response still missing after this many spare sessions waits on the main thread, which more sessions cannot speed up.
const MAX_FLUSHES = 5
const NS_PER_MS = 1_000_000n
// After the main thread answered a rotation, its finished notification is already queued; a profile that has not
// finished within this interval will not finish, and rotation drops that one capture instead of waiting forever.
const ROTATION_TIMEOUT_MS = 10_000

function stallTiming(config: InspectorStallConfig): StallTiming {
  return {
    thresholdNs: BigInt(config.thresholdMs) * NS_PER_MS,
    windowNs: BigInt(config.windowMs) * NS_PER_MS,
    maxCaptureNs: BigInt(config.maxCaptureMs) * NS_PER_MS,
  }
}

/** Rolling main-thread profiler driven by a shared heartbeat. */
export class StallProfiler implements StallProfileFeed {
  private readonly session = new Session()
  private readonly heartbeat: BigInt64Array
  private readonly finished = new Map<string, (profile: Profiler.Profile | undefined) => void>()
  /** Another session ended the running rotation profile, so no profile covers the main thread until it restarts. */
  private interrupted = false
  private readonly listeners = new Set<(stall: StallProfile) => void>()
  private readonly captures: StallProfile[] = []
  private generation = 0
  private captured = 0
  private closed = false
  private timer: NodeJS.Timeout | undefined
  /** Interval sampling the heartbeat during a rotation; `close()` clears it for a rotation that failed or is still pending. */
  private watch: NodeJS.Timeout | undefined
  /** Limits from {@link StallProfiler.reconfigure} that the next observation adopts. */
  private replacement: InspectorStallConfig | undefined
  private maxProfiles: number

  private constructor(
    private config: InspectorStallConfig,
    heartbeat: SharedArrayBuffer,
    private readonly paused: () => boolean,
    private readonly retainedChanged: () => void,
  ) {
    this.heartbeat = new BigInt64Array(heartbeat)
    this.maxProfiles = config.maxProfiles
    this.session.on('Profiler.consoleProfileFinished', ({ params }) => {
      const title = params.title ?? ''
      const waiter = this.finished.get(title)
      this.finished.delete(title)
      if (waiter !== undefined) waiter(params.profile)
      // An untitled `console.profileEnd()` in Host code or a DevTools Console ended the running rotation profile.
      else if (title === this.title()) this.interrupted = true
    })
  }

  /**
   * Connect to the main thread and start the first profile.
   * @param config - Validated stall limits; `samplingIntervalUs` stays fixed until the profiler closes.
   * @param heartbeat - One `BigInt64Array` slot holding the latest main-thread `process.hrtime.bigint()`.
   * @param paused - Reports whether a DevTools session holds the main thread at a breakpoint.
   * @param retainedChanged - Receives capture, eviction, and shutdown metadata changes.
   * @returns The running profiler.
   */
  static async start(
    config: InspectorStallConfig,
    heartbeat: SharedArrayBuffer,
    paused: () => boolean,
    retainedChanged: () => void = () => {},
  ): Promise<StallProfiler> {
    const profiler = new StallProfiler(config, heartbeat, paused, retainedChanged)
    profiler.session.connectToMainThread()
    try {
      await profiler.settle(profiler.session.post('Profiler.enable'))
      await profiler.settle(profiler.session.post('Profiler.setSamplingInterval', { interval: config.samplingIntervalUs }))
      await profiler.evaluate(`profile(${JSON.stringify(profiler.title())})`)
    } catch (error) {
      profiler.close()
      throw error
    }
    profiler.schedule(new StallTracker(stallTiming(config), process.hrtime.bigint()))
    return profiler
  }

  /**
   * Replace the limits of the running profiler and keep its retained captures.
   * Captures beyond `maxProfiles` are evicted at once, oldest first. The timing limits and the polling interval take
   * effect between observations, so an observation or profile restart already in progress is judged by the limits it
   * started with. `samplingIntervalUs` is ignored: V8 rejects a sampling interval change while a profile is recording.
   * @param config - Validated stall limits.
   */
  reconfigure(config: InspectorStallConfig): void {
    this.replacement = config
    this.maxProfiles = config.maxProfiles
    const evicted = this.captures.length - config.maxProfiles
    if (evicted <= 0) return
    this.captures.splice(0, evicted)
    this.retainedChanged()
  }

  retained(): readonly StallProfile[] {
    return [...this.captures]
  }

  subscribe(listener: (stall: StallProfile) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Stop observing, end the current profile with the session, and drop retained captures. */
  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    clearInterval(this.watch)
    for (const waiter of this.finished.values()) waiter(undefined)
    this.finished.clear()
    this.listeners.clear()
    this.captures.length = 0
    this.retainedChanged()
    this.session.disconnect()
  }

  private schedule(tracker: StallTracker): void {
    if (this.closed) return
    this.timer = setTimeout(() => {
      if (this.replacement !== undefined) {
        this.config = this.replacement
        this.replacement = undefined
        tracker.retime(stallTiming(this.config))
      }
      void this.observe(tracker).then(
        () => { this.schedule(tracker) },
        (error: unknown) => {
          if (this.closed) return
          console.error('dsh inspector: stall profiling stopped', error)
          this.close()
        },
      )
    }, this.config.heartbeatIntervalMs)
  }

  private async observe(tracker: StallTracker): Promise<void> {
    if (this.interrupted) {
      // The interrupted profile ended before any stall it might have covered, so it is discarded with that stall.
      this.interrupted = false
      const restartStart = process.hrtime.bigint()
      this.generation += 1
      await this.evaluate(`profile(${JSON.stringify(this.title())})`)
      tracker.rotated(restartStart, process.hrtime.bigint())
      tracker.discardBefore(restartStart)
      return
    }
    const action = tracker.observe(process.hrtime.bigint(), Atomics.load(this.heartbeat, 0), this.paused())
    if (action.kind === 'none') return
    const rotationStart = process.hrtime.bigint()
    const heartbeat = this.watchHeartbeat()
    const profile = await this.rotate()
    const gap = heartbeat.stop()
    tracker.rotated(rotationStart, process.hrtime.bigint())
    if (this.closed || profile === undefined) return
    const stallNs = action.kind === 'capture' ? action.stallNs : tracker.rotationStall(this.paused(), gap)
    if (stallNs === undefined) return
    const ongoing = action.kind === 'capture' && action.ongoing
    const durationMs = Number(stallNs) / Number(NS_PER_MS)
    const stallMs = Math.floor(durationMs)
    const capturedAt = Date.now()
    this.captured += 1
    const stall: StallProfile = {
      id: inspectorId<'StallProfileId'>(String(this.captured), 'stall profile id'),
      title: `Main thread stall ${String(stallMs)} ms${ongoing ? ' (still stalled)' : ''} at ${new Date(capturedAt).toTimeString().slice(0, 8)}`,
      capturedAt,
      durationMs,
      profile: Buffer.from(JSON.stringify(profile)),
    }
    this.captures.push(stall)
    if (this.captures.length > this.maxProfiles) this.captures.shift()
    this.retainedChanged()
    for (const listener of [...this.listeners]) {
      try {
        listener(stall)
      } catch (error) {
        // A Console consumer must not stop profiling or other capture notifications.
        void error
      }
    }
  }

  // V8 recreates its CPU profiler, and loses the frames of already optimized code, whenever no profile is running.
  // Console profiles are used because they can overlap: the next profile starts before the current one ends.
  // @returns The profile that just ended, or undefined when it did not finish or the profiler closed.
  private async rotate(): Promise<Profiler.Profile | undefined> {
    const ended = this.title()
    this.generation += 1
    const profile = new Promise<Profiler.Profile | undefined>((resolve) => { this.finished.set(ended, resolve) })
    // A main thread blocked in native code answers only after the stall, so the timeout starts with the answer.
    await this.evaluate(`profile(${JSON.stringify(this.title())}); profileEnd(${JSON.stringify(ended)})`)
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        this.finished.delete(ended)
        resolve(undefined)
      }, ROTATION_TIMEOUT_MS)
    })
    try {
      return await Promise.race([profile, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  private async settle<T>(request: Promise<T>): Promise<T> {
    // The request has no deadline: a main thread blocked in native code answers only after the stall ends.
    let flushes = 0
    const timer = setInterval(() => {
      flushes += 1
      if (this.closed || flushes > MAX_FLUSHES) {
        clearInterval(timer)
        return
      }
      const spare = new Session()
      spare.connectToMainThread()
      spare.disconnect()
    }, FLUSH_INTERVAL_MS)
    try {
      return await request
    } finally {
      clearInterval(timer)
    }
  }

  // Sample the heartbeat while a rotation is pending: a slow answer alone may be a lost response or system sleep.
  // @returns A stop function reporting the largest heartbeat gap, or undefined when a sample was itself late.
  private watchHeartbeat(): { stop(): bigint | undefined } {
    const thresholdNs = BigInt(this.config.thresholdMs) * NS_PER_MS
    let previous = process.hrtime.bigint()
    let largest = 0n
    let late = false
    const sample = (): void => {
      const now = process.hrtime.bigint()
      if (now - previous > thresholdNs) late = true
      previous = now
      const gap = now - Atomics.load(this.heartbeat, 0)
      if (gap > largest) largest = gap
    }
    this.watch = setInterval(sample, this.config.heartbeatIntervalMs)
    return {
      stop: () => {
        clearInterval(this.watch)
        sample()
        return late ? undefined : largest
      },
    }
  }

  private title(): string {
    return `${STALL_ROTATION_TITLE_PREFIX}${String(this.generation)}`
  }

  // The command-line API `profile()` and `profileEnd()` reach V8's console even when the application replaced
  // `globalThis.console`.
  private async evaluate(expression: string): Promise<void> {
    const { exceptionDetails } = await this.settle(this.session.post('Runtime.evaluate', {
      expression: `${expression}\n//# sourceURL=${STALL_ROTATION_SOURCE_URL}`, includeCommandLineAPI: true, silent: true,
    }))
    if (exceptionDetails !== undefined) {
      throw new InspectorError(
        `main-thread profiling failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
        'INSPECTOR_PROFILING_FAILED',
      )
    }
  }
}
