/** Rolling stall profiler over a fake main-thread inspector session: retention, observers, and rotation recovery. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { StallProfiler } from '../src/worker/inspection/stall-profiler.ts'

const fakeInspector = vi.hoisted(() => ({
  /** When set, `profileEnd(...)` finishes nothing, as after another session ended the profile. */
  silent: false,
  /** Runtime expressions the profiler sent to the main thread. */
  expressions: [] as string[],
  /** Deliver `consoleProfileFinished` for a title to the latest session, as an untitled `console.profileEnd()` does. */
  finish: undefined as ((title: string) => void) | undefined,
  /** Main-thread time the next rotation request waits before it is answered, as native code would hold it. */
  rotationWaitNs: 0n,
  /** Advance the fake monotonic clock. */
  advance: undefined as ((ns: bigint) => void) | undefined,
  /** Exception details every `Runtime.evaluate` answers with. */
  exception: undefined as { exception?: { description: string }; text: string } | undefined,
  /** When set, `Runtime.evaluate` waits until `release` settles it, as a main thread blocked in native code would. */
  hold: false,
  release: undefined as ((error?: Error) => void) | undefined,
  /** Sessions constructed, including spare sessions that flush a pending request. */
  sessions: 0,
  /** Deliver `consoleProfileFinished` without a title. */
  finishUntitled: undefined as (() => void) | undefined,
}))

vi.mock('node:inspector/promises', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    Session: class extends EventEmitter {
      constructor() {
        super()
        fakeInspector.sessions += 1
        fakeInspector.finishUntitled = () => {
          this.emit('Profiler.consoleProfileFinished', { params: { profile: { nodes: [], startTime: 0, endTime: 1 } } })
        }
        fakeInspector.finish = (title) => {
          this.emit('Profiler.consoleProfileFinished', {
            params: { title, profile: { nodes: [], startTime: 0, endTime: 10_000_000 } },
          })
        }
      }

      connectToMainThread(): void {}
      disconnect(): void {}
      async post(method: string, params?: { expression?: string }): Promise<object> {
        if (method === 'Runtime.evaluate' && fakeInspector.hold) {
          await new Promise<void>((resolve, reject) => {
            fakeInspector.release = (error) => { if (error === undefined) resolve(); else reject(error) }
          })
        }
        if (method === 'Runtime.evaluate' && fakeInspector.exception !== undefined) return { exceptionDetails: fakeInspector.exception }
        // The profiler tags each expression with its rotation source URL.
        if (params?.expression !== undefined) fakeInspector.expressions.push(params.expression.replace(/\n\/\/# sourceURL=.*$/u, ''))
        const title = /profileEnd\("([^"]+)"\)/.exec(params?.expression ?? '')?.[1]
        if (title !== undefined && fakeInspector.rotationWaitNs > 0n) {
          fakeInspector.advance?.(fakeInspector.rotationWaitNs)
          fakeInspector.rotationWaitNs = 0n
        }
        if (title !== undefined && !fakeInspector.silent) fakeInspector.finish?.(title)
        return {}
      }
    },
  }
})

interface FakeProfiler {
  readonly profiler: StallProfiler
  /**
   * Advance the fake clock to `timeNs` on the Worker's 10 ms observation cadence, keeping the current heartbeat on
   * every earlier observation and storing `beatNs` for the last one; a slower cadence reads as a suspended process.
   */
  observe(timeNs: bigint, beatNs?: bigint): Promise<void>
  /** Store a heartbeat at the current fake time. */
  beat(): void
}

const POLL_NS = 10_000_000n

/**
 * Hold the window rotation at 1000 ms for `waitMs` while the Worker keeps sampling, then answer it.
 * @returns The retained captures afterwards.
 */
async function waitDuringRotation(fake: FakeProfiler, waitMs: number, beating: boolean): Promise<readonly unknown[]> {
  for (let time = 10_000_000n; time < 1_000_000_000n; time += 10_000_000n) await fake.observe(time, time)
  fakeInspector.hold = true
  await fake.observe(1_000_000_000n, 1_000_000_000n)
  for (let step = 0; step < waitMs / 10; step += 1) {
    fakeInspector.advance?.(POLL_NS)
    if (beating) fake.beat()
    await vi.advanceTimersByTimeAsync(10)
  }
  fakeInspector.hold = false
  fakeInspector.release?.()
  await vi.advanceTimersByTimeAsync(10)
  return fake.profiler.retained()
}

