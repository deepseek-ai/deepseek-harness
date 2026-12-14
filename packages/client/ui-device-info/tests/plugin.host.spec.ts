/** Host entry registers the client plugin without exposing any Host device collection. */
import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as hostEntry from '../src/index.ts'

it('does not provide a Host deviceInfo service when loaded on the Host', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(hostEntry)
  expect(Reflect.get(ctx, 'deviceInfo')).toBeUndefined()
})

it('does not expose a standalone browser package entry', () => {
  const { resolve } = createRequire(import.meta.url)
  expect(() => resolve('@deepseek-ai/dsh-client-ui-device-info/browser'))
    .toThrow(expect.objectContaining({ code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }))
})
