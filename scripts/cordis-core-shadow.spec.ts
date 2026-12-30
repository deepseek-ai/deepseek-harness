/** ctx.get() keeps the def site of the accessed service like a property read (cordiverse/cordis#452). */
import { Context, Service, symbols } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    shadowInner: ShadowInner
    shadowOuter: ShadowOuter
  }
}

class ShadowInner extends Service {
  constructor(ctx: Context) {
    super(ctx, 'shadowInner')
  }

  inspect() {
    return Reflect.get(this, symbols.caller) as Context
  }
}

class ShadowOuter extends Service {
  static inject = ['shadowInner']
  readonly origin: Context

  constructor(ctx: Context) {
    super(ctx, 'shadowOuter')
    this.origin = ctx
  }

  inspectThroughGet() {
    return this.ctx.get('shadowInner')?.inspect()
  }

  inspectThroughProperty() {
    return this.ctx.shadowInner.inspect()
  }
}

describe('Traceable caller', () => {
  it('traces ctx.get() and property reads with the same def site', async () => {
    const root = new Context()
    onTestFinished(() => root.fiber.dispose())
    await root.use(ShadowInner)
    await root.use(ShadowOuter)

    const outerOrigin = root.shadowOuter.origin
    let fromGet: Context | undefined
    let fromProperty: Context | undefined
    await root.inject(['shadowOuter'], (ctx) => {
      fromGet = ctx.shadowOuter.inspectThroughGet()
      fromProperty = ctx.shadowOuter.inspectThroughProperty()
    })
    expect(Object.is(fromGet, outerOrigin)).toBe(true)
    expect(Object.is(fromProperty, outerOrigin)).toBe(true)
  })
})
