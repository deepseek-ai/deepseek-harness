/**
 * Regression tests for U5 (colon-separated associated services from
 * cordiverse/cordis#383) and P19 (silent `.` -> `:` service-key compatibility
 * across Core and Loader).
 */
import { describe, expect, it, vi } from 'vitest'
import { Context, getTraceable, Service, symbols } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'

interface FooIntercept {
  tag?: string
}

class Foo extends Service {
  qux = 0
  bar!: number | FooBar
  writable!: number
  legacy!: number
  baz!: () => Foo

  constructor(ctx: Context) {
    super(ctx, 'foo')
  }
}

class FooBar extends Service<FooIntercept> {
  constructor(ctx: Context, name = 'foo:bar') {
    super(ctx, name)
  }

  hello(): string {
    return 'bar'
  }

  meta(): FooIntercept {
    return this[Service.resolveIntercept]()
  }
}

interface SessionWithMixins {
  answer: () => number
  legacyAnswer: () => string
}

interface ProbeService {
  probe: () => string
}

interface AssocContext extends Context {
  foo: Foo
  baz: ProbeService
  qux: ProbeService
  session: SessionWithMixins
  'foo:bar': number | FooBar
  'foo.bar': number | FooBar
  'foo:qux': number
  'foo:legacy': number
}

function asAssoc(ctx: Context): AssocContext {
  return ctx as AssocContext
}

