// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it, vi } from 'vitest'
import z from '@deepseek-ai/schemastery'
import { createClientModuleSystem } from '../src/client/index.ts'
import type { SyncedConfigRef } from '@deepseek-ai/dsh-client-config/types'
import type { ClientBundleRegistration, ClientModuleLoaderTarget, WebBootRelease, WebBootEntry, WebBootGraph } from '../src/client/index.ts'

type Factory = ClientBundleRegistration['factory']
type FixtureModule = Factory | Pick<ClientBundleRegistration, 'factory' | 'meta' | 'provides'>
const stylesheet = (path: string, css: string): NonNullable<ClientBundleRegistration['meta']> => () => ({ stylesheets: { [path]: { text: () => css } } })

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) {
    await ctx.fiber.dispose()
    await ctx.fiber
  }
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const row = (id: string, rev = 'r0', extra: Partial<WebBootEntry> = {}): WebBootEntry => ({
  id, rev, url: `/plugins/??${id}/client.js&rev=${rev}`, ...extra,
})
const graph = (...entries: WebBootEntry[]): WebBootGraph => ({
  rev: JSON.stringify(entries), entries,
  batches: entries.length === 0 ? [] : [{ phase: 'application', url: '/batch', rev: 'batch', entries: entries.map(row => row.id) }],
})
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function bench(initial: WebBootGraph, factories: Record<string, FixtureModule>, start = true) {
  const ctx = new Context()
  contexts.push(ctx)
  const fetched: string[] = []
  const target: ClientModuleLoaderTarget = {
    mode: 'queue', pendingQueue: [], load: () => {},
    create: options => createClientModuleSystem(target, { id: 'bootstrap', exports: { inject: ['loader'], apply(ctx: Context) { ctx[Context.services].provide('modules', ctx.loader.internal) } } }, options),
  }
  let arrival: (url: string) => Promise<void> = async () => {}
  const modules = target.create({
    boot: initial, staticModules: [],
    loadBundle: async (url) => {
      fetched.push(url)
      const ids = url === '/batch' ? initial.entries.map(row => row.id).filter(id => id !== 'bootstrap') : [url.split('??')[1]!.split('/client.js')[0]!]
      const registrations = ids.map((id) => {
        const definition = factories[id]!
        return typeof definition === 'function'
          ? { id, factory: definition }
          : { id, ...definition }
      })
      await arrival(url)
      for (const registration of registrations) target.load(registration)
    },
  })
  await ctx.use(Loader)
  ctx.loader.internal = modules as never
  if (start) await modules.entries.start(ctx.loader, modules.manifest)
  return { ctx, modules, fetched, target, arrival: (fn: typeof arrival) => { arrival = fn } }
}

/** A visible plugin with opaque metadata and a listener owned by its fiber. */
function visible(id: string, effects: { mounted: number; disposed: number; hits: number }, cleanup?: () => Promise<void>): Pick<ClientBundleRegistration, 'factory' | 'meta'> {
  return {
    meta: vi.fn(stylesheet(`${id}.css`, `[data-live="${id}"] { color: rgb(12, 34, 56); }`)),
    factory: () => ({ apply(ctx: Context) {
      ctx.effect(() => {
        effects.mounted++
        const el = document.createElement('div')
        el.dataset.live = id
        document.body.append(el)
        const listener = () => { effects.hits++ }
        window.addEventListener('live-test', listener)
        return async () => {
          window.removeEventListener('live-test', listener)
          el.remove()
          await cleanup?.()
          effects.disposed++
        }
      })
    } }),
  }
}

