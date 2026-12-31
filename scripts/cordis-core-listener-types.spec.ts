/** Listener registration is typed as the disposer it returns (upstream #332). */
import { Context, type Disposable, type Events } from '@deepseek-ai/cordis'
import { describe, expect, expectTypeOf, it, onTestFinished } from 'vitest'

const event = Symbol('listener-types')

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

describe('Cordis listener registration types', () => {
  it('types on() and once() as returning a Disposable<void>', () => {
    const ctx = root()
    const dispose = ctx.on(event as never, () => {})
    expectTypeOf(dispose).toEqualTypeOf<Disposable<void>>()
    expectTypeOf(dispose).returns.toBeVoid()
    dispose()

    const disposeOnce = ctx.once(event as never, () => {})
    expectTypeOf(disposeOnce).toEqualTypeOf<Disposable<void>>()
    disposeOnce()
  })

  it('lets internal/listener replace registration with a disposer', () => {
    const ctx = root()
    const listener = (): Disposable<void> => () => {}
    expectTypeOf<ReturnType<Events['internal/listener']>>().toEqualTypeOf<void | Disposable<void>>()
    const dispose = ctx.on('internal/listener', listener)
    expectTypeOf(dispose).toEqualTypeOf<Disposable<void>>()
    dispose()
  })

  it('keeps removing the listener when the disposer is called', () => {
    const ctx = root()
    const calls: string[] = []
    const dispose = ctx.on(event as never, () => { calls.push('called') })
    ctx.emit(event as never)
    dispose()
    ctx.emit(event as never)
    expect(calls).toEqual(['called'])
  })
})
