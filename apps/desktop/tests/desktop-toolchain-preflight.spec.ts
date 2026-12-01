import { afterEach, expect, it, vi } from 'vitest'
import { probeDesktopToolchain } from '../scripts/desktop-toolchain-preflight.ts'

const { probeDotnet, execute } = vi.hoisted(() => {
  const probeDotnet = vi.fn(async () => ({ stdout: '10.0.404\r\n' }))
  const execute = vi.fn(async (tool: string) => tool === 'dotnet' ? probeDotnet() : { stdout: 'probe.txt\n' })
  return { probeDotnet, execute }
})
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) }
})

afterEach(() => { vi.clearAllMocks() })

const tools = { PATH: 'fixture-path', 'ProgramFiles(x86)': 'fixture-vs' }

it('probes the .NET SDK on the Windows packaging PATH without signing credentials', async () => {
  expect(await probeDesktopToolchain('win32', { ...tools, DSH_DESKTOP_WINDOWS_TOKEN_PIN: 'fixture-pin' })).toEqual([])
  expect(execute).toHaveBeenCalledWith('dotnet', ['--version'], { env: tools, windowsHide: true, timeout: 60_000 })
})

it('accepts a newer SDK major version, including previews', async () => {
  probeDotnet.mockResolvedValueOnce({ stdout: '11.0.100-preview.1\n' })
  expect(await probeDesktopToolchain('win32', tools)).toEqual([])
})

it.each(['8.0.408', '10.not-a-version', ''])('rejects an old or unparseable SDK version: %j', async (version) => {
  probeDotnet.mockResolvedValueOnce({ stdout: `${version}\n` })
  expect(await probeDesktopToolchain('win32', tools)).toEqual([{
    tool: 'dotnet', detail: 'Publishing the Windows Computer Use helper requires .NET SDK 10 or later on PATH: '
      + `dotnet --version returned ${JSON.stringify(version)}`,
  }])
})

it.each([
  Object.assign(new Error('spawn dotnet ENOENT'), { code: 'ENOENT' }),
  Object.assign(new Error('Command failed: dotnet --version\nNo SDKs were found'), { code: 1 }),
])('reports the SDK requirement and dotnet failure: $message', async (error) => {
  probeDotnet.mockRejectedValueOnce(error)
  expect(await probeDesktopToolchain('win32', tools)).toEqual([{
    tool: 'dotnet', detail: `Publishing the Windows Computer Use helper requires .NET SDK 10 or later on PATH: ${error.message}`,
  }])
})

it('does not probe dotnet for macOS', async () => {
  expect(await probeDesktopToolchain('darwin', tools)).toEqual([])
  expect(probeDotnet).not.toHaveBeenCalled()
})
