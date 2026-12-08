/** Stall feed of one Worker that outlives each profiler the Host starts, reconfigures, and stops. */

import type { InspectorStallConfig } from '../../shared/bridge/messages/control.ts'
import type { StallProfile, StallProfileFeed, StallProfiler } from './stall-profiler.ts'

/** Profiler operations the owner drives. */
type OwnedProfiler = Pick<StallProfiler, 'retained' | 'subscribe' | 'reconfigure' | 'close'>

/**
 * Owns the current stall profiler, if any, and keeps one feed across profilers.
 *
 * Subscribers stay registered while stall profiling is off and receive the captures of every later profiler. Stopping
 * a profiler drops its retained captures, and the next profiler numbers its captures from 1 again.
 */
export class StallCapture implements StallProfileFeed {
  private readonly listeners = new Set<(stall: StallProfile) => void>()
  private profiler: OwnedProfiler | undefined
  private pending: Promise<void> = Promise.resolve()
  private closed = false

  /**
   * @param start - Starts one profiler with the given limits; a rejection leaves stall profiling off.
   */
  constructor(private readonly start: (config: InspectorStallConfig) => Promise<OwnedProfiler>) {}

  retained(): readonly StallProfile[] {
    return this.profiler?.retained() ?? []
  }

  subscribe(listener: (stall: StallProfile) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Apply the latest stall limits after every earlier call has settled.
   * A running profiler takes the limits in place and keeps its captures, limits without a running profiler start one,
   * and `null` stops the running profiler. A profiler that cannot start is logged and leaves stall profiling off.
   * @param config - Validated stall limits, or `null` to stop stall profiling.
   * @returns Settlement of this call; it never rejects.
   */
  configure(config: InspectorStallConfig | null): Promise<void> {
    this.pending = this.pending.then(() => this.apply(config))
    return this.pending
  }

  /** Stop the running profiler, drop its captures and every subscriber, and ignore later configuration. */
  close(): void {
    this.closed = true
    this.listeners.clear()
    this.stop()
  }

  private async apply(config: InspectorStallConfig | null): Promise<void> {
    if (this.closed) return
    if (config === null) {
      this.stop()
      return
    }
    if (this.profiler !== undefined) {
      this.profiler.reconfigure(config)
      return
    }
    let profiler: OwnedProfiler
    try {
      profiler = await this.start(config)
    } catch (error) {
      // Stall capture is ancillary to inspection: the rest of the Inspector keeps running without it.
      console.error('dsh inspector: stall profiling could not start', error)
      return
    }
    this.adopt(profiler)
  }

  // A profiler can finish starting after `close()`.
  private adopt(profiler: OwnedProfiler): void {
    if (this.closed) {
      profiler.close()
      return
    }
    this.profiler = profiler
    profiler.subscribe((stall) => {
      for (const listener of [...this.listeners]) {
        try {
          listener(stall)
        } catch (error) {
          // A Console consumer must not stop the capture notifications of other consumers.
          void error
        }
      }
    })
  }

  private stop(): void {
    const profiler = this.profiler
    this.profiler = undefined
    profiler?.close()
  }
}