describe('Cordis associated services (U5 + P19)', () => {
  it('resolves colon-separated associated services on get, set, and def site', async () => {
    const root = new Context()
    root.provide('foo:bar', 3)
    root.provide('foo:baz', function (this: Foo) { return this })
    await root.plugin(Foo)

    const rootView = asAssoc(root)
    expect(rootView.foo).toBeInstanceOf(Foo)
    rootView.foo.qux = 2
    expect(rootView.foo.qux).toBe(2)
    expect(rootView.foo.bar).toBe(3)
    expect(rootView['foo:bar']).toBe(3)
    expect(rootView.foo.baz()).toBeInstanceOf(Foo)

    await root.inject(['foo', 'foo:bar'], (ctx) => {
      const view = asAssoc(ctx)
      expect(view.foo.bar).toBe(3)
      expect(view['foo:bar']).toBe(3)
      expect(() => view['foo:qux']).toThrow('cannot get property "foo:qux" without inject')
    })

    // Set trap routes associated writes through `foo:writable`.
    await root.inject(['foo'], (ctx) => {
      ctx.provide('foo:writable', 10)
      const view = asAssoc(ctx)
      view.foo.writable = 42
      expect(view.foo.writable).toBe(42)
    })
    expect(root.get('foo:writable')).toBe(42)
  })

  it('governs associated service access by the def site rather than the caller', async () => {
    class Baz extends Service {
      static inject = ['foo', 'foo:bar']
      constructor(ctx: Context) { super(ctx, 'baz') }
      probe(): string { return (asAssoc(this.ctx).foo.bar as FooBar).hello() }
    }

    class Qux extends Service {
      static inject = ['foo']
      constructor(ctx: Context) { super(ctx, 'qux') }
      probe(): string { return (asAssoc(this.ctx).foo.bar as FooBar).hello() }
    }

    const root = new Context()
    await root.plugin(Foo)
    await root.plugin(FooBar)
    await root.plugin(Baz)
    await root.plugin(Qux)

    const rootView = asAssoc(root)
    expect(rootView.baz.probe()).toBe('bar')
    expect(() => rootView.qux.probe()).toThrow('cannot get property "foo:bar" without inject')
    await root.inject(['baz', 'qux'], (ctx) => {
      const view = asAssoc(ctx)
      expect(view.baz.probe()).toBe('bar')
      expect(() => view.qux.probe()).toThrow('cannot get property "foo:bar" without inject')
    })
  })

  it('supports mixin targets using colon-separated associated names', async () => {
    class SessionHost extends Service {
      constructor(ctx: Context) { super(ctx, 'session') }
    }
    class Bar extends Service {
      constructor(ctx: Context) {
        super(ctx, 'bar')
        ctx.mixin('bar', { answer: 'session:answer' })
      }
      answer(): number { return 42 }
    }

    const root = new Context()
    await root.plugin(SessionHost)
    await root.plugin(Bar)

    await root.inject(['session', 'bar'], (ctx) => {
      expect(asAssoc(ctx).session.answer()).toBe(42)
    })
  })

  it('silently normalizes legacy dot-separated service keys across Core APIs (P19)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const logged: unknown[] = []
    const root = new Context()
    root.logger.exporter({
      levels: { default: 3 },
      export: (message) => { logged.push(message) },
    })

    try {
      await root.plugin(Foo)
      // New colon provider, legacy dot consumer.
      await root.plugin(FooBar)

      let observedFromDotInject = ''
      let observedMeta = ''
      await root.intercept('foo.bar', { tag: 'from-dot-intercept' }).inject(['foo', 'foo.bar'], (ctx) => {
        const view = asAssoc(ctx)
        const bar = view.foo.bar as FooBar
        observedFromDotInject = bar.hello()
        observedMeta = bar.meta().tag ?? ''
        expect(Reflect.get(view['foo.bar'] as object, symbols.original))
          .toBe(Reflect.get(view['foo:bar'] as object, symbols.original))
        expect(Reflect.get(ctx.get('foo.bar') as object, symbols.original))
          .toBe(Reflect.get(ctx.get('foo:bar') as object, symbols.original))
        expect('foo.bar' in ctx).toBe(true)
      })
      expect(observedFromDotInject).toBe('bar')
      expect(observedMeta).toBe('from-dot-intercept')

      // Legacy dot Service & provide, new colon consumer.
      const legacyScope = root.isolate('foo.bar')
      await legacyScope.plugin((ctx) => { new FooBar(ctx, 'foo.bar') })
      expect(Reflect.get(legacyScope.get('foo:bar') as object, symbols.original))
        .not.toBe(Reflect.get(root.get('foo:bar') as object, symbols.original))

      const mixedRoot = new Context()
      await mixedRoot.plugin(Foo)
      mixedRoot.provide('foo.legacy', 99)
      let observedFromColon = 0
      await mixedRoot.inject(['foo', 'foo:legacy'], (ctx) => {
        const view = asAssoc(ctx)
        observedFromColon = view.foo.legacy
        expect(view['foo:legacy']).toBe(99)
        expect(ctx.get('foo:legacy')).toBe(99)
      })
      expect(observedFromColon).toBe(99)

      // Legacy dot mixin target resolves through `ctx.session.legacyAnswer`.
      class LegacySession extends Service {
        constructor(ctx: Context) { super(ctx, 'session') }
      }
      class LegacyMixin extends Service {
        constructor(ctx: Context) {
          super(ctx, 'legacyMixin')
          ctx.mixin('legacyMixin', { answer: 'session.legacyAnswer' })
        }
        answer(): string { return 'ok' }
      }
      await mixedRoot.plugin(LegacySession)
      await mixedRoot.plugin(LegacyMixin)
      await mixedRoot.inject(['session', 'legacyMixin'], (ctx) => {
        expect(asAssoc(ctx).session.legacyAnswer()).toBe('ok')
      })

      expect(warnSpy).not.toHaveBeenCalled()
      expect(logged).toEqual([])
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('normalizes the composed key of a hand-written dotted tracker (P19)', async () => {
    // `Service` normalizes its name before building a tracker, so only a
    // hand-written tracker can still carry a dotted `associate`; the composed
    // `${associate}:${prop}` key must reach the `provide()`-normalized entry.
    const root = new Context()
    root.provide('foo.bar.baz', 42)
    let observed: number | undefined
    await root.inject(['foo:bar:baz'], (ctx) => {
      const tracked = { baz: 0 }
      Object.defineProperty(tracked, symbols.tracker, {
        value: { associate: 'foo.bar', property: 'ctx' },
      })
      observed = getTraceable(ctx, tracked).baz
    })
    expect(observed).toBe(42)
  })

  it('normalizes legacy dot keys in Loader entry inject, isolate, and intercept (P19)', async () => {
    const root = new Context()
    await root.plugin(Loader)

    const seen: { value?: number | undefined; meta?: string | undefined } = {}
    root.loader.builtins['provider'] = {
      name: 'provider',
      apply(ctx: Context) {
        new FooBar(ctx, 'foo:bar')
        ctx.provide('foo:num', 7)
      },
    }
    root.loader.builtins['consumer'] = {
      name: 'consumer',
      apply(ctx: Context) {
        const view = asAssoc(ctx)
        seen.value = ctx.get('foo:num') as number | undefined
        seen.meta = (view['foo:bar'] as FooBar).meta().tag
      },
    }

    await root.loader.create({
      name: 'cordis:provider',
      isolate: { 'foo.num': 'shared-realm', 'foo.bar': 'shared-realm' },
    })
    await root.loader.create({
      name: 'cordis:consumer',
      inject: ['foo.num', 'foo.bar'],
      isolate: { 'foo.num': 'shared-realm', 'foo.bar': 'shared-realm' },
      intercept: { 'foo.bar': { tag: 'loader-dot-intercept' } },
    })
    await root.loader.await()

    expect(seen).toEqual({ value: 7, meta: 'loader-dot-intercept' })
  })
})
