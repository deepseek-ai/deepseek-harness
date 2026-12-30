/** Cordis bail dispatch stops on any non-nullish listener result (upstream #397). */
import * as cordis from '@deepseek-ai/cordis'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

const event = Symbol('bail-result')

const modes = {
  bail: (ctx: Context): unknown => ctx.bail(event as never),
  serial: (ctx: Context): Promise<unknown> => ctx.serial(event as never),
}

describe('Cordis bail dispatch results', () => {
  it.each(Object.keys(modes) as (keyof typeof modes)[])('%s stops on false', async (mode) => {
    const ctx = root()
    const first = vi.fn(() => false)
    const later = vi.fn(() => 'later')
    ctx.on(event as never, first)
    ctx.on(event as never, later)

    expect(await modes[mode](ctx)).toBe(false)
    expect(first).toHaveBeenCalledOnce()
    expect(later).not.toHaveBeenCalled()
  })

  it.each(Object.keys(modes) as (keyof typeof modes)[])('%s continues past null and undefined', async (mode) => {
    const ctx = root()
    const calls: string[] = []
    ctx.on(event as never, () => { calls.push('null'); return null })
    ctx.on(event as never, () => { calls.push('undefined') })
    ctx.on(event as never, () => { calls.push('last'); return 'last' })

    expect(await modes[mode](ctx)).toBe('last')
    expect(calls).toEqual(['null', 'undefined', 'last'])
  })

  it.each(Object.keys(modes) as (keyof typeof modes)[])('%s stops on other falsy results', async (mode) => {
    for (const value of [0, '']) {
      const ctx = root()
      ctx.on(event as never, () => value)
      const later = vi.fn(() => 'later')
      ctx.on(event as never, later)

      expect(await modes[mode](ctx)).toBe(value)
      expect(later).not.toHaveBeenCalled()
    }
  })

  it('no longer exports isBailed', () => {
    expect(Object.hasOwn(cordis, 'isBailed')).toBe(false)
  })
})
