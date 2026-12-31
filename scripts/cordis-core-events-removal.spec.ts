/** Cordis dispatch snapshots skip listeners removed before their turn (upstream #242). */
import { Context, type Disposable } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

const event = Symbol('events-removal')
const waterfallEvent = Symbol('events-removal-waterfall')

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

const modes = {
  emit: (ctx: Context) => { ctx.emit(event as never) },
  parallel: (ctx: Context) => ctx.parallel(event as never),
  serial: (ctx: Context) => ctx.serial(event as never),
  bail: (ctx: Context) => { ctx.bail(event as never) },
}

describe('Cordis listener removal during dispatch', () => {
  it.each(Object.keys(modes) as (keyof typeof modes)[])('%s skips a listener removed during dispatch', async (mode) => {
    const ctx = root()
    const removed = vi.fn()
    const dispose = ctx.on(event as never, removed)
    ctx.on(event as never, () => { dispose() }, { prepend: true })
    const remaining = vi.fn()
    ctx.on(event as never, remaining)

    await modes[mode](ctx)
    expect(removed).not.toHaveBeenCalled()
    expect(remaining).toHaveBeenCalledOnce()
  })

  it('waterfall continues past a removed listener', () => {
    const ctx = root()
    const removed = vi.fn((value: number, next: () => number) => value + next())
    const dispose = ctx.on(waterfallEvent as never, removed)
    ctx.on(waterfallEvent as never, (value: number, next: () => number) => {
      dispose()
      return value + next()
    }, { prepend: true })
    const remaining = vi.fn((value: number, next: () => number) => value + next())
    ctx.on(waterfallEvent as never, remaining)
    const terminal = vi.fn(() => 2)

    expect(ctx.waterfall(waterfallEvent as never, 1, terminal)).toBe(4)
    expect(removed).not.toHaveBeenCalled()
    expect(remaining).toHaveBeenCalledOnce()
    expect(terminal).toHaveBeenCalledOnce()
  })

  it('ctx.events.dispatch() skips a callback disposed after resolution', () => {
    const ctx = root()
    const name = Symbol('events-removal-dispatch')
    const callback = vi.fn(function (this: object, value: string) { return value })
    const dispose = ctx.on(name as never, callback as never)
    const invoke = ctx.events.dispatch('bail', [name])[0] as ((value: string) => string) | undefined

    expect(invoke!('value')).toBe('value')
    dispose()
    expect(invoke!('removed')).toBeUndefined()
    expect(callback).toHaveBeenCalledOnce()
  })

  it('ctx.events.dispatch() waterfall calls next for a disposed callback', () => {
    const ctx = root()
    const name = Symbol('events-removal-dispatch-waterfall')
    const callback = vi.fn()
    const dispose = ctx.on(name as never, callback as never)
    const invoke = ctx.events.dispatch('waterfall', [name])[0] as ((value: string, next: () => string) => string) | undefined
    const next = vi.fn(() => 'continued')

    dispose()
    expect(invoke!('value', next)).toBe('continued')
    expect(callback).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
  })

  it('internal/update continues past a removed fiber listener', async () => {
    const ctx = root()
    const removed = vi.fn()
    const remaining = vi.fn()
    const loaded: number[] = []
    const child = ctx.use((fiberCtx: Context, config: { n: number }) => {
      loaded.push(config.n)
      const holder: { dispose?: Disposable<void> } = {}
      fiberCtx.on('internal/update', (_config, next) => {
        holder.dispose?.()
        return next()
      })
      holder.dispose = fiberCtx.on('internal/update', (_config, next) => {
        removed()
        return next()
      })
      fiberCtx.on('internal/update', (_config, next) => {
        remaining()
        return next()
      })
    }, { n: 0 })
    await child

    await child.update({ n: 1 })
    expect(removed).not.toHaveBeenCalled()
    expect(remaining).toHaveBeenCalledOnce()
    expect(loaded).toEqual([0, 1])
  })

  it('ctx.once() runs once across concurrent serial dispatches', async () => {
    const ctx = root()
    const barrier = Promise.withResolvers<undefined>()
    ctx.on(event as never, () => barrier.promise)
    const callback = vi.fn()
    ctx.once(event as never, callback)

    const first = ctx.serial(event as never)
    const second = ctx.serial(event as never)
    barrier.resolve(undefined)
    await Promise.all([first, second])
    expect(callback).toHaveBeenCalledOnce()
  })
})
