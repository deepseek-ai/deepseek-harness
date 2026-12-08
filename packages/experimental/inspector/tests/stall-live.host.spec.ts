/** Stall limits replaced on a running Inspector: a real Worker profiler started, reconfigured, and stopped by the Host. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveInspectorOptions, startInspector, type InspectorHandle, type InspectorOptions,
} from '../src/host/bridge/controller.ts'
import { createInspectorService } from '../src/shared/service.ts'
import type { StallProfileSummary } from '../src/shared/stalls.ts'
import { stallProfilePath, WORKER_STALL_PROFILE_PREFIX } from '../src/shared/web.ts'
import { burnUntilCaptured, TEST_BURN_MS, TEST_STALL_THRESHOLD_MS } from './fixtures/stall-burn.host.ts'
import { COVERAGE_TEST_TIMEOUT_ENV, coverageTestTimeoutOptions } from '../../../../scripts/coverage-partitions.ts'

interface CpuProfile {
  readonly nodes: readonly { readonly callFrame: { readonly functionName: string } }[]
  /** Profile bounds in microseconds. */
  readonly startTime: number
  readonly endTime: number
}

const BASE: InspectorOptions = {
  port: 0,
  captureFetch: false,
  stallThresholdMs: TEST_STALL_THRESHOLD_MS,
  stallHeartbeatIntervalMs: 10,
  stallSamplingIntervalUs: 500,
  stallWindowMs: 200,
}
/**
 * A multi-phase test starts, burns, and reconfigures several times, and each burn can repeat under load.
 * The lane's own budget applies when it is larger.
 */
const PHASED_TIMEOUT_MS = Math.max(30_000, coverageTestTimeoutOptions(process.env[COVERAGE_TEST_TIMEOUT_ENV]).testTimeout ?? 0)
/** Deadline for one Host-to-Worker round trip to become observable. */
const ROUND_TRIP = { timeout: 5_000 }
/** Time for a started or reconfigured profiler to cover the main thread before a deliberate burn. */
const SETTLE_MS = 300

const settle = (durationMs = SETTLE_MS): Promise<void> => new Promise((resolve) => { setTimeout(resolve, durationMs) })

