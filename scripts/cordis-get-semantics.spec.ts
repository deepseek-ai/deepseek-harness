/** ctx.get() follows property-access visibility (cordiverse/cordis#428). */
import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

const tick = () => new Promise<void>(resolve => setTimeout(resolve))

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    getSemanticsReader: GetSemanticsReader
    getSemanticsFoo: { value: number }
  }
}

class GetSemanticsReader extends Service {
  constructor(ctx: Context) {
    super(ctx, 'getSemanticsReader')
  }

  read() {
    return this.ctx.get('getSemanticsFoo')
  }
}

describe('ctx.get() visibility', () => {
  it('exposes a loading provider to its own fiber and descendants', async () => {
    const ctx = root()
    const release = Promise.withResolvers<undefined>()
    const seen: unknown[] = []
    const provider = ctx.plugin({
      apply(child: Context) {
        child.provide('getSemanticsFoo', { value: 1 })
        seen.push(child.get('getSemanticsFoo'))
        child.plugin((grandchild: Context) => {
          seen.push(grandchild.get('getSemanticsFoo'))
        })
        return release.promise
      },
    })
    await tick()
    expect(provider.state).toBe(FiberState.LOADING)
    expect(seen).toEqual([{ value: 1 }, { value: 1 }])
    expect(ctx.get('getSemanticsFoo')).toBeUndefined()
    release.resolve(undefined)
    await tick()
    expect(ctx.get('getSemanticsFoo')).toEqual({ value: 1 })
  })

  it('exposes an unloading provider to its dependents', async () => {
    const ctx = root()
    const seen: unknown[] = []
    const provider = ctx.plugin((child: Context) => {
      child.provide('getSemanticsFoo', { value: 1 })
    })
    await tick()
    const dependent = ctx.inject(['getSemanticsFoo'], (child) => {
      child.effect(() => () => {
        seen.push(provider.state, child.getSemanticsFoo, child.get('getSemanticsFoo'))
      })
    })
    await tick()
    await provider.dispose()
    expect(seen).toEqual([FiberState.UNLOADING, { value: 1 }, { value: 1 }])
    await dependent.dispose()
    await tick()
  })

  it('resolves the exemption at the def site of a service method', async () => {
    const ctx = root()
    ctx.plugin(GetSemanticsReader)
    await tick()
    const seen: unknown[] = []
    const release = Promise.withResolvers<undefined>()
    const provider = ctx.inject(['getSemanticsReader'], async (child) => {
      child.provide('getSemanticsFoo', { value: 1 })
      seen.push(child.getSemanticsReader.read())
      await release.promise
    })
    await tick()
    expect(provider.state).toBe(FiberState.LOADING)
    expect(seen).toEqual([undefined])
    release.resolve(undefined)
    await tick()
  })
})
