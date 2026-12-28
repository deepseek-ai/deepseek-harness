/** Symbol-keyed service and component hosts (vendor U10, cordiverse/cordis#451). */
import { ComponentRegistry, Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

describe('Cordis symbol-keyed hosts', () => {
  it('exposes the registries through Context.services and Context.components', () => {
    const ctx = root()
    expect(Context.services).toBe(Symbol.for('cordis.services'))
    expect(Context.components).toBe(Symbol.for('cordis.components'))
    expect(ctx[Context.services].constructor.name).toBe('ServiceRegistry')
    expect(ctx[Context.components]).toBeInstanceOf(ComponentRegistry)
    expect('reflect' in ctx).toBe(false)
    expect('registry' in ctx).toBe(false)
  })

  it('mixes only get, set and provide onto Context', () => {
    const ctx = root()
    expect(typeof ctx.get).toBe('function')
    expect(typeof ctx.set).toBe('function')
    expect(typeof ctx.provide).toBe('function')
    expect('accessor' in ctx).toBe(false)
    expect('mixin' in ctx).toBe(false)
    expect(typeof ctx[Context.services].accessor).toBe('function')
    expect(typeof ctx[Context.services].mixin).toBe('function')
  })

  it('resolves the symbol hosts through a plugin context', async () => {
    const ctx = root()
    let seen = false
    ctx.provide('probe', { value: 1 })
    await ctx.use({
      inject: ['probe'],
      apply(child) {
        const probe = child[Context.services].get('probe') as { value?: unknown } | undefined
        seen = probe?.value === 1
          && child[Context.services].ctx === child
          && child[Context.components].ctx === child
      },
    })
    expect(seen).toBe(true)
  })
})