const LIMITS = { thresholdMs: 100, heartbeatIntervalMs: 10, samplingIntervalUs: 500, windowMs: 1000, maxCaptureMs: 1000 }

async function startFakeProfiler(
  maxProfiles: number, paused: () => boolean = () => false, retainedChanged?: () => void, limits = LIMITS,
): Promise<FakeProfiler> {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(1_700_000_000_000)
  let now = 0n
  vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => now)
  fakeInspector.advance = (ns) => { now += ns }
  const heartbeat = new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT)
  const beats = new BigInt64Array(heartbeat)
  const profiler = await StallProfiler.start({ ...limits, maxProfiles }, heartbeat, paused, retainedChanged)
  return {
    profiler,
    beat: () => { Atomics.store(beats, 0, now) },
    observe: async (timeNs, beatNs) => {
      while (now + POLL_NS < timeNs) {
        now += POLL_NS
        await vi.advanceTimersByTimeAsync(10)
      }
      now = timeNs
      if (beatNs !== undefined) Atomics.store(beats, 0, beatNs)
      await vi.advanceTimersByTimeAsync(10)
    },
  }
}


describe('retained stall captures', () => {
  let subject: StallProfiler | undefined

  afterEach(() => {
    subject?.close()
    subject = undefined
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps at most maxProfiles captures and evicts the oldest metadata with its profile', async () => {
    const fake = await startFakeProfiler(1)
    subject = fake.profiler
    await fake.observe(110_000_000n)
    await fake.observe(301_125_000n, 301_125_000n)
    const first = fake.profiler.retained()
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ id: '1', durationMs: 301.125, capturedAt: Date.now() })
    expect(first[0]?.title).toContain('stall 301 ms')
    expect(JSON.parse(first[0]!.profile.toString())).toEqual({ nodes: [], startTime: 0, endTime: 10_000_000 })

    await fake.observe(411_125_000n)
    await fake.observe(725_750_000n, 725_750_000n)
    expect(fake.profiler.retained()).toHaveLength(1)
    expect(fake.profiler.retained()[0]).toMatchObject({ id: '2', durationMs: 424.625 })
    expect(first[0]?.id).toBe('1')
  })

  it('takes new limits in place: evicts the oldest captures beyond a lower bound and judges later gaps by the new threshold', async () => {
    const changed = vi.fn()
    const fake = await startFakeProfiler(5, () => false, changed)
    subject = fake.profiler
    await fake.observe(110_000_000n)
    await fake.observe(301_125_000n, 301_125_000n)
    await fake.observe(411_125_000n)
    await fake.observe(725_750_000n, 725_750_000n)
    expect(fake.profiler.retained().map(stall => stall.id)).toEqual(['1', '2'])
    changed.mockClear()

    fake.profiler.reconfigure({ ...LIMITS, maxProfiles: 2 })
    expect(changed).not.toHaveBeenCalled()
    expect(fake.profiler.retained().map(stall => stall.id)).toEqual(['1', '2'])

    fake.profiler.reconfigure({ ...LIMITS, thresholdMs: 500, maxProfiles: 1 })
    expect(changed).toHaveBeenCalledTimes(1)
    expect(fake.profiler.retained().map(stall => stall.id)).toEqual(['2'])

    // A gap of 425 ms was a stall under the 100 ms threshold and is none under 500 ms.
    await fake.observe(835_750_000n)
    await fake.observe(1_150_375_000n, 1_150_375_000n)
    expect(fake.profiler.retained().map(stall => stall.id)).toEqual(['2'])

    fake.profiler.reconfigure({ ...LIMITS, maxProfiles: 1 })
    await fake.observe(1_260_375_000n)
    await fake.observe(1_575_000_000n, 1_575_000_000n)
    expect(fake.profiler.retained().map(stall => stall.id)).toEqual(['3'])
  })

  it('judges a profile restart in progress by the limits it started with', async () => {
    // Under a 1000 ms threshold a 450 ms heartbeat gap is no stall, although it exceeds the replacement threshold.
    const fake = await startFakeProfiler(5, () => false, undefined, { ...LIMITS, thresholdMs: 1000 })
    subject = fake.profiler
    for (let time = 10_000_000n; time < 1_000_000_000n; time += 10_000_000n) await fake.observe(time, time)
    fakeInspector.hold = true
    await fake.observe(1_000_000_000n, 1_000_000_000n)
    for (let step = 0; step < 45; step += 1) {
      fakeInspector.advance?.(POLL_NS)
      await vi.advanceTimersByTimeAsync(10)
      if (step === 20) fake.profiler.reconfigure({ ...LIMITS, maxProfiles: 5 })
    }
    fakeInspector.hold = false
    fakeInspector.release?.()
    fake.beat()
    await vi.advanceTimersByTimeAsync(10)
    expect(fake.profiler.retained()).toEqual([])

    // Later observations use the replacement: a 110 ms gap is a stall under its 100 ms threshold.
    await fake.observe(1_470_000_000n, 1_470_000_000n)
    await fake.observe(1_590_000_000n)
    await fake.observe(1_800_000_000n, 1_800_000_000n)
    expect(fake.profiler.retained()).toMatchObject([{ id: '1' }])
  })

  it('polls at a new heartbeat interval after the pending observation', async () => {
    const paused = vi.fn(() => false)
    const fake = await startFakeProfiler(5, paused)
    subject = fake.profiler
    fake.profiler.reconfigure({ ...LIMITS, heartbeatIntervalMs: 50, maxProfiles: 5 })
    await vi.advanceTimersByTimeAsync(10)
    paused.mockClear()
    await vi.advanceTimersByTimeAsync(100)
    expect(paused).toHaveBeenCalledTimes(2)
  })

  it('isolates a failing observer and stops delivering to an unsubscribed one', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    const failed = vi.fn(() => { throw new Error('Console consumer failed') })
    const observed = vi.fn()
    const stopFailed = fake.profiler.subscribe(failed)
    const stop = fake.profiler.subscribe(observed)

    await fake.observe(110_000_000n)
    await fake.observe(301_125_000n, 301_125_000n)
    expect(failed).toHaveBeenCalledTimes(1)
    expect(observed).toHaveBeenCalledTimes(1)
    expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ id: '1' }))

    stop()
    stop()
    await fake.observe(411_125_000n)
    await fake.observe(725_750_000n, 725_750_000n)
    expect(observed).toHaveBeenCalledTimes(1)
    expect(failed).toHaveBeenCalledTimes(2)

    stopFailed()
    fake.profiler.close()
    expect(fake.profiler.retained()).toEqual([])
  })
})

