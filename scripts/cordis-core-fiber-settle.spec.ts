/** Thenable fibers and class/function dispatch (vendor U17; cordiverse/cordis#410, #443, #463, #475, part of #503, #527). */
import { Context, Fiber, FiberError, FiberState } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fiberSettleFoo: { value: number }
  }
}

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

class Counter {
  value = 1
  constructor(public ctx: Context) {}
}

describe('Cordis fiber settlement', () => {
  it('returns the fiber itself from ctx.use() and ctx.inject()', () => {
    const ctx = root()
    const fiber = ctx.use(() => {})
    expect(fiber).toBeInstanceOf(Fiber)
    expect(fiber.ctx.fiber).toBe(fiber)
    const injected = ctx.inject([], () => {})
    expect(injected.ctx.fiber).toBe(injected)
  })

  it('resolves an awaited fiber to the class instance', async () => {
    const ctx = root()
    const fiber = ctx.use(Counter)
    const instance = await fiber
    expect(instance).toBeInstanceOf(Counter)
    expect(instance.ctx).toBe(fiber.ctx)
    expect(fiber.snapshot).toEqual({ state: FiberState.ACTIVE, value: instance })
    await expect(ctx.use(() => {})).resolves.toBeUndefined()
  })

  it('runs a constructible function plugin as an effect', async () => {
    const ctx = root()
    let constructed = false
    const fiber = ctx.use(function apply() { constructed = new.target !== undefined })
    await expect(fiber).resolves.toBeUndefined()
    expect(constructed).toBe(false)
    expect(fiber.snapshot).toEqual({ state: FiberState.ACTIVE, value: undefined })
    await expect(ctx.use({ apply: function apply() {} })).resolves.toBeUndefined()
  })

  it('collects the disposer returned by a function declaration', async () => {
    const ctx = root()
    const dispose = vi.fn()
    function plugin() {
      return dispose
    }

    const fiber = ctx.use(plugin)
    await fiber
    expect(dispose).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('rejects a primitive returned by a function as an invalid effect', async () => {
    const ctx = root()
    const fiber = ctx.use(function () { return 42 })
    await expect(fiber).rejects.toThrow('Invalid effect')
    expect(fiber.state).toBe(FiberState.FAILED)
  })

  it('keeps the failure readable while a failed fiber publishes its disposal', async () => {
    const ctx = root()
    const reason = new Error('startup failed')
    const fiber = ctx.use(() => { throw reason })
    await fiber.settle()
    const observed: unknown[] = []
    ctx.on('internal/plugin', (target) => {
      if (target === fiber) observed.push(target.snapshot)
    })
    await fiber.dispose()
    expect(observed).toEqual([{ state: FiberState.FAILED, reason }])
    expect(fiber.snapshot).toEqual({ state: FiberState.DISPOSED })
  })

  it('passes a thenable instance to onFulfilled without unwrapping it', async () => {
    const ctx = root()
    class Thenable {
      then(resolve: (value: string) => void) {
        resolve('unwrapped')
      }
    }
    const fiber = ctx.use(Thenable)
    expect(await fiber.then(value => value instanceof Thenable)).toBe(true)
    expect(await fiber).toBe('unwrapped')
  })

  it('rejects a failed fiber with its reason and settles to a FAILED snapshot', async () => {
    const ctx = root()
    const reason = new Error('startup failed')
    const fiber = ctx.use(() => { throw reason })
    await expect(fiber).rejects.toBe(reason)
    expect(await fiber.settle()).toEqual({ state: FiberState.FAILED, reason })
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility method.
    await expect(fiber.await()).rejects.toBe(reason)
  })

  it('rejects a pending fiber with the missing injections', async () => {
    const ctx = root()
    const fiber = ctx.inject(['fiberSettleFoo'], () => {})
    expect(fiber.snapshot).toEqual({ state: FiberState.PENDING, inject: ['fiberSettleFoo'] })
    expect(await fiber.settle()).toEqual({ state: FiberState.PENDING, inject: ['fiberSettleFoo'] })
    const error = await fiber.then(() => undefined, (reason: unknown) => reason)
    expect(FiberError.is(error)).toBe(true)
    expect(error).toMatchObject({ code: 'PENDING', inject: ['fiberSettleFoo'], message: 'fiber is pending: missing fiberSettleFoo' })
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility method.
    await expect(fiber.await()).resolves.toBeUndefined()

    ctx.provide('fiberSettleFoo', { value: 1 })
    await expect(fiber).resolves.toBeUndefined()
  })

  it('returns a failed fiber to PENDING when an update finds its dependency gone', async () => {
    const ctx = root()
    let calls = 0
    const fiber = ctx.inject(['fiberSettleFoo'], () => {
      if (calls++ === 0) throw new Error('first start failed')
    })
    const dispose = ctx.provide('fiberSettleFoo', { value: 1 })
    expect((await fiber.settle()).state).toBe(FiberState.FAILED)
    dispose()
    await fiber.update(undefined)
    expect(fiber.snapshot).toEqual({ state: FiberState.PENDING, inject: ['fiberSettleFoo'] })
    expect(await fiber.settle()).toEqual({ state: FiberState.PENDING, inject: ['fiberSettleFoo'] })

    ctx.provide('fiberSettleFoo', { value: 2 })
    await expect(fiber).resolves.toBeUndefined()
  })

  it('settles when an internal/status listener throws during a transition', async () => {
    const ctx = root()
    const failure = new Error('status listener failed')
    const stop = ctx.on('internal/status', (target) => {
      if (target.state === FiberState.ACTIVE) throw failure
    })
    const fiber = ctx.use(Counter)
    await expect(fiber).resolves.toBeInstanceOf(Counter)
    stop()
    expect(ctx.logger.buffer.some(message => message.type === 'error' && message.args[0] === failure)).toBe(true)
  })

  it('settles when an internal/service listener throws as a provider becomes ready', async () => {
    const ctx = root()
    const failure = new Error('service listener failed')
    const stop = ctx.on('internal/service', (name) => {
      if (name === 'fiberSettleFoo') throw failure
    })
    const fiber = ctx.use((inner) => { inner.provide('fiberSettleFoo', { value: 1 }) })
    await expect(fiber).resolves.toBeUndefined()
    stop()
    expect(ctx.fiberSettleFoo).toEqual({ value: 1 })
    expect(ctx.logger.buffer.some(message => message.type === 'error' && message.args[0] === failure)).toBe(true)
  })

  it('rejects a disposed fiber', async () => {
    const ctx = root()
    const fiber = ctx.use(Counter)
    await fiber
    await fiber.dispose()
    expect(fiber.snapshot).toEqual({ state: FiberState.DISPOSED })
    await expect(fiber).rejects.toMatchObject({ code: 'DISPOSED' })
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility method.
    await expect(fiber.await()).resolves.toBeUndefined()
  })

  it('exposes the inertia of an in-flight phase', async () => {
    const ctx = root()
    const gate = Promise.withResolvers<undefined>()
    const fiber = ctx.use(async () => { await gate.promise })
    await Promise.resolve()
    const snapshot = fiber.snapshot
    expect(snapshot.state).toBe(FiberState.LOADING)
    expect(snapshot).toHaveProperty('inertia', fiber.inertia)
    gate.resolve(undefined)
    expect(await fiber.settle()).toEqual({ state: FiberState.ACTIVE, value: undefined })
  })

  it('clears the instance when the execution unloads', async () => {
    const ctx = root()
    class Dependent extends Counter {
      static inject = ['fiberSettleFoo']
    }
    const fiber = ctx.use(Dependent)
    const dispose = ctx.provide('fiberSettleFoo', { value: 1 })
    expect(await fiber).toBeInstanceOf(Dependent)
    dispose()
    expect(await fiber.settle()).toEqual({ state: FiberState.PENDING, inject: ['fiberSettleFoo'] })
  })
})
