/** Local collection is lazy, caller-scoped, and drained before the service unloads. */
import { Context } from '@deepseek-ai/cordis'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import DeviceInfo from '../src/index.ts'
import { collectSystemInfo } from '../src/system.ts'
import type { SystemDeviceInfo } from '../src/types.ts'

vi.mock('../src/system.ts', () => ({ collectSystemInfo: vi.fn() }))

const snapshot: SystemDeviceInfo = { source: 'system', platform: 'linux', processArchitecture: 'arm64', missing: {} }
beforeEach(() => { vi.resetAllMocks(); vi.mocked(collectSystemInfo).mockResolvedValue(snapshot) })

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const fiber = ctx.plugin(DeviceInfo, { queryTimeoutMillis: 321, queryMaxOutputBytes: 4567 })
  await fiber
  return { ctx, fiber, collector: ctx.deviceInfo }
}

it('collects only on demand and forwards the configured bounds without requiring authentication', async () => {
  const { collector } = await setup()
  expect(collectSystemInfo).not.toHaveBeenCalled()
  const caller = new AbortController()
  expect(await collector.collect(caller.signal)).toEqual(snapshot)
  expect(await collector.collect(caller.signal)).toEqual(snapshot)
  expect(collectSystemInfo).toHaveBeenCalledTimes(2)
  expect(vi.mocked(collectSystemInfo).mock.calls[0]?.[0]).toMatchObject({ timeoutMillis: 321, maxOutputBytes: 4567 })
})

it('keeps caller cancellation independent from other collections', async () => {
  const firstCaller = new AbortController()
  const finished = Promise.withResolvers<undefined>()
  vi.mocked(collectSystemInfo).mockImplementation(async ({ signal }) => {
    await finished.promise
    signal.throwIfAborted()
    return snapshot
  })
  const { collector } = await setup()
  const first = collector.collect(firstCaller.signal)
  const second = collector.collect(new AbortController().signal)
  const cancellation = new Error('Caller ended')
  const rejected = expect(first).rejects.toBe(cancellation)
  try {
    firstCaller.abort(cancellation)
    expect(vi.mocked(collectSystemInfo).mock.calls[1]?.[0].signal.aborted).toBe(false)
  } finally { finished.resolve(undefined) }
  await rejected
  await expect(second).resolves.toEqual(snapshot)
})

it('waits for cancelled queries to finish and withdraws the service before reload', async () => {
  const closed = Promise.withResolvers<undefined>()
  const aborted = Promise.withResolvers<undefined>()
  vi.mocked(collectSystemInfo).mockImplementation(async ({ signal }) => {
    signal.addEventListener('abort', () => { aborted.resolve(undefined) }, { once: true })
    await closed.promise
    signal.throwIfAborted()
    return snapshot
  })
  const { ctx, fiber, collector } = await setup()
  const rejected = expect(collector.collect(new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' })
  let disposed = false
  const disposal = fiber.dispose().then(() => { disposed = true })
  try {
    await aborted.promise
    expect(disposed).toBe(false)
  } finally { closed.resolve(undefined) }
  await rejected
  await disposal
  expect(ctx.get('deviceInfo')).toBeUndefined()
  await expect(collector.collect(new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(collectSystemInfo).toHaveBeenCalledOnce()
  vi.mocked(collectSystemInfo).mockResolvedValue(snapshot)
  await ctx.plugin(DeviceInfo)
  await expect(ctx.deviceInfo.collect(new AbortController().signal)).resolves.toEqual(snapshot)
})

it.each([{ queryTimeoutMillis: 0 }, { queryMaxOutputBytes: -1 }])('rejects invalid query bounds at configuration', (config) => {
  expect(() => DeviceInfo.Config(config)).toThrow()
})
