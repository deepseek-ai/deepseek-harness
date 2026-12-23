import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfigController, type RequestConfiguration } from '../src/controller.ts'
import { Config } from '../src/config.ts'
import { configurationSchema, type RemoteConfigSnapshot } from '../src/protocol.ts'
import type { ConfigCache, CacheEntry } from '../src/cache.ts'
import type { ConfigLogRecord } from '../src/logger.ts'

const waits = vi.hoisted(() => [] as { ms: number; resolve: () => void; reject: (error: Error) => void }[])
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number, _value: undefined, { signal }: { signal: AbortSignal }) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { reject(new Error('cancelled')) }
    signal.addEventListener('abort', abort, { once: true })
    waits.push({ ms, reject, resolve: () => { signal.removeEventListener('abort', abort); resolve() } })
  }),
}))

const configuration = configurationSchema.parse({ schema_version: 1, revision: 'one', features: {} })
const config = Config({ refreshIntervalMs: 100, retryIntervalsMs: [10, 20, 30], jitterRatio: 0 })
const owners: ConfigController[] = []
function setup(request: RequestConfiguration, saved?: CacheEntry) {
  const records: ConfigLogRecord[] = []
  const cache = { load: vi.fn(async () => saved), save: vi.fn<ConfigCache['save']>(async () => {}), close: vi.fn(async () => {}) }
  const controller = new ConfigController(config, cache, { write: record => records.push(record) }, request)
  owners.push(controller)
  return { controller, cache, records }
}
async function settle() { for (let n = 0; n < 20; n++) await Promise.resolve() }
afterEach(async () => { await Promise.all(owners.splice(0).map(c => c.stop())); waits.splice(0); vi.useRealTimers() })

describe('persistent remote configuration', () => {
  it('loads matching cache once and retains it through request failures', async () => {
    const { controller, cache } = setup(async () => ({ kind: 'failure', reason: 'network' }), {
      endpoint: config.endpoint, fetchedAt: 123, configuration,
    })
    await settle()
    expect(controller.get()).toMatchObject({ source: 'cache', lastSuccessAt: 123, configuration })
    expect(cache.load).toHaveBeenCalledTimes(1)
    expect(cache.save).not.toHaveBeenCalled()
  })
  it('ignores a cache belonging to another endpoint', async () => {
    const { controller } = setup(async () => ({ kind: 'failure', reason: 'network' }), {
      endpoint: 'https://other.example/', fetchedAt: 123, configuration,
    })
    await settle()
    expect(controller.get()).toMatchObject({ source: 'default', features: { auto_enable_experimental_plugins: false } })
  })
  it('publishes valid responses and avoids writing an identical cached revision', async () => {
    const { controller, cache } = setup(async () => ({ kind: 'success', configuration }), {
      endpoint: config.endpoint, fetchedAt: 123, configuration,
    })
    await settle()
    expect(controller.get().source).toBe('remote')
    expect(controller.get().lastSuccessAt).toBeGreaterThan(123)
    expect(cache.save).not.toHaveBeenCalled()
  })
  it('cancels an in-flight request before closing its cache', async () => {
    let aborted = false
    const { controller, cache } = setup(async (_config, signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted = true; resolve({ kind: 'cancelled' }) }, { once: true })
    }))
    await settle()
    await controller.stop()
    expect(aborted).toBe(true)
    expect(cache.close).toHaveBeenCalledTimes(1)
    expect(cache.save).not.toHaveBeenCalled()
  })
  it('survives corrupt cache and writes the first valid response', async () => {
    const records: ConfigLogRecord[] = []
    const cache = { load: async () => { throw new Error('invalid cache') }, save: vi.fn(async () => {}), close: async () => {} }
    const second = new ConfigController(config, cache, { write: record => records.push(record) },
      async () => ({ kind: 'success', configuration }))
    owners.push(second)
    await settle()
    expect(second.get().configuration).toEqual(configuration)
    expect(records.some(r => r.event === 'cache-failed' && r.reason === 'read')).toBe(true)
    expect(cache.save).toHaveBeenCalled()
  })
})