describe('client manifest entries', () => {
  it('hands each activation its own synced Config object and updates changed fields without remounting', async () => {
    interface Synced { size: SyncedConfigRef<number>; office: SyncedConfigRef<{ maxBytes: number }> }
    const received: Synced[] = []
    const b = await bench(graph(row('bootstrap'), row('a', 'r0', { config: { size: 1, office: { maxBytes: 8 } } })), {
      a: () => ({ apply(_ctx: Context, config: Synced) { received.push(config) } }),
    })
    const config = received[0]!
    expect(b.modules.entries.resolveConfigByPackage('a')).toBe(config)
    expect(b.modules.entries.resolveConfigByPackage('missing')).toBeUndefined()
    expect(Object.keys(config)).toEqual(['size', 'office'])
    expect('size' in config).toBe(true)
    expect('missing' in config).toBe(false)
    expect('toString' in config).toBe(false)
    expect(Object.getOwnPropertyDescriptor(config, 'hasOwnProperty')).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(config, 'missing')).toBeUndefined()
    expect(Reflect.get(config, Symbol.iterator)).toBeUndefined()
    expect(Reflect.set(config, 'size', 1)).toBe(false)
    expect(Reflect.defineProperty(config, 'size', { value: 1 })).toBe(false)
    expect(Reflect.deleteProperty(config, 'size')).toBe(false)
    const size = config.size
    expect(config.size).toBe(size)
    expect(Object.getOwnPropertyDescriptor(config, 'size')?.value).toBe(size)
    expect(size.get()).toBe(1)
    const office = config.office.getSnapshot()
    expect(Object.isFrozen(office)).toBe(true)
    const sizeListener = vi.fn()
    const officeListener = vi.fn()
    const unsubscribe = size.subscribe(sizeListener)
    config.office.subscribe(officeListener)

    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { office: { maxBytes: 8 }, size: 1 } })))
    expect(sizeListener).not.toHaveBeenCalled()

    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { size: 2, office: { maxBytes: 8 } } })))
    expect(size.get()).toBe(2)
    expect(size.getSnapshot()).toBe(2)
    expect(sizeListener).toHaveBeenCalledOnce()
    expect(officeListener).not.toHaveBeenCalled()
    expect(config.office.getSnapshot()).toBe(office)

    // Every changed field is set before any subscriber runs.
    const seen: unknown[] = []
    size.subscribe(() => { seen.push([size.get(), config.office.get()]) })
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { size: 4, office: { maxBytes: 9 } } })))
    expect(seen).toEqual([[4, { maxBytes: 9 }]])
    unsubscribe()

    // Removal releases the activation: like a Host fiber that is no longer active, it receives no later values.
    await b.modules.entries.sync(graph(row('bootstrap')))
    expect(b.modules.entries.resolveConfigByPackage('a')).toBeUndefined()
    expect(size.get()).toBe(4)
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { size: 5 } })))
    expect(size.get()).toBe(4)
    // A re-added row's new activation receives a new object with the latest values.
    expect(received).toHaveLength(2)
    expect(received[1]).not.toBe(config)
    expect(received[1]!.size.get()).toBe(5)
    expect(b.modules.entries.resolveConfigByPackage('a')).toBe(received[1])

    // Code replacement: a value arriving before teardown begins updates the still-active activation, as on the Host;
    // the replacement then starts with the latest values, and the released activation receives nothing later.
    const second = received[1]!
    const replacing = b.modules.entries.reload('a', 'r1')
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r1', { config: { size: 6 } })))
    await replacing
    expect(received).toHaveLength(3)
    expect(second.size.get()).toBe(6)
    expect(received[2]!.size.get()).toBe(6)
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r1', { config: { size: 7 } })))
    expect(received[2]!.size.get()).toBe(7)
    expect(second.size.get()).toBe(6)
  })

  it('stops writing to an activation that unloads because a required service was withdrawn', async () => {
    interface Synced { size: SyncedConfigRef<number> }
    const received: Synced[] = []
    const b = await bench(graph(row('bootstrap'), row('a', 'r0', { config: { size: 1 } })), {
      a: () => ({ inject: ['dependency'], apply(_ctx: Context, config: Synced) { received.push(config) } }),
    })
    const dispose = b.ctx.provide('dependency', {})
    await vi.waitFor(() => { expect(received).toHaveLength(1) })
    const first = received[0]!
    expect(b.modules.entries.resolveConfigByPackage('a')).toBe(first)
    dispose()
    await b.ctx.loader.await()
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { size: 2 } })))
    expect(first.size.get()).toBe(1)
    expect(b.modules.entries.resolveConfigByPackage('a')).toBeUndefined()
  })

  it('keeps the running activation\'s object when a candidate config is resolved for it', async () => {
    interface Synced { size: SyncedConfigRef<number> }
    const received: Synced[] = []
    const b = await bench(graph(row('bootstrap'), row('a', 'r0', { config: { size: 1 } })), {
      a: () => ({ apply(_ctx: Context, config: Synced) { received.push(config) } }),
    })
    const fiber = [...b.ctx.loader.entries()].find(entry => entry.options.name === 'a')!.fiber!.ctx.fiber
    expect(fiber.resolveConfig(fiber.rawConfig)).toBe(received[0])
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { size: 2 } })))
    expect(received[0]!.size.get()).toBe(2)
  })

  it('gives a row without values an empty object that later values fill without another apply', async () => {
    const configs: unknown[] = []
    const b = await bench(graph(row('bootstrap'), row('a')), {
      a: () => ({ apply(_ctx: Context, config: unknown) { configs.push(config) } }),
    })
    const config = configs[0] as { size: SyncedConfigRef<number> }
    expect(Object.keys(config)).toEqual([])
    expect(config.size.get()).toBeUndefined()
    await b.modules.entries.sync(graph(row('bootstrap'), row('a', 'r0', { config: { size: 1 } })))
    expect(configs).toEqual([config])
    expect(config.size.get()).toBe(1)
  })

  it('keeps ordinary configuration for a Client Config schema and rejects one that also receives synced values', async () => {
    const own: unknown[] = []
    const b = await bench(graph(row('bootstrap'), row('own'), row('schema', 'r0', { config: { size: 1 } })), {
      own: () => ({ Config: z.object({ limit: z.natural().default(3) }), apply(_ctx: Context, config: unknown) { own.push(config) } }),
      schema: () => ({ Config: z.object({}), apply() {} }),
    })
    expect(own).toEqual([{ limit: 3 }])
    const schemaFiber = [...b.ctx.loader.entries()].find(entry => entry.options.name === 'schema')!.fiber!
    await expect(schemaFiber).rejects.toThrow('exports a Config schema')
    // A fiber outside the managed entries resolves its own config.
    const plain = b.ctx.use({ apply(_ctx: Context, config: unknown) { own.push(config) } }, { plain: true })
    await plain
    expect(plain.state).toBe(2)
    expect(own.at(-1)).toEqual({ plain: true })
  })

  it('keeps a child plugin\'s explicit config inside a managed entry', async () => {
    const child: unknown[] = []
    await bench(graph(row('bootstrap'), row('a', 'r0', { config: { size: 1 } })), {
      a: () => ({ apply(ctx: Context) { ctx.use({ apply(_ctx: Context, config: unknown) { child.push(config) } }, { input: 1 }) } }),
    })
    expect(child).toEqual([{ input: 1 }])
  })

  it('rejects a graph row whose config is not an object', async () => {
    const b = await bench(graph(row('bootstrap')), {})
    expect(() => b.modules.entries.sync(graph(row('bootstrap', 'r0', { config: [] as never })))).toThrow('config must be an object')
  })

  it('adds, drains removal and re-enables one module record; unrelated entries survive', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    const cleanup = deferred()
    const plugin = visible('pet', effects, () => cleanup.promise)
    const b = await bench(graph(), { pet: plugin })
    b.target.load({ id: 'local', factory: () => ({ apply() {} }) })
    const localId = await b.ctx.loader.create({ name: 'local' })
    await b.modules.entries.sync(graph(row('pet')))
    expect(b.fetched).toEqual([row('pet').url])
    expect(document.querySelectorAll('[data-live=pet]')).toHaveLength(1)
    expect(b.modules.loadCache.get('pet')?.meta).toBe(plugin.meta)
    expect(plugin.meta).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('live-test'))
    expect(effects.hits).toBe(1)
    const removing = b.modules.entries.sync(graph())
    await vi.waitFor(() => { expect(document.querySelector('[data-live=pet]')).toBeNull() })
    const readding = b.modules.entries.sync(graph(row('pet')))
    expect(effects.disposed).toBe(0)
    expect(effects.mounted).toBe(1)
    cleanup.resolve()
    await Promise.all([removing, readding])
    expect(effects).toEqual({ mounted: 2, disposed: 1, hits: 1 })
    expect(b.modules.loadCache.get('pet')?.meta).toBe(plugin.meta)
    expect(plugin.meta).not.toHaveBeenCalled()
    expect(b.ctx.loader.resolve(localId).fiber?.state).toBe(2)
    await b.modules.entries.sync(graph())
    window.dispatchEvent(new Event('live-test'))
    expect(effects).toEqual({ mounted: 2, disposed: 2, hits: 1 })
    expect(b.modules.loadCache.has('pet')).toBe(false)
    expect(plugin.meta).not.toHaveBeenCalled()
    expect(b.modules.entries.state.getSnapshot()).toEqual({ syncing: false, failures: [] })
  })

  it('does not mount an obsolete download and can load it again later', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    const b = await bench(graph(), { pet: visible('pet', effects) })
    const arrival = deferred()
    const started = deferred()
    b.arrival(async () => { started.resolve(); await arrival.promise })
    const enabling = b.modules.entries.sync(graph(row('pet')))
    await started.promise
    const disabling = b.modules.entries.sync(graph())
    arrival.resolve()
    await Promise.all([enabling, disabling])
    expect(effects.mounted).toBe(0)
    expect(b.modules.loadCache.has('pet')).toBe(false)
    await b.modules.entries.sync(graph(row('pet')))
    expect(effects.mounted).toBe(1)
    expect(b.fetched).toEqual([row('pet').url, row('pet').url])
  })

  it('registers dynamic dependencies first and retains one still required by an unmanaged entry', async () => {
    const materialized = vi.fn<(id: string) => void>()
    const b = await bench(graph(row('existing')), {
      existing: () => { materialized('existing'); return { apply() {} } },
      dependency: () => { materialized('dependency'); return { apply() {}, value: 42 } },
      consumer: (require) => {
        materialized('consumer')
        expect(require('dependency/client')).toHaveProperty('value', 42)
        return { apply() {} }
      },
    })
    await b.modules.entries.sync(graph(row('existing'), row('consumer', 'r0', { external: ['dependency/client'] }), row('dependency')))
    expect(b.fetched.slice(1)).toEqual([row('dependency').url, row('consumer').url])
    expect(materialized.mock.calls.map(([id]) => id)).toEqual(['existing', 'consumer', 'dependency'])
    b.target.load({ id: 'local', factory: require => ({ apply() {}, dep: require('dependency/client') }) })
    const localId = await b.ctx.loader.create({ name: 'local' })
    await b.modules.entries.sync(graph(row('existing')))
    expect(b.modules.loadCache.has('consumer')).toBe(false)
    expect(b.modules.loadCache.has('dependency')).toBe(true)
    b.ctx.loader.remove(localId)
    await b.modules.entries.retry()
    expect(b.modules.loadCache.has('dependency')).toBe(false)
    expect(materialized.mock.calls.filter(([id]) => id === 'existing')).toHaveLength(1)
  })

  it('diagnoses download and apply failures, retries an identical graph and leaves healthy plugins running', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    let broken = true
    const b = await bench(graph(row('healthy')), {
      healthy: visible('healthy', effects),
      bad: () => ({ apply() { if (broken) throw new Error('apply unavailable') } }),
    })
    b.arrival(async () => { throw new Error('download unavailable') })
    await b.modules.entries.sync(graph(row('healthy'), row('bad')))
    expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('download unavailable')
    b.arrival(async () => {})
    await b.modules.entries.retry()
    expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('apply unavailable')
    broken = false
    await b.modules.entries.retry()
    expect(b.modules.entries.state.getSnapshot().failures).toEqual([])
    expect(effects.mounted).toBe(1)
    expect(effects.disposed).toBe(0)
  })

  it('rejects a rebuilt module whose replacement fails to activate', async () => {
    let broken = false
    const b = await bench(graph(row('flaky')), {
      flaky: () => ({ apply() { if (broken) throw new Error('replacement apply failed') } }),
    })
    broken = true
    await expect(b.modules.entries.reload('flaky', 'r1')).rejects.toThrow('replacement apply failed')
  })

  it('deduplicates rebuilt and graph revisions and retries after failed code arrival', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    const plugin = visible('pet', effects)
    const b = await bench(graph(row('pet')), { pet: plugin })
    await b.modules.entries.reload('pet', 'r1')
    await b.modules.entries.sync(graph(row('pet', 'r1')))
    expect(effects).toEqual({ mounted: 2, disposed: 1, hits: 0 })
    b.arrival(async () => { throw new Error('offline') })
    await expect(b.modules.entries.reload('pet', 'r2')).rejects.toThrow('offline')
    expect(effects.mounted).toBe(2)
    b.arrival(async () => {})
    await b.modules.entries.retry()
    expect(effects).toEqual({ mounted: 3, disposed: 2, hits: 0 })
    expect(b.modules.loadCache.get('pet')?.meta).toBe(plugin.meta)
    expect(plugin.meta).not.toHaveBeenCalled()
  })

  it('rejects malformed graphs before mutating active entries', async () => {
    const b = await bench(graph(row('a')), { a: () => ({ apply() {} }) })
    expect(() => b.modules.entries.sync({ rev: 'bad', entries: [{ id: 'a' }], batches: [] })).toThrow('string id/url/rev')
    expect([...b.ctx.loader.entries()].map(entry => entry.options.name)).toEqual(['a'])
    expect(() => b.modules.entries.start(b.ctx.loader, b.modules.manifest)).toThrow('already started')
  })
})


