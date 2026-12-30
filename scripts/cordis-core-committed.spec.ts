/** Service declarations belong to the current execution (cordiverse/cordis#466). */
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'

declare module '@deepseek-ai/cordis' {
  interface Context {
    committedValue: number
  }
}

it('keeps the parent service visible during unload when the next inject adds it', async () => {
  const root = new Context()
  onTestFinished(() => root.fiber.dispose())
  root.provide('committedValue', 42)
  const values: number[] = []
  let fiber!: Fiber
  await root.inject(['committedValue'], (parent) => {
    fiber = parent.use((ctx: Context) => {
      values.push(ctx.committedValue)
      return () => { values.push(ctx.committedValue) }
    })
  })
  await fiber

  // This Core has no replace(); stage its declaration change before teardown.
  fiber.inject.committedValue = null
  await fiber.dispose()
  expect(values).toEqual([42, 42])
})
