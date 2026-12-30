/** Plugin mounting through `ctx.use()` and the deprecated `ctx.plugin()` alias (vendor U9, cordiverse/cordis#307). */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'

function root() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return ctx
}

describe('Cordis plugin mounting', () => {
  it('mounts a plugin through ctx.use and ctx[Context.components].use', async () => {
    const ctx = root()
    const calls: string[] = []

    const fiber = ctx.use(() => { calls.push('use') })
    await fiber
    await ctx[Context.components].use(() => { calls.push('registry.use') })

    expect(calls).toEqual(['use', 'registry.use'])
  })

  it('keeps ctx.plugin and ctx[Context.components].plugin as deprecated aliases', async () => {
    const ctx = root()
    const calls: string[] = []

    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility alias.
    const fiber = ctx.plugin(() => { calls.push('plugin') })
    await fiber
    // oxlint-disable-next-line typescript/no-deprecated -- pins the compatibility alias.
    await ctx[Context.components].plugin(() => { calls.push('registry.plugin') })

    expect(calls).toEqual(['plugin', 'registry.plugin'])
  })
})
