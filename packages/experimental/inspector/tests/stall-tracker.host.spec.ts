/** Main-thread stall decisions: rotation, capture, pause, suspension, and rotation-duration exclusion. */

import { describe, expect, it } from 'vitest'
import { StallTracker, type StallAction } from '../src/worker/inspection/stall-tracker.ts'

const ms = (value: number): bigint => BigInt(value) * 1_000_000n
/** The Worker observes on this cadence; a slower cadence would read as a suspended process. */
const POLL_MS = 20

function tracker(timing: { windowMs?: number; maxCaptureMs?: number } = {}): StallTracker {
  return new StallTracker({
    thresholdNs: ms(200), windowNs: ms(timing.windowMs ?? 1000), maxCaptureNs: ms(timing.maxCaptureMs ?? 500),
  }, 0n)
}

/** Observe on the Worker cadence from `from` through `to`, returning every non-`none` action with its time. */
function drive(subject: StallTracker, from: number, to: number, beatAt: (now: number) => number,
  paused: (now: number) => boolean = () => false): Array<readonly [number, StallAction]> {
  const actions: Array<readonly [number, StallAction]> = []
  for (let now = from; now <= to; now += POLL_MS) {
    const action = subject.observe(ms(now), ms(beatAt(now)), paused(now))
    if (action.kind !== 'none') actions.push([now, action])
  }
  return actions
}

const live = (now: number): number => now
const stuckAt = (beat: number) => (): number => beat

