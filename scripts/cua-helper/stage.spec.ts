/** The pack CLI selects the producer identity and the provider destination before copying files. */
import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { cuaHelperSourceDigest } from './build-inputs.ts'
import { stageCuaHelperPayload } from './payload.ts'
import { stageCuaHelperPayloadWindows } from './payload-windows.ts'

vi.mock('./payload.ts', () => ({ stageCuaHelperPayload: vi.fn() }))
vi.mock('./payload-windows.ts', () => ({ stageCuaHelperPayloadWindows: vi.fn() }))
vi.mock('./build-inputs.ts', () => ({ cuaHelperSourceDigest: vi.fn(() => 'digest') }))

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks() })

async function stage(args: string[], key?: string): Promise<void> {
  vi.resetModules()
  vi.stubEnv('CUA_EXPECTED_BUILD_KEY', key)
  const saved = process.argv
  try {
    process.argv = [process.execPath, resolve('scripts/cua-helper/stage.ts'), ...args]
    await import('./stage.ts')
  } finally { process.argv = saved }
}

const key = 'a'.repeat(64)
it.each([false, true])('stages macOS with its checkout source digest (explicit platform: %s)', async (explicit) => {
  await stage(['--from', 'payload', ...(explicit ? ['--platform', 'macos'] : [])], explicit ? key : undefined)
  expect(cuaHelperSourceDigest).toHaveBeenCalledExactlyOnceWith(resolve('.'))
  expect(stageCuaHelperPayload).toHaveBeenCalledExactlyOnceWith(resolve('payload'), resolve('packages/experimental/cua-macos'), {
    sourceDigest: 'digest', ...(explicit ? { buildKey: key } : {}),
  })
})

it('stages Windows with the selected build key and no macOS source lookup', async () => {
  await stage(['--from', 'payload', '--platform', 'windows'], key)
  expect(stageCuaHelperPayloadWindows).toHaveBeenCalledExactlyOnceWith(resolve('payload'), resolve('packages/experimental/cua-windows'), {
    buildKey: key,
  })
  expect(cuaHelperSourceDigest).not.toHaveBeenCalled()
})

it.each([[], ['--from', 'payload', '--platform', 'linux']])('rejects a missing root or unsupported platform', async (...args) => {
  await expect(stage(args)).rejects.toThrow('Usage:')
})
it.each([undefined, '', key.toUpperCase(), 'abc'])('rejects an invalid Windows build key: %s', async (invalid) => {
  await expect(stage(['--from', 'payload', '--platform', 'windows'], invalid)).rejects.toThrow('CUA_EXPECTED_BUILD_KEY')
  expect(stageCuaHelperPayloadWindows).not.toHaveBeenCalled()
})
