/** Worker stall feed across profilers the Host starts, reconfigures, and stops. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InspectorStallConfig } from '../src/shared/bridge/messages/control.ts'
import { inspectorId } from '../src/shared/identity.ts'
import { StallCapture } from '../src/worker/inspection/stall-capture.ts'
import type { StallProfile } from '../src/worker/inspection/stall-profiler.ts'

const LIMITS: InspectorStallConfig = {
  thresholdMs: 200, heartbeatIntervalMs: 50, samplingIntervalUs: 5000, windowMs: 10_000, maxCaptureMs: 10_000, maxProfiles: 20,
}

function stall(id: string): StallProfile {
  return {
    id: inspectorId<'StallProfileId'>(id, 'stall profile id'),
    title: `Main thread stall ${id}`,
    capturedAt: 1_700_000_000_000,
    durationMs: 300,
    profile: Buffer.from('{}'),
  }
}

/** Stand-in for one running profiler: captures are pushed by the test and delivered to its subscribers. */
class FakeProfiler {
  readonly limits: InspectorStallConfig[]
  closed = false
  private readonly captures: StallProfile[] = []
  private readonly listeners = new Set<(stall: StallProfile) => void>()

  constructor(limits: InspectorStallConfig) {
    this.limits = [limits]
  }

  retained(): readonly StallProfile[] {
    return [...this.captures]
  }

  subscribe(listener: (stall: StallProfile) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  reconfigure(limits: InspectorStallConfig): void {
    this.limits.push(limits)
  }

  close(): void {
    this.closed = true
    this.captures.length = 0
  }

  capture(id: string): void {
    const captured = stall(id)
    this.captures.push(captured)
    for (const listener of this.listeners) listener(captured)
  }
}

/** Feed whose profilers start when the test releases them. */
function createFeed() {
  const profilers: FakeProfiler[] = []
  const starts: Array<PromiseWithResolvers<undefined>> = []
  const feed = new StallCapture(async (limits) => {
    const gate = Promise.withResolvers<undefined>()
    starts.push(gate)
    await gate.promise
    const profiler = new FakeProfiler(limits)
    profilers.push(profiler)
    return profiler
  })
  /** Let the next pending profiler start, or fail it with `error`. */
  const release = async (error?: Error): Promise<void> => {
    await vi.waitFor(() => { expect(starts.length).toBeGreaterThan(0) })
    const gate = starts.shift()!
    if (error === undefined) gate.resolve(undefined)
    else gate.reject(error)
  }
  return { feed, profilers, starts, release }
}

describe('Worker stall feed', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('serves one feed across profilers: off drops captures, and subscribers receive the next profiler\'s captures', async () => {
    const { feed, profilers, release } = createFeed()
    const received: string[] = []
    const stop = feed.subscribe((captured) => { received.push(captured.id) })
    expect(feed.retained()).toEqual([])

    const started = feed.configure(LIMITS)
    await release()
    await started
    profilers[0]!.capture('1')
    expect(received).toEqual(['1'])
    expect(feed.retained().map(captured => captured.id)).toEqual(['1'])

    await feed.configure(null)
    expect(profilers[0]!.closed).toBe(true)
    expect(feed.retained()).toEqual([])
    await feed.configure(null)

    const restarted = feed.configure({ ...LIMITS, thresholdMs: 300 })
    await release()
    await restarted
    expect(profilers).toHaveLength(2)
    expect(profilers[1]!.limits).toEqual([{ ...LIMITS, thresholdMs: 300 }])
    profilers[1]!.capture('1')
    expect(received).toEqual(['1', '1'])

    stop()
    profilers[1]!.capture('2')
    expect(received).toEqual(['1', '1'])
    expect(feed.retained().map(captured => captured.id)).toEqual(['1', '2'])
  })

  it('reconfigures the running profiler in place and keeps its captures', async () => {
    const { feed, profilers, release } = createFeed()
    const started = feed.configure(LIMITS)
    await release()
    await started
    profilers[0]!.capture('1')

    await feed.configure({ ...LIMITS, maxProfiles: 5 })
    expect(profilers).toHaveLength(1)
    expect(profilers[0]!.limits).toEqual([LIMITS, { ...LIMITS, maxProfiles: 5 }])
    expect(profilers[0]!.closed).toBe(false)
    expect(feed.retained().map(captured => captured.id)).toEqual(['1'])
  })

  it('applies configurations in arrival order while a profiler is still starting', async () => {
    const { feed, profilers, release } = createFeed()
    const started = feed.configure(LIMITS)
    const stopped = feed.configure(null)
    const restarted = feed.configure({ ...LIMITS, windowMs: 500 })
    await release()
    await started
    await stopped
    expect(profilers[0]!.closed).toBe(true)
    await release()
    await restarted
    expect(profilers[1]!.limits).toEqual([{ ...LIMITS, windowMs: 500 }])
    expect(profilers[1]!.closed).toBe(false)
  })

  it('logs a profiler that cannot start, stays off, and starts on the next configuration', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { feed, profilers, release } = createFeed()
    const failure = new Error('main thread refused profiling')
    const failed = feed.configure(LIMITS)
    await release(failure)
    await expect(failed).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledExactlyOnceWith('dsh inspector: stall profiling could not start', failure)
    expect(feed.retained()).toEqual([])

    const started = feed.configure(LIMITS)
    await release()
    await started
    expect(profilers).toHaveLength(1)
  })

  it('keeps notifying other subscribers when one throws', async () => {
    const { feed, profilers, release } = createFeed()
    const failing = vi.fn(() => { throw new Error('Console consumer failed') })
    const observed = vi.fn()
    feed.subscribe(failing)
    feed.subscribe(observed)
    const started = feed.configure(LIMITS)
    await release()
    await started
    profilers[0]!.capture('1')
    expect(failing).toHaveBeenCalledTimes(1)
    expect(observed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: '1' }))
  })

  it('closes the running profiler, a profiler that finishes starting afterwards, and ignores later configuration', async () => {
    const running = createFeed()
    const observed = vi.fn()
    running.feed.subscribe(observed)
    const started = running.feed.configure(LIMITS)
    await running.release()
    await started
    running.feed.close()
    expect(running.profilers[0]!.closed).toBe(true)
    running.profilers[0]!.capture('1')
    expect(observed).not.toHaveBeenCalled()
    await running.feed.configure(LIMITS)
    expect(running.profilers).toHaveLength(1)

    const starting = createFeed()
    const late = starting.feed.configure(LIMITS)
    await vi.waitFor(() => { expect(starting.starts).toHaveLength(1) })
    starting.feed.close()
    await starting.release()
    await late
    expect(starting.profilers[0]!.closed).toBe(true)
    expect(starting.feed.retained()).toEqual([])
  })
})
