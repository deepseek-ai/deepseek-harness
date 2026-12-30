/* oxlint-disable typescript/no-deprecated -- pins the deprecated compatibility aliases. */
/** Symbol-keyed service and component hosts (cordiverse/cordis#451). */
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
    expect('reflect' in ctx).toBe(true)
    expect('registry' in ctx).toBe(true)
  })

  it('keeps get, set and provide mixed onto Context with deprecated host getters and delegates', () => {
    const ctx = root()
    expect(typeof ctx.get).toBe('function')
    expect(typeof ctx.set).toBe('function')
    expect(typeof ctx.provide).toBe('function')
    expect(ctx.reflect.ctx).toBe(ctx)
    expect(ctx.registry.ctx).toBe(ctx)
    expect(typeof ctx.accessor).toBe('function')
    expect(typeof ctx.mixin).toBe('function')
    expect(typeof ctx[Context.services].accessor).toBe('function')
    expect(typeof ctx[Context.services].mixin).toBe('function')
    for (const name of ['reflect', 'registry', 'accessor', 'mixin']) {
      expect(name in ctx[Context.services].props).toBe(false)
    }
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

  it('keeps deprecated host getters and delegates working', async () => {
    const ctx = root()
    ctx.provide('probe', { value: 1 })
    await ctx.use({
      inject: ['probe'],
      apply(child) {
        const reflected = child.reflect
        const probe = reflected.get('probe') as { value?: unknown } | undefined
        expect(probe?.value).toBe(1)
        expect(reflected.ctx).toBe(child)
        expect(child.registry.ctx).toBe(child)
        const { accessor, mixin } = child
        accessor('compatAccessor', { get: () => 7 })
        expect(Reflect.get(child, 'compatAccessor')).toBe(7)
        mixin('logger', { warn: 'warn' })
        expect(typeof Reflect.get(child, 'warn')).toBe('function')
      },
    })
  })
})
