/** The Host entry declares the browser code viewer limits as synced Config and serves nothing itself. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as host from '../src/index.ts'
import { DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH } from '../src/types.ts'

it('resolves maxDiffHighlightLength to the shared default, accepts zero, and rejects negative or unsafe integers', () => {
  expect(DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH).toBe(30_000)
  expect(host.Config({}).maxDiffHighlightLength.get()).toBe(30_000)
  expect(host.Config({ maxDiffHighlightLength: 0 }).maxDiffHighlightLength.get()).toBe(0)
  expect(host.Config({ maxDiffHighlightLength: 5_000 }).maxDiffHighlightLength.get()).toBe(5_000)
  expect(() => host.Config({ maxDiffHighlightLength: -1 })).toThrow()
  expect(() => host.Config({ maxDiffHighlightLength: Number.MAX_SAFE_INTEGER + 1 })).toThrow()
})

it('activates without Host behavior', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const fiber = ctx.plugin(host, {})
  await fiber.await()
  await fiber.dispose()
})