it('publishes stable local snapshots and contains a failing subscriber', async () => {
  const b = await bench(graph(), {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const listener = vi.fn()
  const removeBad = b.modules.entries.state.subscribe(() => { throw new Error('subscriber') })
  const remove = b.modules.entries.state.subscribe(listener)
  expect(b.modules.entries.state.getSnapshot()).toBe(b.modules.entries.state.getSnapshot())
  await b.modules.entries.retry()
  expect(listener).toHaveBeenCalledTimes(2)
  expect(error).toHaveBeenCalled()
  removeBad()
  remove()
  await b.modules.entries.retry()
  expect(listener).toHaveBeenCalledTimes(2)
})

it('ignores superseded queued snapshots and rebuilds of absent or unchanged entries', async () => {
  const b = await bench(graph(), { a: () => ({ apply() {} }) })
  const first = b.modules.entries.sync(graph(row('a')))
  const second = b.modules.entries.sync(graph())
  await Promise.all([first, second])
  expect(b.fetched).toEqual([])
  await b.modules.entries.reload('a', 'r1')
  await b.modules.entries.sync(graph(row('a')))
  await b.modules.entries.reload('a', 'r0')
  await b.ctx.fiber.dispose()
  await b.modules.entries.reload('a', 'r2')
  await b.modules.entries.sync(graph())
  expect(b.fetched).toHaveLength(1)
})

it('reports reconciliation before startup and missing service activation without losing later retries', async () => {
  const b = await bench(graph(), { pending: () => ({ inject: ['missing'], apply() {} }) }, false)
  await expect(b.modules.entries.sync(graph())).rejects.toThrow('have not started')
  await b.modules.entries.start(b.ctx.loader, b.modules.manifest)
  await b.modules.entries.sync(graph(row('pending')))
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('waiting for activation')
  b.ctx.provide('missing', {})
  await b.modules.entries.retry()
  expect(b.modules.entries.state.getSnapshot().failures).toEqual([])
})

it('publishes a plain Error by its message and keeps the class name of a specific error', async () => {
  const b = await bench(graph(), {
    plain: () => ({ apply() { throw new Error('apply unavailable') } }),
    typed: () => ({ apply() { throw new TypeError('value is not a function') } }),
  })
  await b.modules.entries.sync(graph(row('plain'), row('typed')))
  expect(b.modules.entries.state.getSnapshot().failures).toEqual([
    { id: 'plain', message: 'apply unavailable' },
    { id: 'typed', message: 'TypeError: value is not a function' },
  ])
})

it('retries a materialization failure without publishing a partial module record', async () => {
  let broken = true
  const meta = vi.fn(stylesheet('a.css', '.a {}'))
  const b = await bench(graph(), { a: {
    factory: () => {
      if (broken) throw new Error('factory failed')
      return { apply() {} }
    },
    meta,
  } })
  await b.modules.entries.sync(graph(row('a')))
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('factory failed')
  expect(b.modules.loadCache.has('a')).toBe(false)
  expect(meta).not.toHaveBeenCalled()
  await b.modules.entries.retry()
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('factory failed')
  await b.modules.entries.reload('a', 'r1').catch(() => {})
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('factory failed')
  broken = false
  await b.modules.entries.retry()
  expect(b.modules.entries.state.getSnapshot().failures).toEqual([])
  expect(b.modules.loadCache.get('a')?.meta).toBe(meta)
  expect(meta).not.toHaveBeenCalled()
})

it('does not finish a stale code replacement after download or asynchronous teardown', async () => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const cleanup = deferred()
  const b = await bench(graph(row('a')), { a: visible('a', effects, () => cleanup.promise) })
  const download = deferred()
  const started = deferred()
  b.arrival(async () => { started.resolve(); await download.promise })
  const rebuilding = b.modules.entries.reload('a', 'r1')
  await started.promise
  const snapshot = b.modules.entries.sync(graph(row('a')))
  download.resolve()
  await Promise.all([rebuilding, snapshot])
  expect(effects.mounted).toBe(1)
  const swapping = b.modules.entries.reload('a', 'r2')
  await vi.waitFor(() => { expect(document.querySelector('[data-live=a]')).toBeNull() })
  const disabling = b.modules.entries.sync(graph())
  cleanup.resolve()
  await Promise.all([swapping, disabling])
  expect(effects.mounted).toBe(1)
  expect(b.modules.loadCache.has('a')).toBe(false)
})

it('keeps the previous module records active until the replaced runtime has been torn down', async () => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const cleanup = deferred()
  const b = await bench(graph(row('a', 'r0', { isolation: 'style' })), { a: visible('a', effects, () => cleanup.promise) })
  const previous = b.modules.loadCache.get('a')!
  const active = (): boolean => [...b.modules.activeRecords()].includes(previous)
  const published: boolean[] = []
  b.modules.subscribeModules(() => { published.push(active()) })
  const download = deferred()
  const started = deferred()
  b.arrival(async () => { started.resolve(); await download.promise })
  const replacing = b.modules.entries.reload('a', 'r1')
  await started.promise
  // The replacement is downloading while the previous runtime is still mounted.
  expect(document.querySelectorAll('[data-live=a]')).toHaveLength(1)
  expect(b.modules.loadCache.has('a')).toBe(false)
  expect(previous).toMatchObject({ ownerId: 'a', isolation: { script: false, style: true } })
  expect(active()).toBe(true)
  download.resolve()
  await vi.waitFor(() => { expect(document.querySelector('[data-live=a]')).toBeNull() })
  // Its asynchronous cleanup has not settled yet.
  expect(active()).toBe(true)
  expect(published).toEqual([])
  cleanup.resolve()
  await replacing
  expect(published).toEqual([false, false])
  expect(b.modules.loadCache.get('a')).not.toBe(previous)
  expect([...b.modules.activeRecords()]).toContain(b.modules.loadCache.get('a'))
  expect(effects).toEqual({ mounted: 2, disposed: 1, hits: 0 })
})

