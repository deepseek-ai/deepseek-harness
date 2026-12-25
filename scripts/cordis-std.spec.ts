/** Regression tests for the Cordis `std` namespace and `std:timer` service (U5). */
import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'

class Foo extends Service {
  constructor(ctx: Context) {
    super(ctx, 'std:foo')
  }

  hello(): string {
    return 'foo'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    'std:foo': Foo
    'std:bar': number
    'std:receiver': (this: unknown) => unknown
  }
}

describe('Cordis std namespace (U5)', () => {
  it('exposes std:timer and requires std:timer injection for its helpers', async () => {
    const root = new Context()
    await root.plugin(Timer)
    expect(root.std.timer).toBeInstanceOf(Timer)
    expect(root.get('timer')).toBeUndefined()
    await root.inject(['std:timer'], (ctx) => {
      expect(ctx.std.timer).toBeInstanceOf(Timer)
      expect(ctx.timeout).toBeTypeOf('function')
      ctx.timeout(() => {}, 1000)()
    })
    await root.plugin((ctx) => {
      expect(() => ctx.timeout).toThrow('cannot get property "std:timer" without inject')
    })
  })

  it('exposes std services through ctx.std with the same inject checks', async () => {
    const root = new Context()
    await root.plugin(Foo)
    expect(root.std.foo).toBeInstanceOf(Foo)
    await root.inject(['std:foo'], (ctx) => {
      expect(ctx.std.foo.hello()).toBe('foo')
      expect('foo' in ctx.std).toBe(true)
    })
    await root.plugin((ctx) => {
      expect(() => ctx.std.foo).toThrow('cannot get property "std:foo" without inject')
      expect(() => (ctx.std as { qux?: unknown }).qux).toThrow('cannot get property "std:qux" without inject')
      expect('qux' in ctx.std).toBe(false)
    })
  })

  it('keeps namespace views per accessing context and forwards function receivers', () => {
    const root = new Context()
    const left = root.isolate('std:bar')
    const right = root.isolate('std:bar')
    left.provide('std:bar', 1)
    right.provide('std:bar', 2)
    expect(left.std.bar).toBe(1)
    expect(right.std.bar).toBe(2)

    function receiver(this: unknown) {
      return this
    }
    root.provide('std:receiver', receiver)
    const std = root.std
    expect(std.receiver).toBe(receiver)
    expect(std.receiver()).toBe(std)
    expect(root['std:receiver']()).toBe(root)
  })

  it('routes namespace access through the service def site', async () => {
    class Baz extends Service {
      static inject = ['std:foo']

      constructor(ctx: Context) {
        super(ctx, 'baz')
      }

      probe(): string {
        return this.ctx.std.foo.hello()
      }
    }

    class Qux extends Service {
      constructor(ctx: Context) {
        super(ctx, 'qux')
      }

      probe(): string {
        return this.ctx.std.foo.hello()
      }
    }

    const root = new Context()
    await root.plugin(Foo)
    await root.plugin(Baz)
    await root.plugin(Qux)
    await root.inject(['baz', 'qux'], (ctx) => {
      const view = ctx as Context & { baz: Baz; qux: Qux }
      expect(view.baz.probe()).toBe('foo')
      expect(() => view.qux.probe()).toThrow('cannot get property "std:foo" without inject')
    })
  })
})
