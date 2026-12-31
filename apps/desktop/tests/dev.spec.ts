import { execFileSync, spawn } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareDevelopmentApp } from '../scripts/development-app.ts'
import { prepareDevelopmentProject } from '../scripts/development-project.ts'
import { nativeBuildEnvironment } from '../scripts/native-package-builds.mjs'

const state = vi.hoisted(() => ({ nativeStatus: 0, helperStatus: 0 }))

vi.mock('node:child_process', async (importOriginal) => {
  const { EventEmitter } = await import('node:events')
  return {
    ...await importOriginal<typeof import('node:child_process')>(),
    execFileSync: vi.fn(() => '24.17.0 x64\n'),
    spawn: vi.fn((_command: string, args: readonly string[]) => {
      const child = new EventEmitter()
      let status = 0
      if (args.includes('build:native')) status = state.nativeStatus
      else if (args.some(arg => arg.endsWith('build.mjs'))) status = state.helperStatus
      queueMicrotask(() => child.emit('exit', status, null))
      return child
    }),
  }
})
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: vi.fn(() => true),
  readFileSync: vi.fn(() => JSON.stringify({ version: '1.0.0' })),
}))
vi.mock('node:module', () => ({ createRequire: () => () => 'fixture-electron' }))
vi.mock('../scripts/development-app.ts', () => ({ prepareDevelopmentApp: vi.fn(() => 'fixture-macos-launcher') }))
// Staging copies and patches the real distribution; the patched-runtime contract has its own suite.
vi.mock('../scripts/development-electron.ts', () => ({ prepareDevelopmentElectron: vi.fn(() => 'fixture-patched-electron') }))
vi.mock('../scripts/development-project.ts', () => ({ prepareDevelopmentProject: vi.fn() }))
vi.mock('../scripts/prepare-primary-runtime.ts', () => ({ preparePrimaryRuntime: vi.fn(async () => {}) }))
vi.mock('../scripts/native-package-builds.mjs', () => ({ nativeBuildEnvironment: vi.fn(() => ({ VSCMD_ARG_TGT_ARCH: 'x64' })) }))

const helperBuild = [expect.stringMatching(/packages[\\/]computer-use[\\/]app-cast[\\/]native[\\/]build\.mjs$/u), '--arch', 'x64']

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); state.nativeStatus = 0; state.helperStatus = 0 })

async function develop(platform: 'darwin' | 'win32', skipBuild = false, expectedError?: string) {
  const host = process
  const argv = host.argv
  // Node's parseArgs reads the native process object, not the stubbed global.
  host.argv = ['node', 'dev.ts', ...(skipBuild ? ['--skip-build'] : [])]
  vi.stubGlobal('process', {
    ...host, platform, arch: 'x64', exitCode: undefined,
    env: { ...process.env, npm_execpath: 'fixture-pnpm.cjs' },
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    vi.resetModules()
    await import('../scripts/dev.ts')
    if (expectedError === undefined) {
      expect(error).not.toHaveBeenCalled()
      expect(process.exitCode).toBeUndefined()
    } else {
      expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(expectedError))
      expect(process.exitCode).toBe(1)
    }
    return { calls: vi.mocked(spawn).mock.calls, warnings: [...warning.mock.calls] }
  } finally {
    vi.unstubAllGlobals()
    host.argv = argv
    log.mockRestore(); warning.mockRestore(); error.mockRestore()
  }
}

it.each(['darwin', 'win32'] as const)('builds the native addons before launching the %s development runtime', async (platform) => {
  const { calls } = await develop(platform)
  expect(calls.slice(0, -1).map(call => call[1])).toEqual([
    ['fixture-pnpm.cjs', 'run', 'build:artifacts'],
    ['fixture-pnpm.cjs', 'run', 'build'],
    ['fixture-pnpm.cjs', 'run', 'build:native'],
    // macOS takes the capture helper from the Computer Use helper application, which builds its own copy.
    ...(platform === 'win32' ? [helperBuild] : []),
  ])
  if (platform === 'win32') {
    expect(nativeBuildEnvironment).toHaveBeenCalledExactlyOnceWith('x64')
    expect(calls.at(-2)![2]).toMatchObject({ env: { VSCMD_ARG_TGT_ARCH: 'x64' } })
  } else {
    expect(nativeBuildEnvironment).not.toHaveBeenCalled()
  }
  expect(calls.at(-1)![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-patched-electron')
  expect(prepareDevelopmentApp).toHaveBeenCalledTimes(platform === 'darwin' ? 1 : 0)
})

it('uses the installed arm64 Electron when the macOS launcher runs under Rosetta', async () => {
  vi.mocked(execFileSync).mockReturnValueOnce('24.22.3 arm64\n')
  await develop('darwin', true)
  expect(vi.mocked(execFileSync).mock.calls.map(call => call.slice(0, 2)))
    .toEqual([['fixture-electron', ['-p', expect.stringContaining('process.arch')]]])
  expect(vi.mocked(prepareDevelopmentProject).mock.calls[0]?.[0].release.nodeVersion).toBe('24.22.3')
  expect(prepareDevelopmentApp).toHaveBeenCalledWith(expect.objectContaining({ electron: 'fixture-electron', arch: 'arm64' }))
})

it('stops before preparing or launching a bundle when Electron omits its architecture', async () => {
  vi.mocked(execFileSync).mockReturnValueOnce('24.22.3\n')
  const { calls } = await develop('darwin', true, 'cannot determine the Node version and architecture')
  expect(prepareDevelopmentApp).not.toHaveBeenCalled()
  expect(calls).toHaveLength(0)
})

it('keeps stock focus routing for Windows arm64 Electron launched by x64 Node', async () => {
  vi.mocked(execFileSync).mockReturnValueOnce('24.22.3 arm64\r\n')
  const { calls, warnings } = await develop('win32', true)
  expect(warnings).toEqual([[expect.stringContaining('no focus patch for win32/arm64')]])
  expect(calls[0]![0]).toBe('fixture-electron')
})

it.each(['darwin', 'win32'] as const)('keeps --skip-build from compiling native addons on %s', async (platform) => {
  const { calls } = await develop(platform, true)
  expect(calls).toHaveLength(1)
  expect(calls[0]![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-patched-electron')
})

it.each(['darwin', 'win32'] as const)('reports a native build failure and still launches development on %s', async (platform) => {
  state.nativeStatus = 1
  const { calls, warnings } = await develop(platform)
  expect(warnings).toHaveLength(1)
  expect(warnings[0]![0]).toContain('build:native exited with 1')
  expect(calls.at(-1)![0]).toBe(platform === 'darwin' ? 'fixture-macos-launcher' : 'fixture-patched-electron')
})

it.each([
  ['its build fails', () => { state.helperStatus = 2 }, 'build.mjs --arch x64 exited with 2'],
  ['the MSVC tools are missing', () => { vi.mocked(nativeBuildEnvironment).mockImplementationOnce(() => { throw new Error('needs Visual Studio C++ build tools') }) },
    'needs Visual Studio C++ build tools'],
] as const)('reports a capture helper that is not built when %s and still launches development on Windows', async (_name, arrange, reason) => {
  arrange()
  const { calls, warnings } = await develop('win32')
  expect(warnings).toHaveLength(1)
  expect(warnings[0]![0]).toContain('application capture helper not built')
  expect(warnings[0]![0]).toContain(reason)
  expect(calls.at(-1)![0]).toBe('fixture-patched-electron')
})