it('uses the graph at load for a superseded install and reads a new declaration after eviction', async () => {
  const b = await bench(graph(), { a: () => ({ apply() {} }), b: () => ({ apply() {} }) })
  const first = b.modules.entries.sync(graph(row('a', 'r0', { isolation: 'style' }), row('b')))
  const latest = b.modules.entries.sync(graph(row('a'), row('b', 'r0', { isolation: 'style' })))
  await Promise.all([first, latest])
  expect(b.modules.loadCache.get('a')?.isolation.style).toBe(false)
  expect(b.modules.loadCache.get('b')?.isolation.style).toBe(true)
  await b.modules.entries.sync(graph())
  expect([...b.modules.activeRecords()].map(record => record.id)).toEqual(['bootstrap'])
  await b.modules.entries.sync(graph(row('a', 'r0', { isolation: 'style' }), row('b')))
  expect(b.modules.loadCache.get('a')?.isolation.style).toBe(true)
  expect(b.modules.loadCache.get('b')?.isolation.style).toBe(false)
})

it('keeps the previous module records active while a failed replacement leaves the old runtime running', async () => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const b = await bench(graph(row('a')), { a: visible('a', effects) })
  const previous = b.modules.loadCache.get('a')!
  const published = vi.fn()
  b.modules.subscribeModules(published)
  b.arrival(async () => { throw new Error('offline') })
  await expect(b.modules.entries.reload('a', 'r1')).rejects.toThrow('offline')
  expect(document.querySelectorAll('[data-live=a]')).toHaveLength(1)
  expect([...b.modules.activeRecords()]).toContain(previous)
  expect(published).not.toHaveBeenCalled()
  b.arrival(async () => {})
  await b.modules.entries.reload('a', 'r2')
  expect([...b.modules.activeRecords()]).not.toContain(previous)
  expect(effects).toEqual({ mounted: 2, disposed: 1, hits: 0 })
  b.arrival(async () => { throw new Error('offline') })
  const current = b.modules.loadCache.get('a')!
  await expect(b.modules.entries.reload('a', 'r3')).rejects.toThrow('offline')
  expect([...b.modules.activeRecords()]).toContain(current)
  // Disabling the plugin releases records that a failed replacement left active.
  await b.modules.entries.sync(graph())
  expect([...b.modules.activeRecords()]).not.toContain(current)
  expect(document.querySelector('[data-live=a]')).toBeNull()
})

