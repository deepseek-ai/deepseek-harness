/** Polling, recovery, and cancellation of a held device directory. */
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { DeviceId, DeviceList } from '../src/types.ts'
import { deviceResource } from '../src/client/device-resource.ts'

const value: DeviceList = { hostId: 'host' as DeviceId, currentDeviceId: null, devices: [], pollIntervalMs: 2000 }
const address = 'dsh-resource://device-hub/devices'
afterEach(() => { vi.useRealTimers() })

it('polls at the Host interval and lets an explicit refresh recover a failed read', async () => {
  vi.useFakeTimers()
  const failure = new RemoteError('device-hub/owner-required', 'Denied', {})
  const list = vi.fn<() => Promise<RemoteResult<DeviceList>>>()
    .mockResolvedValueOnce({ ok: true, value }).mockRejectedValueOnce(new Error('network failure'))
    .mockRejectedValueOnce(failure).mockResolvedValueOnce({ ok: true, value })
  const directory = deviceResource({ list })
  const controller = new AbortController()
  const stream = directory.provider.open(address, controller)[Symbol.asyncIterator]()
  try {
    expect((await stream.next()).value).toEqual({ ok: true, value })
    const failureFrame = stream.next()
    await vi.advanceTimersByTimeAsync(value.pollIntervalMs - 1)
    expect(list).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect((await failureFrame).value).toMatchObject({ ok: false, error: { code: 'device-hub/read-failed' } })
    const retried = stream.next()
    await vi.advanceTimersByTimeAsync(value.pollIntervalMs * 3)
    expect(list).toHaveBeenCalledTimes(2)
    directory.refresh()
    expect((await retried).value).toEqual({ ok: false, error: failure })
    directory.refresh()
    expect((await stream.next()).value).toEqual({ ok: true, value })
    const stopped = stream.next()
    controller.abort()
    expect((await stopped).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { controller.abort(); await stream.return?.() }
})

it('discards a read completed after its subscriber left and avoids a read for an aborted subscriber', async () => {
  const read = Promise.withResolvers<RemoteResult<DeviceList>>()
  const list = vi.fn(() => read.promise)
  const { provider } = deviceResource({ list })
  const controller = new AbortController()
  const stream = provider.open(address, controller)[Symbol.asyncIterator]()
  const opening = stream.next()
  controller.abort()
  read.resolve({ ok: true, value })
  expect((await opening).done).toBe(true)
  expect((await provider.open(address, controller)[Symbol.asyncIterator]().next()).done).toBe(true)
  expect(list).toHaveBeenCalledOnce()
})

it('resumes the same held directory after a Hub outage and stops polling when its subscriber leaves', async () => {
  vi.useFakeTimers()
  const before = { ...value, pollIntervalMs: 350 }
  const after = { ...value, devices: [{ id: 'profile' as DeviceId, kind: 'phone', secure: true, states: [] }] }
  const missing = new RemoteError('gateway/service-unavailable', 'Hub unavailable', { endpoint: 'deviceHub/list' })
  const reloading = new RemoteError('device-hub/disposed', 'Hub reloading', { retryAfterMs: 250 })
  const list = vi.fn<() => Promise<RemoteResult<DeviceList>>>()
    .mockResolvedValueOnce({ ok: true, value: before })
    .mockResolvedValueOnce({ ok: false, error: missing })
    .mockRejectedValueOnce(reloading)
    .mockResolvedValueOnce({ ok: false, error: missing })
    .mockResolvedValueOnce({ ok: true, value: after })
    .mockResolvedValueOnce({ ok: false, error: missing })
  const controller = new AbortController()
  const stream = deviceResource({ list }).provider.open(address, controller)[Symbol.asyncIterator]()
  const readAfter = async (delay: number) => {
    const next = stream.next()
    const reads = list.mock.calls.length
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(list).toHaveBeenCalledTimes(reads)
    await vi.advanceTimersByTimeAsync(1)
    expect(list).toHaveBeenCalledTimes(reads + 1)
    const result = await next
    if (result.done) throw new Error('Directory subscription ended during recovery')
    return result.value
  }
  try {
    expect((await stream.next()).value).toEqual({ ok: true, value: before })
    expect(await readAfter(350)).toEqual({ ok: false, error: missing })
    expect(await readAfter(350)).toEqual({ ok: false, error: reloading })
    expect(await readAfter(250)).toEqual({ ok: false, error: missing })
    expect(await readAfter(250)).toEqual({ ok: true, value: after })
    expect(await readAfter(after.pollIntervalMs)).toEqual({ ok: false, error: missing })
    const ended = stream.next()
    controller.abort()
    expect((await ended).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { controller.abort(); await stream.return?.() }
})
