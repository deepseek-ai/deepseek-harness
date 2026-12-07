/** Host entry registers the client plugin without exposing any Host device collection. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as hostEntry from '../src/index.ts'

it('does not provide a Host deviceInfo service when loaded on the Host', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(hostEntry)
  expect(Reflect.get(ctx, 'deviceInfo')).toBeUndefined()
})