it('retains a module that only a running replaced runtime requests when the graph drops it', async () => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const plugin = visible('a', effects)
  const b = await bench(graph(row('a'), row('b', 'r0', { isolation: 'style' })), {
    a: { ...plugin, factory: (require) => { require('b'); return plugin.factory(require) } },
    b: () => ({ apply() {} }),
  })
  const library = b.modules.loadCache.get('b')!
  b.arrival(async () => { throw new Error('offline') })
  await expect(b.modules.entries.reload('a', 'r1')).rejects.toThrow('offline')
  b.arrival(async () => {})
  await b.modules.entries.sync(graph(row('a')))
  // The previous runtime of `a` is still mounted and still uses `b`.
  expect(document.querySelectorAll('[data-live=a]')).toHaveLength(1)
  expect(b.modules.loadCache.get('b')).toBe(library)
  expect([...b.modules.activeRecords()]).toContain(library)
  expect(library.isolation.style).toBe(true)
  await b.modules.entries.sync(graph())
  expect([...b.modules.activeRecords()]).not.toContain(library)
})

it('keeps a providing package that leaves the graph while a remaining entry requested a module it provides', async () => {
  const lib = { marker: 'lib' }
  const b = await bench(graph(row('provider', 'r0', { immediately: true }), row('consumer'), row('idle')), {
    provider: { factory: () => ({ apply() {} }), provides: { lib: () => lib } },
    consumer: require => ({ apply() {}, lib: require('lib') }),
    idle: () => ({ apply() {} }),
  })
  await b.modules.entries.sync(graph(row('consumer'), row('idle')))
  // The consumer's record requested the provided id, so the provider stays loaded without its row.
  expect(b.modules.loadCache.get('lib')).toMatchObject({ ownerId: 'provider', exports: lib })
  expect(b.modules.loadCache.has('provider')).toBe(true)
  expect(await b.modules.import('lib')).toBe(lib)
  // Once no remaining entry requested it, the package and the module it provides leave together.
  await b.modules.entries.sync(graph(row('idle')))
  expect([...b.modules.loadCache.keys()]).toEqual(['bootstrap', 'idle'])
  await expect(b.modules.import('lib')).rejects.toThrow('cannot resolve "lib"')
})

it('provides again from a rebuilt package: a later request gets the rebuilt module and an earlier requester keeps its own', async () => {
  let build = 0
  const consumer: Factory = require => ({ apply() {}, lib: require('lib') })
  const b = await bench(graph(row('provider', 'r0', { immediately: true }), row('early')), {
    provider: { factory: () => ({ apply() {} }), provides: { lib: () => ({ build: ++build }) } },
    early: consumer,
    late: consumer,
  })
  const early = b.modules.loadCache.get('early')!.exports as { lib: unknown }
  const previous = b.modules.loadCache.get('lib')!
  expect(early.lib).toEqual({ build: 1 })
  await b.modules.entries.reload('provider', 'r1')
  // The previous record left with the replaced runtime; no bundle that holds its exports was materialized again.
  expect([...b.modules.activeRecords()]).not.toContain(previous)
  expect(b.modules.loadCache.has('lib')).toBe(false)
  await b.modules.entries.sync(graph(row('provider', 'r1', { immediately: true }), row('early'), row('late')))
  expect((b.modules.loadCache.get('late')!.exports as { lib: unknown }).lib).toEqual({ build: 2 })
  expect((b.modules.loadCache.get('early')!.exports as { lib: unknown }).lib).toBe(previous.exports)
})

it('replaces an entry whose previous import left no module record', async () => {
  let broken = true
  const b = await bench(graph(row('a')), { a: () => {
    if (broken) throw new Error('factory failed')
    return { apply() {} }
  } })
  expect(b.modules.loadCache.has('a')).toBe(false)
  broken = false
  const published: string[][] = []
  b.modules.subscribeModules(() => { published.push([...b.modules.activeRecords()].map(record => record.id)) })
  await b.modules.entries.reload('a', 'r1')
  expect(b.ctx.loader.resolve([...b.ctx.loader.entries()].find(entry => entry.options.name === 'a')!.id).fiber?.state).toBe(2)
  // Nothing was retained, so releasing the replaced records publishes nothing before the new record materializes.
  expect(published).toEqual([['bootstrap', 'a']])
})

it('stops an obsolete multi-entry application after awaiting removal', async () => {
  const cleanup = deferred()
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const b = await bench(graph(row('a')), { a: visible('a', effects, () => cleanup.promise), b: () => ({ apply() {} }) })
  const first = b.modules.entries.sync(graph(row('b')))
  await vi.waitFor(() => { expect(document.querySelector('[data-live=a]')).toBeNull() })
  const latest = b.modules.entries.sync(graph())
  cleanup.resolve()
  await Promise.all([first, latest])
  expect(b.fetched).toEqual(['/batch'])
})


it('rejects bootstrap removal without loading the added package', async () => {
  const b = await bench(graph(row('bootstrap')), { added: () => ({ apply() {} }) })
  await expect(b.modules.entries.sync(graph(row('added', 'r0', { isolation: 'style' })))).rejects.toThrow('removing bootstrap module')
  expect([...b.ctx.loader.entries()].map(entry => entry.options.name)).toEqual(['bootstrap'])
  expect(b.modules.loadCache.has('added')).toBe(false)
  await b.modules.entries.sync(graph(row('bootstrap'), row('added')))
  expect(b.modules.entries.state.getSnapshot().failures).toEqual([])
  expect(b.modules.loadCache.get('added')?.isolation.style).toBe(false)
})

