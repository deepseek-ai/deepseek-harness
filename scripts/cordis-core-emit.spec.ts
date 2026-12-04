/** Cordis `ctx.emit()` isolates listener errors (backport of cordiverse/cordis#396). */
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

describe('Cordis ctx.emit() listener errors', () => {
  it('runs every listener and throws their synchronous errors together', () => {
    const ctx = root()
    const calls: string[] = []
    ctx.on('emit-isolate' as never, () => {
      calls.push('first')
      throw new Error('foo')
    })
    ctx.on('emit-isolate' as never, () => { calls.push('second') })
    ctx.on('emit-isolate' as never, () => {
      calls.push('third')
      throw new Error('bar')
    })

    let error: unknown
    try {
      ctx.emit('emit-isolate' as never)
    } catch (value) {
      error = value
    }
    expect(error).toBeInstanceOf(AggregateError)
    const aggregate = error as AggregateError
    expect(aggregate.message).toBe('one or more listeners of event "emit-isolate" failed')
    expect(aggregate.errors.map(value => (value as Error).message)).toEqual(['foo', 'bar'])
    expect(calls).toEqual(['first', 'second', 'third'])
  })

  it('names a symbol event in the aggregate message', () => {
    const ctx = root()
    const event = Symbol('emit-isolate-symbol')
    ctx.on(event as never, () => { throw new Error('symbol listener failed') })
    expect(() => { ctx.emit(event as never) }).toThrow('one or more listeners of event Symbol(emit-isolate-symbol) failed')
  })

  it('logs a rejected listener promise through the listener logger', async () => {
    const ctx = root()
    const reason = new Error('async listener failed')
    let pluginFiber!: Fiber
    await ctx.plugin((child: Context) => {
      pluginFiber = child.fiber
      child.on('emit-isolate-async' as never, async () => { throw reason })
    })

    const unhandled: unknown[] = []
    const onUnhandled = (value: unknown) => { unhandled.push(value) }
    process.on('unhandledRejection', onUnhandled)
    onTestFinished(() => { process.off('unhandledRejection', onUnhandled) })

    expect(() => { ctx.emit('emit-isolate-async' as never) }).not.toThrow()
    await new Promise(resolve => setTimeout(resolve, 0))

    const messages = ctx.logger.buffer.filter(message => message.type === 'error')
    expect(messages.map(message => message.args[0] as Error)).toEqual([reason])
    expect(messages[0]?.fiber?.deref()).toBe(pluginFiber)
    expect(unhandled).toEqual([])
  })

  it('keeps ctx.events.dispatch() enumerating bound callbacks', () => {
    const ctx = root()
    const seen: unknown[] = []
    ctx.on('emit-isolate-dispatch' as never, (...args: unknown[]) => { seen.push(...args) })
    const listeners = ctx.events.dispatch('emit', ['emit-isolate-dispatch'])
    expect(listeners).toHaveLength(1)
    listeners[0]!('payload')
    expect(seen).toEqual(['payload'])
  })
})