describe('Host stall tracker', () => {
  it('restarts a stall-free profile after each window', () => {
    expect(drive(tracker(), 20, 2000, live)).toEqual([[1000, { kind: 'rotate' }], [2000, { kind: 'rotate' }]])
  })

  it('writes one profile covering the heartbeat gap when the stall ends', () => {
    const subject = tracker()
    expect(drive(subject, 20, 280, live)).toEqual([])
    expect(drive(subject, 300, 600, stuckAt(280))).toEqual([])
    expect(drive(subject, 620, 660, live)).toEqual([[620, { kind: 'capture', stallNs: ms(340), ongoing: false }]])
  })

  it('does not restart the profile during a stall that outlasts the window', () => {
    const subject = tracker({ windowMs: 100, maxCaptureMs: 5000 })
    expect(drive(subject, 20, 900, stuckAt(0))).toEqual([[100, { kind: 'rotate' }], [200, { kind: 'rotate' }]])
    expect(drive(subject, 920, 920, live)).toEqual([[920, { kind: 'capture', stallNs: ms(920), ongoing: false }]])
  })

  it('writes an ongoing stall once at the capture limit and not again when it ends', () => {
    const subject = tracker()
    // The stall keeps the profile bounded by rotating each window after its capture.
    expect(drive(subject, 20, 5000, stuckAt(0))).toEqual([
      [500, { kind: 'capture', stallNs: ms(500), ongoing: true }],
      [1500, { kind: 'rotate' }], [2500, { kind: 'rotate' }], [3500, { kind: 'rotate' }], [4500, { kind: 'rotate' }],
    ])
    expect(drive(subject, 5020, 5500, live)).toEqual([[5500, { kind: 'rotate' }]])
  })

  it('judges a gap already in progress by replaced limits', () => {
    const raised = tracker()
    expect(drive(raised, 20, 280, live)).toEqual([])
    expect(drive(raised, 300, 600, stuckAt(280))).toEqual([])
    raised.retime({ thresholdNs: ms(400), windowNs: ms(1000), maxCaptureNs: ms(500) })
    expect(drive(raised, 620, 660, live)).toEqual([])

    const shortened = tracker()
    expect(drive(shortened, 20, 400, stuckAt(0))).toEqual([])
    shortened.retime({ thresholdNs: ms(200), windowNs: ms(1000), maxCaptureNs: ms(300) })
    expect(drive(shortened, 420, 420, stuckAt(0))).toEqual([[420, { kind: 'capture', stallNs: ms(420), ongoing: true }]])
  })

  it('does not count the latest rotation toward a gap', () => {
    const subject = tracker()
    subject.rotated(ms(100), ms(280))
    expect(subject.observe(ms(300), ms(90), false)).toEqual({ kind: 'none' })
    expect(subject.observe(ms(320), ms(310), false)).toEqual({ kind: 'none' })
    expect(subject.observe(ms(340), ms(330), false)).toEqual({ kind: 'none' })
  })

  it('does not count a rotation that spans the whole gap', () => {
    const subject = tracker()
    subject.rotated(ms(50), ms(500))
    expect(subject.observe(ms(300), ms(90), false)).toEqual({ kind: 'none' })
    expect(subject.observe(ms(420), ms(410), false)).toEqual({ kind: 'none' })
  })

  it('counts the whole gap when the latest rotation ended before it', () => {
    const subject = tracker()
    subject.rotated(ms(20), ms(40))
    expect(drive(subject, 20, 280, live)).toEqual([])
    expect(drive(subject, 300, 600, stuckAt(280))).toEqual([])
    expect(drive(subject, 620, 620, live)).toEqual([[620, { kind: 'capture', stallNs: ms(340), ongoing: false }]])
  })

  it('captures a Host stall that a brief rotation interrupted', () => {
    const subject = tracker()
    expect(drive(subject, 20, 280, live)).toEqual([])
    expect(drive(subject, 300, 400, stuckAt(280))).toEqual([])
    subject.rotated(ms(410), ms(412))
    expect(drive(subject, 420, 600, stuckAt(280))).toEqual([])
    expect(drive(subject, 620, 620, live)).toEqual([[620, { kind: 'capture', stallNs: ms(338), ongoing: false }]])
  })

  it('does not count the latest rotation toward the capture limit', () => {
    const subject = tracker()
    expect(drive(subject, 20, 300, stuckAt(0))).toEqual([])
    subject.rotated(ms(310), ms(410))
    expect(drive(subject, 420, 580, stuckAt(0))).toEqual([])
    expect(drive(subject, 600, 600, stuckAt(0))).toEqual([[600, { kind: 'capture', stallNs: ms(500), ongoing: true }]])
  })

  it('writes no profile for a stall whose rotation profile was discarded', () => {
    const subject = tracker()
    expect(drive(subject, 20, 280, live)).toEqual([])
    expect(drive(subject, 300, 600, stuckAt(280))).toEqual([])
    subject.discardBefore(ms(600))
    expect(drive(subject, 620, 640, live)).toEqual([])
  })

  it('writes no profile for a stall that began before the replacement profile but was detected after it', () => {
    const subject = tracker()
    expect(drive(subject, 20, 1000, live)).toEqual([[1000, { kind: 'rotate' }]])
    expect(drive(subject, 1020, 1100, stuckAt(1000))).toEqual([])
    subject.discardBefore(ms(1100))
    expect(drive(subject, 1120, 1400, stuckAt(1000))).toEqual([])
    expect(drive(subject, 1420, 1440, live)).toEqual([])
    expect(drive(subject, 1460, 1700, stuckAt(1460))).toEqual([])
    expect(drive(subject, 1720, 1720, live)).toEqual([[1720, { kind: 'capture', stallNs: ms(260), ongoing: false }]])
  })

  it('settles a stall that a slow window rotation already covered', () => {
    const subject = tracker()
    expect(drive(subject, 20, 1000, live)).toEqual([[1000, { kind: 'rotate' }]])
    subject.rotated(ms(1000), ms(1450))
    expect(subject.rotationStall(false, ms(460))).toBe(ms(450))
    // The heartbeat stays stale after the rotation until 1700 ms; that remainder belongs to the covered stall.
    expect(drive(subject, 1460, 1700, stuckAt(990))).toEqual([])
    expect(drive(subject, 1710, 1720, live)).toEqual([])
  })

  it('retains no slow rotation during a debugger pause or a settled stall', () => {
    const subject = tracker()
    subject.rotated(ms(0), ms(500))
    expect(subject.rotationStall(true, ms(500))).toBeUndefined()
    // A slow answer while the heartbeat kept beating, or while the Worker itself was late, is not a stall.
    expect(subject.rotationStall(false, ms(30))).toBeUndefined()
    expect(subject.rotationStall(false, undefined)).toBeUndefined()
    expect(subject.rotationStall(false, ms(300))).toBe(ms(300))
    const settled = tracker()
    drive(settled, 20, 200, stuckAt(0), () => true)
    settled.rotated(ms(200), ms(700))
    expect(settled.rotationStall(false, ms(500))).toBeUndefined()
  })

  it('keeps rotating the profile through a long debugger pause', () => {
    expect(drive(tracker(), 20, 2500, live, () => true)).toEqual([[1000, { kind: 'rotate' }], [2000, { kind: 'rotate' }]])
  })

  it('writes no profile for a gap that overlaps a debugger pause', () => {
    const subject = tracker()
    expect(drive(subject, 20, 280, live)).toEqual([])
    expect(drive(subject, 300, 600, stuckAt(280), now => now >= 400 && now < 500)).toEqual([])
    expect(drive(subject, 620, 660, live)).toEqual([])
  })

  it('writes no profile when the whole process was suspended, such as during system sleep', () => {
    const subject = tracker()
    expect(drive(subject, 20, 280, live)).toEqual([])
    // The Worker's own observation is as late as the heartbeat: no main-thread profile explains the gap.
    expect(subject.observe(ms(5000), ms(280), false)).toEqual({ kind: 'none' })
    expect(drive(subject, 5020, 5020, live)).toEqual([])
    expect(drive(subject, 5040, 5300, stuckAt(5040))).toEqual([[5040, { kind: 'rotate' }]])
    expect(drive(subject, 5320, 5320, live)).toEqual([[5320, { kind: 'capture', stallNs: ms(280), ongoing: false }]])
    // A suspension during a stall whose heartbeat already resumed records nothing either.
    expect(drive(subject, 5340, 5700, stuckAt(5340))).toEqual([])
    expect(subject.observe(ms(8000), ms(7995), false)).toEqual({ kind: 'none' })
    expect(drive(subject, 8020, 8020, live)).toEqual([[8020, { kind: 'rotate' }]])
    expect(subject.observe(ms(9000), ms(8995), false)).toEqual({ kind: 'none' })
    expect(drive(subject, 9020, 9020, live)).toEqual([[9020, { kind: 'rotate' }]])
  })
})