it('retains an unrelated module record while reporting a failed replacement', async () => {
  let broken = false
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const plugin = visible('a', effects)
  const b = await bench(graph(row('a')), { a: {
    ...plugin,
    factory: (require) => {
      if (broken) throw new Error('changed factory failed')
      return plugin.factory(require)
    },
  } })
  b.target.load({ id: 'unrelated', factory: () => ({ apply() {} }) })
  await b.ctx.loader.create({ name: 'unrelated' })
  const unrelated = b.modules.loadCache.get('unrelated')
  expect(unrelated).toBeDefined()
  broken = true
  await b.modules.entries.sync(graph(row('a', 'r1')))
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('changed factory failed')
  expect(b.modules.loadCache.has('a')).toBe(false)
  expect(b.modules.loadCache.get('unrelated')).toBe(unrelated)
  expect(plugin.meta).not.toHaveBeenCalled()
})


it('keeps unrelated page failures visible when a rebuilt download fails', async () => {
  const b = await bench(graph(row('a'), row('bad')), {
    a: () => ({ apply() {} }),
    bad: () => ({ apply() { throw new Error('bad apply') } }),
  })
  await b.modules.entries.retry()
  b.arrival(async () => { throw new Error('a download') })
  await expect(b.modules.entries.reload('a', 'r1')).rejects.toThrow('a download')
  expect(b.modules.entries.state.getSnapshot().failures.map(failure => failure.id)).toEqual(['bad', 'a'])
})

it('retains a rejected Loader entry for retry instead of creating an orphan sibling', async () => {
  let broken = true
  const b = await bench(graph(), { a: () => broken ? { default: 'invalid' } : { apply() {} } })
  await b.modules.entries.sync(graph(row('a')))
  const entry = [...b.ctx.loader.entries()][0]!
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('invalid plugin')
  expect([...b.ctx.loader.entries()]).toHaveLength(1)
  broken = false
  await b.modules.entries.retry()
  expect([...b.ctx.loader.entries()]).toEqual([entry])
  expect(entry.fiber?.state).toBe(2)
})

it('logs a row whose Loader creation rejects at startup and leaves it inactive for the boot audit', async () => {
  let broken = true
  const b = await bench(graph(row('a'), row('b')), { a: () => broken ? { default: 'invalid' } : { apply() {} }, b: () => ({ apply() {} }) }, false)
  const error = vi.spyOn(b.ctx.logger, 'error').mockImplementation(() => {})
  await b.modules.entries.start(b.ctx.loader, b.modules.manifest)
  const entries = new Map([...b.ctx.loader.entries()].map(entry => [entry.options.name, entry]))
  expect(error).toHaveBeenCalledOnce()
  expect(error.mock.calls[0]?.[0]).toHaveProperty('message', expect.stringContaining('invalid plugin'))
  expect(entries.get('a')?.fiber).toBeUndefined()
  expect(entries.get('b')?.fiber?.state).toBe(2)
  broken = false
  await b.modules.entries.retry()
  expect([...b.ctx.loader.entries()]).toHaveLength(2)
  expect(entries.get('a')?.fiber?.state).toBe(2)
})

it('reports Loader import failures and recovers the same entry after the importer recovers', async () => {
  const b = await bench(graph(), { a: () => ({ apply() {} }) })
  let broken = true
  b.ctx.loader.internal = {
    version: 'client', import: async (id: string) => {
      if (broken) throw new Error('Loader import failed')
      return b.modules.import(id)
    },
  } as never
  await b.modules.entries.sync(graph(row('a')))
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('import failed')
  const entry = [...b.ctx.loader.entries()][0]!
  broken = false
  await b.modules.entries.retry()
  expect(entry.fiber?.state).toBe(2)
  broken = true
  await expect(b.modules.entries.reload('a', 'r1')).rejects.toThrow('import failed')
  expect(b.modules.entries.state.getSnapshot().failures[0]?.id).toBe('a')
})

it.each([false, true])('does not mount a materialized factory after a newer removal (rebuild: %s)', async (rebuild) => {
  let stop: Promise<void> | undefined
  let materializations = 0
  let mounted = 0
  const factories = { a: () => {
    materializations++
    if (materializations === (rebuild ? 2 : 1)) {
      queueMicrotask(() => { stop = b.modules.entries.sync(graph()) })
    }
    return { apply() { mounted++ } }
  } }
  const b = await bench(graph(), factories)
  if (rebuild) {
    // The first materialization remains live until the replacement reaches the import barrier.
    materializations = -1
    await b.modules.entries.sync(graph(row('a')))
    materializations = 1
    await b.modules.entries.reload('a', 'r1')
  } else {
    await b.modules.entries.sync(graph(row('a')))
  }
  await stop
  expect(mounted).toBe(rebuild ? 1 : 0)
  expect([...b.ctx.loader.entries()]).toHaveLength(0)
})

it.each([false, true])('shares a pending rebuild with the same artifact even when style isolation changes: %s', async (style) => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const b = await bench(graph(row('a')), { a: visible('a', effects) })
  const download = deferred()
  const started = deferred()
  b.arrival(async () => { started.resolve(); await download.promise })
  const rebuilding = b.modules.entries.reload('a', 'r1')
  await started.promise
  const syncing = b.modules.entries.sync(graph(row('a', 'r1', style ? { isolation: 'style' } : {})))
  download.resolve()
  await Promise.all([rebuilding, syncing])
  expect(b.modules.loadCache.get('a')?.isolation.style).toBe(false)
  expect(b.fetched).toEqual(['/batch', row('a', 'r1').url])
  expect(effects).toEqual({ mounted: 2, disposed: 1, hits: 0 })
})

it.each(['graph', 'rebuilt'])('replaces a failed factory before entry creation on a new %s revision', async (source) => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const factories: Record<string, FixtureModule> = { a: () => { throw new Error('broken r0 factory') } }
  const b = await bench(graph(), factories)
  await b.modules.entries.sync(graph(row('a')))
  expect([...b.ctx.loader.entries()]).toHaveLength(0)
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('broken r0 factory')
  const replacement = visible('a', effects)
  factories.a = { ...replacement, factory: require => ({ ...replacement.factory(require), revision: 'r1' }) }
  if (source === 'graph') await b.modules.entries.sync(graph(row('a', 'r1')))
  else await b.modules.entries.reload('a', 'r1')
  await b.modules.entries.retry()
  expect(b.fetched).toEqual([row('a').url, row('a', 'r1').url])
  expect(await b.modules.import('a')).toHaveProperty('revision', 'r1')
  expect(document.querySelectorAll('[data-live=a]')).toHaveLength(1)
  expect(effects.mounted).toBe(1)
  expect(b.modules.entries.state.getSnapshot().failures).toEqual([])
})

