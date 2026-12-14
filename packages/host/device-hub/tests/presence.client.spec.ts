/** Each browser holds one presence stream without opening Settings. */
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteStream, RemoteStreamCarrierError, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { DeviceId, DevicePresence } from '../src/types.ts'
import { followPresence } from '../src/client/presence.ts'
import { pollInterval } from '../src/timing.ts'

const generation = { getSnapshot: () => ({ id: 1, host: { home: '/' } }), subscribe: () => () => {} }
const frame: DevicePresence = { hostId: 'host' as DeviceId, recognition: null }
const create = (options: RemoteStreamOptions<DevicePresence>): RemoteStream<DevicePresence> => new RemoteStream({ generation }, options)
afterEach(() => { vi.useRealTimers() })

it('recovers a lost carrier and releases the only active presence on disposal', async () => {
  const drop = Promise.withResolvers<undefined>()
  const reconnected = Promise.withResolvers<undefined>()
  let closed = 0
  const open = vi.fn(async function* (signal: AbortSignal) {
    const first = closed === 0
    if (!first) reconnected.resolve(undefined)
    try {
      yield frame
      if (first) {
        await drop.promise
        throw new RemoteStreamCarrierError('disconnected')
      }
      if (!signal.aborted) await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    } finally { closed++ }
  })
  const report = vi.fn()
  const presence = followPresence(create, open, report)
  try {
    presence.connected()
    expect(open).toHaveBeenCalledOnce()
    drop.resolve(undefined)
    await reconnected.promise
    expect(open).toHaveBeenCalledTimes(2)
  } finally { drop.resolve(undefined); await presence.dispose() }
  presence.connected()
  expect(closed).toBe(2)
  expect(report).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledTimes(2)
})

it('reports a terminal stream end once and waits for a new connection before retrying', async () => {
  const open = vi.fn(async function* () { yield frame })
  const report = vi.fn<(error: unknown) => void>()
  const presence = followPresence(create, open, report)
  try {
    await vi.waitFor(() => { expect(report).toHaveBeenCalledOnce() })
    const failure = report.mock.calls[0]?.[0]
    expect(failure).toMatchObject({
      code: 'gateway/internal',
      cause: { name: 'HarnessError', code: 'DEVICE_HUB_PRESENCE_ENDED' },
    })
    expect(open).toHaveBeenCalledOnce()
    presence.connected()
    await vi.waitFor(() => { expect(report).toHaveBeenCalledTimes(2) })
  } finally { await presence.dispose() }
})

it('reopens presence at the Host interval until the replacement Hub is available', async () => {
  vi.useFakeTimers()
  const endpoint = 'deviceHub/presence'
  const reloaded = new RemoteError('device-hub/disposed', 'Reloaded', { retryAfterMs: 350 })
  const failures = [
    new RemoteError('gateway/definition-unavailable', 'Withdrawn', { endpoint }),
    new RemoteError('gateway/invocation-unavailable', 'Method unavailable', { endpoint }),
    new RemoteError('gateway/service-unavailable', 'Service unavailable', { endpoint }),
  ]
  let attempts = 0
  const open = vi.fn(async function* (signal: AbortSignal) {
    const attempt = ++attempts
    if (attempt === 1) { yield frame; throw reloaded }
    const failure = failures.shift()
    if (failure) throw failure
    yield frame
    await new Promise<Event>((resolve) => { signal.addEventListener('abort', resolve, { once: true }) })
  })
  const report = vi.fn()
  const presence = followPresence(create, open, report)
  try {
    for (let attempt = 1; attempt <= 4; attempt++) {
      await vi.advanceTimersByTimeAsync(349)
      expect(open).toHaveBeenCalledTimes(attempt)
      await vi.advanceTimersByTimeAsync(1)
    }
    expect(open).toHaveBeenCalledTimes(5)
    expect(vi.getTimerCount()).toBe(0)
    expect(report).not.toHaveBeenCalled()
  } finally { await presence.dispose() }
})

it.each([
  new RemoteError('gateway/service-unavailable', 'Not mounted', { endpoint: 'deviceHub/presence' }),
  ...[NaN, 0, 2 ** 31].map(retryAfterMs => new RemoteError('device-hub/disposed', 'Invalid delay', { retryAfterMs })),
])('paces recovery with the default when the Host supplied no usable interval ($code)', async (failure) => {
  vi.useFakeTimers()
  const open = vi.fn((): never => { throw failure })
  const presence = followPresence(create, open, vi.fn())
  try {
    await vi.advanceTimersByTimeAsync(pollInterval.default - 1)
    expect(open).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(open).toHaveBeenCalledTimes(2)
  } finally { await presence.dispose() }
  expect(vi.getTimerCount()).toBe(0)
})

it('reports a refused presence invocation once and waits for a new connection', async () => {
  vi.useFakeTimers()
  const failure = new RemoteError('device-hub/unbound', 'Unregistered', {})
  const open = vi.fn((): never => { throw failure })
  const report = vi.fn()
  const presence = followPresence(create, open, report)
  try {
    await vi.advanceTimersByTimeAsync(pollInterval.default)
    expect(open).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledExactlyOnceWith(failure)
    expect(vi.getTimerCount()).toBe(0)
  } finally { await presence.dispose() }
})