it('backs off, caps failures, recovers and retries failed persistence without overlapping requests', async () => {
  const request = vi.fn<RequestConfiguration>().mockResolvedValue({ kind: 'failure', reason: 'network' })
  const { cache, records } = setup(request)
  await settle()
  expect(request).toHaveBeenCalledTimes(1)
  for (const interval of [10, 20, 30, 30]) {
    const wait = waits.shift()!
    expect(wait.ms).toBe(interval)
    const previous = request.mock.calls.length
    wait.resolve()
    await settle()
    expect(request).toHaveBeenCalledTimes(previous + 1)
  }
  expect(records.filter(r => r.event === 'request-failed')).toHaveLength(1)
  request.mockResolvedValue({ kind: 'success', configuration })
  cache.save.mockRejectedValueOnce(new Error('disk full'))
  waits.shift()!.resolve(); await settle()
  expect(cache.save).toHaveBeenCalledTimes(1)
  expect(waits[0]!.ms).toBe(100); waits.shift()!.resolve(); await settle()
  expect(cache.save).toHaveBeenCalledTimes(2)
  expect(waits[0]!.ms).toBe(100); waits.shift()!.resolve(); await settle()
  expect(cache.save).toHaveBeenCalledTimes(2)
  expect(records.filter(r => r.event === 'recovered')).toHaveLength(1)
  expect(records.filter(r => r.event === 'cache-recovered')).toHaveLength(1)
})

it('contains a broken logger and reports it only once', async () => {
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  const controller = new ConfigController(config, { load: async () => undefined, save: async () => {}, close: async () => {} },
    { write: () => { throw new Error('logger offline') } }, async () => ({ kind: 'failure', reason: 'http', status: 503 }))
  owners.push(controller)
  try {
    await settle()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(controller.get().source).toBe('default')
  } finally { warn.mockRestore() }
})
it('contains unexpected task errors and reports shutdown storage failures', async () => {
  const records: ConfigLogRecord[] = []
  const controller = new ConfigController(config, { load: async () => undefined, save: async () => {}, close: async () => { throw new Error('close failed') } },
    { write: record => records.push(record) }, async () => { throw new Error('unexpected adapter bug') })
  owners.push(controller)
  await settle()
  await controller.stop()
  expect(records.some(r => r.event === 'cache-failed' && r.reason === 'close')).toBe(true)
})
it('reports unexpected scheduling failures and stops the task', async () => {
  const { records } = setup(async () => ({ kind: 'failure', reason: 'network' }))
  await settle()
  waits.shift()!.reject(new Error('timer failed'))
  await settle()
  expect(records.some(r => r.event === 'stopped')).toBe(true)
})
it('suppresses repeated cache failures and updates the diagnostic when HTTP status changes', async () => {
  const request = vi.fn<RequestConfiguration>().mockResolvedValue({ kind: 'success', configuration })
  const { cache, records } = setup(request)
  cache.save.mockRejectedValue(new Error('read-only storage'))
  await settle()
  waits.shift()!.resolve(); await settle()
  expect(records.filter(r => r.event === 'cache-failed')).toHaveLength(1)
  request.mockResolvedValue({ kind: 'failure', reason: 'http', status: 502 })
  waits.shift()!.resolve(); await settle()
  expect(records.at(-1)).toMatchObject({ event: 'request-failed', status: 502 })
})

it.each([[0, 108_000], [1, 132_000]])('applies bounded jitter with random value %s', async (random, expected) => {
  const spy = vi.spyOn(Math, 'random').mockReturnValue(random)
  const controller = new ConfigController(Config({}), { load: async () => undefined, save: async () => {}, close: async () => {} },
    { write: () => {} }, async () => ({ kind: 'failure', reason: 'network' }))
  owners.push(controller)
  try { await settle(); expect(waits[0]?.ms).toBe(expected) }
  finally { spy.mockRestore() }
})
it('waits for request settlement and discards a late success after disposal', async () => {
  const result = Promise.withResolvers<Awaited<ReturnType<RequestConfiguration>>>()
  const { controller, cache } = setup(async () => result.promise)
  await settle()
  let stopped = false
  const stopping = controller.stop().then(() => { stopped = true })
  await settle()
  expect(stopped).toBe(false)
  expect(cache.close).not.toHaveBeenCalled()
  result.resolve({ kind: 'success', configuration })
  await stopping
  expect(controller.get().source).toBe('default')
  expect(cache.save).not.toHaveBeenCalled()
  expect(cache.close).toHaveBeenCalledOnce()
})

