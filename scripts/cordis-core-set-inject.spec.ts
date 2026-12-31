/** Indexed service declarations and execution-scoped bindings (cordiverse/cordis#467). */
import { Context, FiberState } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { expect, it, onTestFinished, vi } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    indexedA: number
    indexedB: number
  }
}

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

it('indexes the declaration after publication and removes replaced and disposed subscriptions', async () => {
  const ctx = root()
  ctx.on('internal/plugin', (fiber) => {
    if (fiber.isDisposed) return
    fiber.setInject(['indexedA'])
    expect(fiber.state).toBe(FiberState.PENDING)
  })
  const fiber = ctx.use(() => {})
  expect(fiber.snapshot).toEqual({ state: FiberState.PENDING, inject: ['indexedA'] })
  const notify = vi.spyOn(fiber, '_notifyInject')
  fiber.setInject(['indexedB'])
  ctx.provide('indexedA', 1)
  expect(notify).not.toHaveBeenCalled()
  ctx.provide('indexedB', 2)
  await fiber
  expect(notify).toHaveBeenCalledOnce()
  await fiber.dispose()
  ctx[Context.services].notify(['indexedB'])
  expect(notify).toHaveBeenCalledOnce()
  expect(() => { fiber.setInject([]) }).toThrow(expect.objectContaining({ code: 'DISPOSED' }))
})

it('skips startup if the provider withdraws before the callback runs', async () => {
  const ctx = root()
  const withdraw = ctx[Context.services].provide('indexedA', 1)
  const start = vi.fn()
  const fiber = ctx.inject(['indexedA'], () => { start() })
  await withdraw()
  expect(fiber.state).toBe(FiberState.PENDING)
  expect(start).not.toHaveBeenCalled()
})

it('restarts on a combined isolation and config change even with an in-place update listener', async () => {
  const ctx = root()
  await ctx.use(Loader)
  ctx.loader.builtins.provider = {
    apply(owner: Context, config: { value: number }) {
      owner.provide('indexedA', config.value)
    },
  }
  const seen: number[][] = []
  ctx.loader.builtins.consumer = {
    apply(owner: Context, config: { value: number }) {
      seen.push([owner.indexedA, config.value])
      owner.on('internal/update', () => {})
    },
  }
  for (const value of [1, 2]) {
    await ctx.loader.create({ name: 'cordis:provider', isolate: { indexedA: `realm${value}` }, config: { value } })
  }
  const id = await ctx.loader.create({
    name: 'cordis:consumer', inject: ['indexedA'], isolate: { indexedA: 'realm1' }, config: { value: 3 },
  })
  const entry = ctx.loader.resolve(id)
  await entry.fiber
  await entry.update({ isolate: { indexedA: 'realm2' }, config: { value: 4 } })
  await entry.fiber
  expect(seen).toEqual([[1, 3], [2, 4]])
  expect(entry.fiber!.ctx.indexedA).toBe(2)
})

it('retains an execution for a subset, but reloads to acquire a binding', async () => {
  const ctx = root()
  ctx.provide('indexedA', 1)
  const withdraw = ctx[Context.services].provide('indexedB', 2)
  const calls: string[] = []
  const fiber = ctx.inject(['indexedA', 'indexedB'], () => {
    calls.push('load')
    return () => { calls.push('unload') }
  })
  await fiber
  fiber.setInject({ indexedA: { tag: 1 } })
  expect(fiber.inject.indexedA).toEqual({ tag: 1 })
  await withdraw()
  expect(calls).toEqual(['load'])
  expect(() => fiber.ctx.indexedB).toThrow('without inject')
  fiber.setInject(['indexedB'])
  expect(await fiber.settle()).toEqual({ state: FiberState.PENDING, inject: ['indexedB'] })
  ctx.provide('indexedB', 3)
  await fiber
  expect(fiber.ctx.indexedB).toBe(3)
  expect(calls).toEqual(['load', 'unload', 'load'])
})

it('holds removed services until loading completes without restarting the component', async () => {
  const ctx = root()
  const withdraw = ctx[Context.services].provide('indexedA', 1)
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const reads: number[] = []
  const fiber = ctx.inject(['indexedA'], async (owner) => {
    started.resolve(undefined)
    await release.promise
    reads.push(owner.indexedA)
  })
  await started.promise
  fiber.setInject([])
  const cleanup = withdraw()
  release.resolve(undefined)
  await fiber
  await cleanup
  expect(reads).toEqual([1])
  expect(() => fiber.ctx.indexedA).toThrow('without inject')
})

it('finishes the same load if a held service recovers before commit', async () => {
  const ctx = root()
  let available = true
  ctx[Context.services].provide('indexedA', 1, () => available)
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const steps: string[] = []
  const fiber = ctx.inject(['indexedA'], async function* () {
    steps.push('start')
    started.resolve(undefined)
    await release.promise
    yield () => { steps.push('cleanup') }
    steps.push('finish')
  })
  await started.promise
  available = false
  ctx[Context.services].notify(['indexedA'])
  available = true
  ctx[Context.services].notify(['indexedA'])
  release.resolve(undefined)
  await fiber
  expect(steps).toEqual(['start', 'finish'])
})

it('keeps a failure until an explicit update even when declarations change', async () => {
  const ctx = root()
  const reason = new Error('failed')
  let attempts = 0
  const fiber = ctx.use(() => {
    if (++attempts === 1) throw reason
  })
  await fiber.settle()
  fiber.setInject(['indexedA'])
  ctx.provide('indexedA', 1)
  expect(await fiber.settle()).toEqual({ state: FiberState.FAILED, reason })
  await fiber.update(undefined)
  expect(attempts).toBe(2)
})
