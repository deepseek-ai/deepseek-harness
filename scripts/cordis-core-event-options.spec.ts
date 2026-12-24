/** Listener options are objects; a boolean third argument no longer means prepend (upstream #460). */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

const event = Symbol('event-options')
const onceEvent = Symbol('event-options-once')

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

describe('Cordis listener options', () => {
  it('prepends only through the EventOptions object', () => {
    const ctx = root()
    const order: string[] = []
    ctx.on(event as never, () => { order.push('ordinary') })
    ctx.on(event as never, () => { order.push('prepended') }, { prepend: true })
    ctx.on(event as never, () => { order.push('boolean') }, true as never)
    ctx.emit(event as never)
    expect(order).toEqual(['prepended', 'ordinary', 'boolean'])
  })

  it('treats a boolean third argument to once() as ordinary listener options', () => {
    const ctx = root()
    const order: string[] = []
    ctx.on(onceEvent as never, () => { order.push('ordinary') })
    ctx.once(onceEvent as never, () => { order.push('boolean') }, true as never)
    ctx.emit(onceEvent as never)
    expect(order).toEqual(['ordinary', 'boolean'])
  })
})