it('replaces a superseded arrival and its cached dependency before mounting the latest code', async () => {
  const dependency = row('dependency')
  const consumer = row('consumer', 'r0', { external: ['dependency/client'] })
  const factories: Record<string, FixtureModule> = {
    dependency: () => ({ apply() {}, revision: 'r0' }),
    consumer: require => ({ apply() {}, dependency: require('dependency/client'), revision: 'r0' }),
  }
  const b = await bench(graph(), factories)
  const started = deferred()
  const download = deferred()
  b.arrival(async (url) => { if (url === consumer.url) { started.resolve(); await download.promise } })
  const old = b.modules.entries.sync(graph(consumer, dependency))
  try {
    await started.promise
    factories.dependency = () => ({ apply() {}, revision: 'r1' })
    factories.consumer = require => ({ apply() {}, dependency: require('dependency/client'), revision: 'r1' })
    const latest = b.modules.entries.sync(graph(row('consumer', 'r1', { external: ['dependency/client'] }), row('dependency', 'r1')))
    download.resolve()
    await Promise.all([old, latest])
    expect(await b.modules.import('consumer')).toMatchObject({ revision: 'r1', dependency: { revision: 'r1' } })
    expect(b.fetched).toEqual([dependency.url, consumer.url, row('dependency', 'r1').url, row('consumer', 'r1').url])
    expect(b.modules.entries.state.getSnapshot().failures).toEqual([])
  } finally {
    download.resolve()
    await old
  }
})

it.each(['graph', 'rebuilt'])('preserves bootstrap and dependent fibers when a %s requests new bootstrap code', async (source) => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  const consumer = visible('consumer', effects)
  const b = await bench(graph(row('bootstrap'), row('consumer')), {
    consumer: { ...consumer, factory: require => ({ ...consumer.factory(require), inject: ['modules'] }) },
  })
  const fibers = [...b.ctx.loader.entries()].map(entry => entry.fiber)
  const exports = await b.modules.import('bootstrap')
  if (source === 'graph') await b.modules.entries.sync(graph(row('bootstrap', 'r1'), row('consumer')))
  else await expect(b.modules.entries.reload('bootstrap', 'r1')).rejects.toThrow('requires a page reload')
  for (let retry = 0; retry < 2; retry++) {
    await b.modules.entries.retry()
    expect(b.modules.entries.state.getSnapshot().failures).toEqual([
      { id: 'bootstrap', message: 'client-modules: replacing bootstrap module bootstrap requires a page reload' },
    ])
  }
  expect([...b.ctx.loader.entries()].map(entry => entry.fiber)).toEqual(fibers)
  expect(await b.modules.import('bootstrap')).toBe(exports)
  expect(effects).toEqual({ mounted: 1, disposed: 0, hits: 0 })
  expect(b.fetched).toEqual(['/batch'])
})

it('discards a failed arrival target when an uncreated entry receives a newer graph', async () => {
  const b = await bench(graph(), { a: () => { throw new Error('r0 factory') } })
  await b.modules.entries.sync(graph(row('a')))
  b.arrival(async () => { throw new Error('offline r1') })
  await b.modules.entries.reload('a', 'r1')
  expect(b.modules.entries.state.getSnapshot().failures[0]?.message).toContain('offline r1')
  b.arrival(async () => {})
  await b.modules.entries.sync(graph(row('a', 'r2')))
  // A transport failure is retried once on the same URL before the reload is reported failed.
  expect(b.fetched).toEqual([row('a').url, row('a', 'r1').url, row('a', 'r1').url, row('a', 'r2').url])
})

it('uses the latest desired revision when a rebuild queues before entry creation', async () => {
  const b = await bench(graph(), { a: () => ({ apply() {} }) })
  const adding = b.modules.entries.sync(graph(row('a')))
  const rebuilding = b.modules.entries.reload('a', 'r1')
  const latest = b.modules.entries.sync(graph(row('a', 'r2')))
  await Promise.all([adding, rebuilding, latest])
  expect(b.fetched).toEqual([row('a', 'r2').url])
  expect([...b.ctx.loader.entries()]).toHaveLength(1)
})

it('replaces metadata from a materialized factory superseded before its entry is created', async () => {
  const effects = { mounted: 0, disposed: 0, hits: 0 }
  let latest: Promise<void> | undefined
  const replacement = visible('a', effects)
  const oldMeta = vi.fn(() => ({ stylesheets: {
    'old-a.css': { text: () => '.old {}' },
    'a.css': { text: () => '[data-live="a"] { color: rgb(12, 34, 56); }' },
  } }))
  const factories: Record<string, FixtureModule> = { a: {
    meta: oldMeta,
    factory: (require) => {
      const old = visible('a', effects).factory(require)
      queueMicrotask(() => {
        factories.a = replacement
        latest = b.modules.entries.sync(graph(row('a', 'r1')))
      })
      return old
    },
  } }
  const b = await bench(graph(), factories)
  await b.modules.entries.sync(graph(row('a')))
  await latest
  expect(b.fetched).toEqual([row('a').url, row('a', 'r1').url])
  expect(effects).toEqual({ mounted: 1, disposed: 0, hits: 0 })
  expect(b.modules.loadCache.get('a')?.meta).toBe(replacement.meta)
  expect(oldMeta).not.toHaveBeenCalled()
  expect(replacement.meta).not.toHaveBeenCalled()
})

