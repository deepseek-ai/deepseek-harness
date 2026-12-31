/** Guest frame readiness, subscription cleanup and failure reporting without a native window. */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, test, vi } from 'vitest'

interface Frame {
  isEmpty(): boolean
}

const { waitForGuestFrame } = createRequire(import.meta.url)('./fixtures/iab-focus/native-frame-ready.cjs') as {
  waitForGuestFrame: (guest: Guest, timeoutMs: number) => Promise<Frame>
}

class Guest extends EventEmitter {
  deliver!: (frame: Frame) => void
  destroyed = false
  starts = 0
  ends = 0
  invalidations = 0
  isDestroyed() { return this.destroyed }
  beginFrameSubscription(onlyDirty: boolean, callback: (frame: Frame) => void) {
    assert.equal(onlyDirty, false)
    this.starts++
    this.deliver = callback
  }
  endFrameSubscription() { this.ends++ }
  invalidate() { this.invalidations++ }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

function released(guest: Guest) {
  assert.equal(guest.listenerCount('destroyed'), 0)
  assert.equal(guest.listenerCount('render-process-gone'), 0)
  assert.equal(vi.getTimerCount(), 0)
}

test('waits for the first nonempty full frame and releases observers before returning', async () => {
  const guest = new Guest()
  const pending = waitForGuestFrame(guest, 5000)
  assert.equal(guest.starts, 1)
  assert.equal(guest.invalidations, 1)
  guest.deliver({ isEmpty: () => true })
  assert.equal(guest.ends, 0)
  const frame = { isEmpty: () => false }
  guest.deliver(frame)
  assert.equal(await pending, frame)
  assert.equal(guest.ends, 1)
  released(guest)
  vi.advanceTimersByTime(5000)
  assert.doesNotThrow(() => { guest.deliver({ isEmpty() { throw Error('Late callback inspected a frame') } }) })
})

test('fails at the fixed deadline when no nonempty frame is presented', async () => {
  const guest = new Guest()
  const pending = waitForGuestFrame(guest, 5000)
  const rejected = assert.rejects(pending, /nonempty frame within 5000 ms/)
  guest.deliver({ isEmpty: () => true })
  vi.advanceTimersByTime(4999)
  await Promise.resolve()
  assert.equal(guest.ends, 0)
  vi.advanceTimersByTime(1)
  await rejected
  assert.equal(guest.ends, 1)
  released(guest)
})

test('fails without starting a subscription when the guest is already destroyed', async () => {
  const guest = new Guest()
  guest.destroyed = true
  await assert.rejects(waitForGuestFrame(guest, 5000), /Guest was destroyed/)
  assert.equal(guest.starts, 0)
  assert.equal(guest.ends, 0)
  released(guest)
})

test('fails immediately on destruction without calling the destroyed native object', async () => {
  const guest = new Guest()
  const rejected = assert.rejects(waitForGuestFrame(guest, 5000), /Guest was destroyed/)
  guest.destroyed = true
  guest.emit('destroyed')
  await rejected
  assert.equal(guest.ends, 0)
  released(guest)
})

test('fails immediately on renderer exit and releases the surviving guest subscription', async () => {
  const guest = new Guest()
  const rejected = assert.rejects(waitForGuestFrame(guest, 5000), /renderer exited.*crashed/)
  guest.emit('render-process-gone', {}, { reason: 'crashed' })
  await rejected
  assert.equal(guest.ends, 1)
  released(guest)
})

for (const method of ['beginFrameSubscription', 'invalidate'] as const) {
  test(`preserves ${method} failure and cleans up the attempted subscription`, async () => {
    const guest = new Guest()
    const error = Error('Native API unavailable')
    guest[method] = () => { throw error }
    await assert.rejects(waitForGuestFrame(guest, 5000), value => value === error)
    assert.equal(guest.ends, 1)
    released(guest)
  })
}

test('reports both readiness and subscription cleanup failures', async () => {
  const guest = new Guest()
  const cleanupError = Error('Subscription disposal failed')
  guest.endFrameSubscription = () => { throw cleanupError }
  const rejected = assert.rejects(waitForGuestFrame(guest, 5000), (error) => {
    assert.ok(error instanceof AggregateError)
    const primary: unknown = error.errors[0]
    assert.ok(primary instanceof Error)
    assert.match(primary.message, /nonempty frame within 5000 ms/)
    assert.equal(error.errors[1], cleanupError)
    return true
  })
  vi.advanceTimersByTime(5000)
  await rejected
  released(guest)
})