it('finishes an in-flight save before closing the cache and waits for close before stopping', async () => {
  const saveStarted = Promise.withResolvers<undefined>()
  const finishSave = Promise.withResolvers<undefined>()
  const closeStarted = Promise.withResolvers<undefined>()
  const finishClose = Promise.withResolvers<undefined>()
  const order: string[] = []
  const { controller, cache } = setup(async () => ({ kind: 'success', configuration }))
  cache.save.mockImplementationOnce(async () => {
    saveStarted.resolve(undefined)
    await finishSave.promise
    order.push('saved')
  })
  cache.close.mockImplementationOnce(async () => {
    order.push('closing')
    closeStarted.resolve(undefined)
    await finishClose.promise
    order.push('closed')
  })

  await saveStarted.promise
  const stopping = controller.stop().then(() => { order.push('stopped') })
  finishSave.resolve(undefined)
  try {
    await Promise.race([closeStarted.promise, stopping])
    // Keep close pending across a turn so a detached close would let stop settle.
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(order).toEqual(['saved', 'closing'])
  } finally {
    finishClose.resolve(undefined)
    await stopping
  }
  expect(order).toEqual(['saved', 'closing', 'closed', 'stopped'])
})

it('waits for cache loading during disposal without starting a request', async () => {
  const loaded = Promise.withResolvers<CacheEntry | undefined>()
  const request = vi.fn<RequestConfiguration>()
  const close = vi.fn(async () => {})
  const controller = new ConfigController(config, { load: () => loaded.promise, save: async () => {}, close }, { write: () => {} }, request)
  owners.push(controller)
  const stopping = controller.stop()
  expect(close).not.toHaveBeenCalled()
  loaded.resolve(undefined)
  await stopping
  expect(request).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})

it('delivers first usable values and feature changes independently of refresh metadata', async () => {
  const request = vi.fn<RequestConfiguration>().mockResolvedValue({ kind: 'success', configuration })
  const { controller, records } = setup(request, { endpoint: config.endpoint, fetchedAt: 1, configuration })
  const seen: string[] = []
  const cancel = controller.subscribe((snapshot) => { seen.push(snapshot.source) })
  const cancelBroken = controller.subscribe(() => { throw new Error('consumer failed') })
  const skipped = vi.fn()
  let removeSkipped = () => {}
  controller.subscribe(() => { removeSkipped() })
  removeSkipped = controller.subscribe(skipped)
  await settle()
  expect(skipped).toHaveBeenCalledTimes(1)
  expect(seen).toEqual(['default', 'cache'])
  expect(controller.get().source).toBe('remote')
  expect(records.some(record => record.event === 'subscriber-failed')).toBe(true)
  cancelBroken()
  request.mockResolvedValue({ kind: 'success', configuration: { ...configuration, revision: 'two' } })
  waits.shift()!.resolve(); await settle()
  expect(seen).toEqual(['default', 'cache'])
  request.mockResolvedValue({ kind: 'success', configuration: configurationSchema.parse({
    ...configuration, revision: 'two', features: { recommended_update_channel: 'develop' },
  }) })
  waits.shift()!.resolve(); await settle()
  expect(seen).toEqual(['default', 'cache', 'remote'])
  cancel()
  request.mockResolvedValue({ kind: 'success', configuration })
  waits.shift()!.resolve(); await settle()
  expect(seen).toHaveLength(3)
  await controller.stop()
  controller.subscribe(skipped)()
  expect(skipped).toHaveBeenCalledTimes(1)
})

it('isolates an asynchronous rejection without delaying other subscribers', async () => {
  const { controller, records } = setup(async () => ({ kind: 'success', configuration }))
  const pending = Promise.withResolvers<never>()
  controller.subscribe(() => pending.promise)
  const observer = vi.fn<(snapshot: RemoteConfigSnapshot) => void>()
  controller.subscribe(observer)
  await settle()
  expect(observer.mock.calls.map(([snapshot]) => snapshot.source)).toEqual(['default', 'remote'])
  pending.reject(new Error('consumer write failed'))
  await settle()
  expect(records.filter(record => record.event === 'subscriber-failed')).toHaveLength(2)
})

it('restores a rollback offline after a previous save replaced the entry and then failed', async () => {
  let stored: CacheEntry = { endpoint: config.endpoint, fetchedAt: 1, configuration }
  const changed = { ...configuration, revision: 'two' }
  const request = vi.fn<RequestConfiguration>().mockResolvedValueOnce({ kind: 'success', configuration: changed })
    .mockResolvedValue({ kind: 'success', configuration })
  const { controller, cache } = setup(request, stored)
  cache.save.mockImplementation(async (entry) => {
    stored = entry
    if (entry.configuration.revision === changed.revision) throw new Error('directory sync failed')
  })
  await settle()
  expect(stored.configuration).toEqual(changed)
  expect(controller.get().configuration).toEqual(changed)
  waits.shift()!.resolve()
  await settle()
  await controller.stop()
  const restarted = setup(async () => ({ kind: 'failure', reason: 'network' }), stored)
  await settle()
  expect(restarted.controller.get()).toMatchObject({ source: 'cache', configuration })
})