describe('Host release changes', () => {
  const built = (release: WebBootRelease | undefined, ...entries: WebBootEntry[]): WebBootGraph => ({
    ...graph(...entries), ...(release === undefined ? {} : { release }),
  })
  const r1: WebBootRelease = { version: '1.0.0', commit: 'aaaaaaa' }
  const r2: WebBootRelease = { version: '1.0.0', commit: 'bbbbbbb' }
  const r3: WebBootRelease = { version: '2.0.0' }
  const warning = (from: string, to: string) =>
    `client-modules: Host release changed from ${from} to ${to}; plugin updates pause until this page reloads`

  it('applies graphs and rebuilt frames of the boot release without announcing anything', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    const b = await bench(built(r1, row('pet')), { pet: visible('pet', effects) })
    const listener = vi.fn()
    b.modules.entries.releaseChange.subscribe(listener)
    await b.modules.entries.sync(built({ ...r1 }, row('pet')))
    expect(effects).toEqual({ mounted: 1, disposed: 0, hits: 0 })
    await b.modules.entries.sync(built(r1, row('pet', 'r1')))
    await b.modules.entries.reload('pet', 'r2')
    expect(effects).toEqual({ mounted: 3, disposed: 2, hits: 0 })
    expect(listener).not.toHaveBeenCalled()
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
  })

  it('applies nothing from another release and announces it once', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = await bench(built(r1, row('pet')), { pet: visible('pet', effects) })
    const listener = vi.fn()
    const unsubscribe = b.modules.entries.releaseChange.subscribe(listener)
    // A different commit of the same version is another release.
    await b.modules.entries.sync(built(r2, row('pet', 'r1', { isolation: 'style' }), row('cat')))
    await b.modules.entries.reload('pet', 'r2')
    expect(effects).toEqual({ mounted: 1, disposed: 0, hits: 0 })
    expect(b.modules.loadCache.has('cat')).toBe(false)
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r1, host: r2 })
    expect(warn).toHaveBeenCalledWith(warning(JSON.stringify(r1), JSON.stringify(r2)))
    // Later frames of the same Host release neither apply nor announce again.
    await b.modules.entries.sync(built({ ...r2 }, row('pet', 'r3')))
    expect(listener).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
    // Another Host release replaces the announcement; an unsubscribed listener hears nothing more.
    await b.modules.entries.sync(built(r3, row('pet', 'r3')))
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r2, host: r3 })
    expect(warn).toHaveBeenLastCalledWith(warning(JSON.stringify(r2), JSON.stringify(r3)))
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    await b.modules.entries.sync(built(r2, row('pet', 'r3')))
    expect(listener).toHaveBeenCalledTimes(2)
    expect(effects.mounted).toBe(1)
  })

  it('withdraws the announcement and replaces only changed modules when the Host returns to the boot release', async () => {
    const pet = { mounted: 0, disposed: 0, hits: 0 }
    const cat = { mounted: 0, disposed: 0, hits: 0 }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = await bench(built(r1, row('pet'), row('cat')), { pet: visible('pet', pet), cat: visible('cat', cat) })
    await b.modules.entries.sync(built(r2, row('pet', 'r1'), row('cat', 'r1')))
    // The boot release's graph is compared with the graph the page last applied.
    await b.modules.entries.sync(built(r1, row('pet'), row('cat', 'r1')))
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
    expect(pet).toEqual({ mounted: 1, disposed: 0, hits: 0 })
    expect(cat).toEqual({ mounted: 2, disposed: 1, hits: 0 })
    await b.modules.entries.reload('pet', 'r2')
    expect(pet).toEqual({ mounted: 2, disposed: 1, hits: 0 })
  })

  it('stops announcing a dismissed Host release but still applies nothing from it', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = await bench(built(r1, row('pet')), { pet: visible('pet', effects) })
    // Dismissing without an announcement leaves nothing to remember.
    b.modules.entries.dismissRelease()
    await b.modules.entries.sync(built(r2, row('pet', 'r1')))
    b.modules.entries.dismissRelease()
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
    await b.modules.entries.sync(built(r2, row('pet', 'r2')))
    await b.modules.entries.reload('pet', 'r3')
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
    expect(effects).toEqual({ mounted: 1, disposed: 0, hits: 0 })
    // Only the last dismissed release stays quiet.
    await b.modules.entries.sync(built(r3, row('pet', 'r3')))
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r2, host: r3 })
    await b.modules.entries.sync(built(r2, row('pet', 'r3')))
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
    await b.modules.entries.sync(built(r3, row('pet', 'r3')))
    b.modules.entries.dismissRelease()
    await b.modules.entries.sync(built(r2, row('pet', 'r3')))
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r3, host: r2 })
    expect(warn).toHaveBeenCalledTimes(4)
    expect(effects.mounted).toBe(1)
  })

  it('announces a graph of another release even when its format cannot be read', async () => {
    const effects = { mounted: 0, disposed: 0, hits: 0 }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = await bench(built(r1, row('pet')), { pet: visible('pet', effects) })
    await b.modules.entries.sync({ rev: 'next', release: r3, entries: 'another format' })
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r1, host: r3 })
    // A release that cannot be read counts as absent and still differs from the boot release.
    await b.modules.entries.sync({ release: { version: 3 } })
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r3, host: undefined })
    expect(effects.mounted).toBe(1)
    // A graph of the boot release is still fully validated.
    expect(() => b.modules.entries.sync({ rev: 'next', release: r1, entries: 'another format' })).toThrow('entries must be an array')
  })

  it('treats an absent release as one identity', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const b = await bench(graph(), {})
    await b.modules.entries.sync(graph())
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
    await b.modules.entries.sync(built(r3))
    expect(b.modules.entries.releaseChange.getSnapshot()).toEqual({ page: undefined, previous: undefined, host: r3 })
    expect(warn).toHaveBeenCalledWith(warning('none', JSON.stringify(r3)))
    b.modules.entries.dismissRelease()
    await b.modules.entries.sync(graph())
    expect(b.modules.entries.releaseChange.getSnapshot()).toBeUndefined()
    // A Host that publishes no release counts as another release for a page that booted with one.
    const versioned = await bench(built(r1), {})
    await versioned.modules.entries.sync(graph())
    expect(versioned.modules.entries.releaseChange.getSnapshot()).toEqual({ page: r1, previous: r1, host: undefined })
  })

  it('notifies every subscriber when one of them throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const b = await bench(built(r1), {})
    const failure = new Error('subscriber')
    const listener = vi.fn()
    b.modules.entries.releaseChange.subscribe(() => { throw failure })
    b.modules.entries.releaseChange.subscribe(listener)
    await b.modules.entries.sync(built(r2))
    expect(listener).toHaveBeenCalledOnce()
    expect(error).toHaveBeenCalledWith('client-modules: release change subscriber failed', failure)
  })
})