describe('stall rotation recovery', () => {
  let subject: StallProfiler | undefined

  afterEach(() => {
    subject?.close()
    subject = undefined
    fakeInspector.silent = false
    fakeInspector.expressions.length = 0
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('restarts a rotation profile another session ended and drops the stall it no longer covers', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    await fake.observe(110_000_000n)
    fakeInspector.expressions.length = 0
    fakeInspector.finish?.('dsh-inspector-stall-rotation 0')
    await fake.observe(301_125_000n, 301_125_000n)
    expect(fakeInspector.expressions).toEqual(['profile("dsh-inspector-stall-rotation 1")'])
    expect(fake.profiler.retained()).toEqual([])

    await fake.observe(411_125_000n)
    await fake.observe(725_750_000n, 725_750_000n)
    expect(fake.profiler.retained()).toMatchObject([{ id: '1', durationMs: 424.625 }])
    expect(fakeInspector.expressions.at(-1)).toBe('profile("dsh-inspector-stall-rotation 2"); profileEnd("dsh-inspector-stall-rotation 1")')
  })

  it('captures a window rotation that waited past the threshold on a stalled main thread', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    expect(await waitDuringRotation(fake, 450, false)).toMatchObject([{ id: '1', durationMs: 450 }])
    expect(fake.profiler.retained()[0]?.title).toMatch(/^Main thread stall 450 ms at /u)
  })

  it('does not capture a slow rotation answer while the heartbeat kept beating', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    expect(await waitDuringRotation(fake, 450, true)).toEqual([])
  })

  it('does not capture a rotation that spanned a suspension of the whole process', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    for (let time = 10_000_000n; time < 1_000_000_000n; time += 10_000_000n) await fake.observe(time, time)
    fakeInspector.rotationWaitNs = 450_000_000n
    await fake.observe(1_000_000_000n, 1_000_000_000n)
    expect(fake.profiler.retained()).toEqual([])
  })

  it('releases a pending rotation when the profiler closes', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    fakeInspector.silent = true
    await fake.observe(110_000_000n)
    await fake.observe(301_125_000n, 301_125_000n)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    fake.profiler.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('drops one capture and keeps observing when the rotation profile never finishes', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    fakeInspector.silent = true

    await fake.observe(110_000_000n)
    await fake.observe(301_125_000n, 301_125_000n)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.profiler.retained()).toEqual([])

    fakeInspector.silent = false
    await fake.observe(411_125_000n)
    await fake.observe(725_750_000n, 725_750_000n)
    expect(fake.profiler.retained()).toMatchObject([{ id: '1', durationMs: 424.625 }])
  })
})

