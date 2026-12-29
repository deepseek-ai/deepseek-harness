/** The packaged conversation smoke runs as plain Node from the Desktop workspace. */
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'

it('declares and resolves Playwright from the packaged chat entry point', () => {
  const require = createRequire(new URL('./packaged-chat/smoke.mjs', import.meta.url))
  const manifest = require('../../package.json') as { devDependencies: Record<string, string> }
  expect(manifest.devDependencies.playwright).toBeTruthy()
  expect(require.resolve('playwright')).toBeTruthy()
})