describe('experimental Inspector live stall limits', () => {
  let inspector: InspectorHandle | undefined

  afterEach(async () => {
    await inspector?.close()
    inspector = undefined
  })

  /** Start one Inspector and expose its retained captures and a way to replace the live stall fields. */
  async function start(options: InspectorOptions) {
    const handle = inspector = await startInspector({ ...BASE, ...options })
    const stalls = createInspectorService(handle.source).stalls
    const snapshots: Array<readonly StallProfileSummary[]> = []
    stalls.subscribe((profiles) => { snapshots.push(profiles) })
    const profile = async (capture: StallProfileSummary): Promise<CpuProfile | undefined> => {
      const path = stallProfilePath(WORKER_STALL_PROFILE_PREFIX, capture.id, capture.capturedAt)
      const answer = await fetch(new URL(path, handle.endpoint.httpUrl))
      return answer.ok ? await answer.json() as CpuProfile : undefined
    }
    return {
      stalls,
      snapshots,
      profile,
      configure: (live: InspectorOptions): void => {
        handle.configureStalls(resolveInspectorOptions({ ...BASE, ...options, ...live }))
      },
      /** The retained capture whose profile contains a frame of `burn`. */
      capturedBy: async (burn: () => void): Promise<StallProfileSummary | undefined> => {
        for (const capture of await stalls.list()) {
          if ((await profile(capture))?.nodes.some(node => node.callFrame.functionName === burn.name)) return capture
        }
        return undefined
      },
    }
  }

  it('captures stalls once stall profiling is switched on after startup', async () => {
    const live = await start({ profileStalls: false })
    burnWhileOff()
    await settle(2 * SETTLE_MS)
    expect(await live.stalls.list()).toEqual([])

    live.configure({ profileStalls: true })
    await settle()
    await burnUntilCaptured(burnAfterSwitchOn, async () => await live.capturedBy(burnAfterSwitchOn) !== undefined)
    expect(await live.capturedBy(burnWhileOff)).toBeUndefined()
  }, PHASED_TIMEOUT_MS)

  it('evicts the oldest captures beyond a lowered bound and publishes the remaining metadata', async () => {
    const live = await start({ profileStalls: true })
    await settle()
    await burnUntilCaptured(burnForRetention, async () => (await live.stalls.list()).length >= 1)
    await burnUntilCaptured(burnForRetention, async () => (await live.stalls.list()).length >= 2)
    const before = await live.stalls.list()

    live.configure({ profileStalls: true, maxStallProfiles: 1 })
    await vi.waitFor(() => { expect(live.snapshots.at(-1)).toHaveLength(1) }, ROUND_TRIP)
    const after = await live.stalls.list()
    expect(after).toHaveLength(1)
    // A pause of the Host itself can add a capture meanwhile; the survivor is never older than the newest one before.
    expect(Number(after[0]!.id)).toBeGreaterThanOrEqual(Number(before.at(-1)!.id))
    expect(await live.profile(before[0]!)).toBeUndefined()
  }, PHASED_TIMEOUT_MS)

  it('drops retained captures when stall profiling is switched off and captures again after it is switched on', async () => {
    const live = await start({ profileStalls: true })
    await settle()
    await burnUntilCaptured(burnBeforeSwitchOff, async () => await live.capturedBy(burnBeforeSwitchOff) !== undefined)
    const dropped = (await live.capturedBy(burnBeforeSwitchOff))!

    live.configure({ profileStalls: false })
    await vi.waitFor(() => { expect(live.snapshots.at(-1)).toEqual([]) }, ROUND_TRIP)
    expect(await live.stalls.list()).toEqual([])
    expect(await live.profile(dropped)).toBeUndefined()

    live.configure({ profileStalls: true })
    await settle()
    await burnUntilCaptured(burnAfterRestart, async () => await live.capturedBy(burnAfterRestart) !== undefined)
    expect(await live.capturedBy(burnBeforeSwitchOff)).toBeUndefined()
  }, PHASED_TIMEOUT_MS)

  it('captures under a lowered threshold and restarts the rolling profile at a shortened window', async () => {
    // Under a 60-second threshold and window nothing is captured and the first profile keeps running.
    const live = await start({ profileStalls: true, stallThresholdMs: 60_000, stallWindowMs: 60_000 })
    await settle(1_500)

    live.configure({ profileStalls: true, stallThresholdMs: TEST_STALL_THRESHOLD_MS, stallHeartbeatIntervalMs: 20, stallWindowMs: 200 })
    await settle()
    await burnUntilCaptured(burnUnderLoweredThreshold, async () => await live.capturedBy(burnUnderLoweredThreshold) !== undefined)
    const captured = (await live.profile((await live.capturedBy(burnUnderLoweredThreshold))!))!
    // A profile running since startup would span the 1.5 seconds before the limits changed as well.
    expect((captured.endTime - captured.startTime) / 1_000).toBeLessThan(1_500)
  }, PHASED_TIMEOUT_MS)

  it('captures an ongoing stall at a replaced capture limit', async () => {
    const live = await start({ profileStalls: true })
    live.configure({ profileStalls: true, stallMaxCaptureMs: 300 })
    await settle()
    await burnUntilCaptured(burnPastCaptureLimit, async () => await live.capturedBy(burnPastCaptureLimit) !== undefined)
    // The burn lasts 1000 ms; a capture at the 10-second default limit would report its whole length.
    expect((await live.capturedBy(burnPastCaptureLimit))!.durationMs).toBeLessThan(900)
  }, PHASED_TIMEOUT_MS)
})

// Each phase blocks through its own function: the capture is found by that function's frame, and V8 omits frames of
// code optimized before a profile started.
function burnWhileOff(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnAfterSwitchOn(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnForRetention(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnBeforeSwitchOff(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnAfterRestart(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnUnderLoweredThreshold(): void {
  const end = Date.now() + TEST_BURN_MS
  while (Date.now() < end) { /* busy loop under test */ }
}

function burnPastCaptureLimit(): void {
  const end = Date.now() + 1_000
  while (Date.now() < end) { /* busy loop under test */ }
}