describe('stall profiler lifecycle', () => {
  let subject: StallProfiler | undefined

  afterEach(() => {
    subject?.close()
    subject = undefined
    Object.assign(fakeInspector, { exception: undefined, hold: false, release: undefined, rotationWaitNs: 0n, silent: false })
    fakeInspector.expressions.length = 0
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('titles a capture taken while the Host is still stalled', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    await fake.observe(1_100_000_000n)
    expect(fake.profiler.retained()[0]?.title).toMatch(/^Main thread stall 1000 ms \(still stalled\) at /u)
  })

  it('does not capture a slow rotation served during a debugger pause', async () => {
    const fake = await startFakeProfiler(5, () => true)
    subject = fake.profiler
    fakeInspector.rotationWaitNs = 450_000_000n
    await fake.observe(1_000_000_000n)
    expect(fakeInspector.expressions.at(-1)).toMatch(/^profile\(.+\); profileEnd\(.+\)$/u)
    expect(fake.profiler.retained()).toEqual([])
  })

  it('ignores profiles that other sessions finish', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    fakeInspector.finishUntitled?.()
    fakeInspector.finish?.('someone else')
    const sent = fakeInspector.expressions.length
    await fake.observe(50_000_000n, 50_000_000n)
    expect(fakeInspector.expressions).toHaveLength(sent)
  })

  it.each([
    ['its description', { exception: { description: 'ReferenceError: profile is not defined' }, text: 'Uncaught' }, 'ReferenceError: profile is not defined'],
    ['its text', { text: 'Uncaught' }, 'Uncaught'],
  ])('fails to start when the main thread rejects profiling, reporting %s', async (_label, exception, message) => {
    fakeInspector.exception = exception
    await expect(startFakeProfiler(5)).rejects.toMatchObject({
      name: 'InspectorError', code: 'INSPECTOR_PROFILING_FAILED', message: `main-thread profiling failed: ${message}`,
    })
  })

  it('stops after a failed rotation and logs the error once', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    fakeInspector.exception = { text: 'Uncaught' }
    await fake.observe(1_000_000_000n, 1_000_000_000n)
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0]?.[0]).toBe('dsh inspector: stall profiling stopped')
    const sent = fakeInspector.expressions.length
    await fake.observe(2_100_000_000n, 2_100_000_000n)
    expect(fakeInspector.expressions).toHaveLength(sent)
  })

  it('flushes a pending main-thread request with at most five spare sessions', async () => {
    const fake = await startFakeProfiler(5)
    subject = fake.profiler
    fakeInspector.hold = true
    await fake.observe(1_000_000_000n, 1_000_000_000n)
    const before = fakeInspector.sessions
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fakeInspector.sessions - before).toBe(5)
    fakeInspector.release?.()
    await vi.advanceTimersByTimeAsync(10)
    expect(fakeInspector.expressions.at(-1)).toMatch(/^profile\(.+\); profileEnd\(.+\)$/u)
  })

  it('stops every timer and stays quiet when it closes during a rotation whose request fails afterwards', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = await startFakeProfiler(5)
    fakeInspector.hold = true
    await fake.observe(1_000_000_000n, 1_000_000_000n)
    fake.profiler.close()
    const before = fakeInspector.sessions
    await vi.advanceTimersByTimeAsync(3_000)
    expect(fakeInspector.sessions).toBe(before)
    expect(vi.getTimerCount()).toBe(0)
    fakeInspector.release?.(new Error('session closed'))
    await vi.advanceTimersByTimeAsync(10)
    expect(vi.getTimerCount()).toBe(0)
    expect(error).not.toHaveBeenCalled()
  })
})
