/** Provider preparation must finish before installation and join cancellation on unload. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { WslPreparation } from '../src/windows-host.ts'
import type { installCua } from '@deepseek-ai/dsh-cua'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { apply, Config } from '../src/index.ts'
import { GUIDANCE } from '../src/guidance.ts'

const native = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('../src/native-build.ts')['resolveNativeExecutable']>(),
  host: vi.fn<() => 'windows' | 'wsl'>(() => 'windows'),
  wsl: vi.fn<(spec: WslPreparation) => Promise<{ architecture: 'arm64'; cacheDirectory: string }>>(),
  retain: vi.fn<(path: string, cache: string, signal: AbortSignal) => Promise<string>>(),
  architecture: vi.fn(() => process.arch),
  appCastPath: vi.fn<(packageRoot: string, architecture: 'arm64' | 'x64') => string>((packageRoot, architecture) =>
    join(packageRoot, 'native', 'bin', `win-${architecture}`, 'dsh-app-cast-helper.exe')),
  install: vi.fn<typeof installCua>(), connect: vi.fn(), dispose: vi.fn(), construct: vi.fn(),
}))
vi.mock('../src/windows-host.ts', () => ({ windowsHost: native.host, prepareWsl: native.wsl, retainWslHelper: native.retain }))
vi.mock('../src/native-build.ts', async original => ({
  ...await original<typeof import('../src/native-build.ts')>(),
  resolveNativeExecutable: native.prepare, nativeHostArchitecture: native.architecture,
  appCastExecutablePath: native.appCastPath,
}))
vi.mock('@deepseek-ai/dsh-cua', async original => ({
  ...await original<typeof import('@deepseek-ai/dsh-cua')>(), installCua: native.install,
}))
vi.mock('../src/native-runtime.ts', () => ({ WindowsNativeRuntime: class {
  constructor(...args: unknown[]) { native.construct(...args) }
  connect = native.connect
  dispose = native.dispose
} }))
beforeEach(() => { vi.clearAllMocks(); native.host.mockReturnValue('windows'); native.prepare.mockResolvedValue(resolve('prepared-helper')); native.dispose.mockResolvedValue(undefined) })
function owner() { const ctx = new Context(); onTestFinished(() => ctx.fiber.dispose()); return ctx }

it('rejects relative overrides before installing a native provider', async () => {
  await expect(apply(owner(), Config({ helperPath: 'relative.exe' }))).rejects.toThrow('must be absolute')
  expect(native.install).not.toHaveBeenCalled()
})
it('provides the Host runtime cleanup to CUA when using an absolute helper override', async () => {
  const ctx = owner(), config = Config({ helperPath: resolve('fixture.exe'), pollIntervalMs: 13, maxDiffNotifications: 7, activationWaitMs: 350 })
  await apply(ctx, config)
  expect(native.prepare).not.toHaveBeenCalled()
  expect(native.construct).toHaveBeenCalledWith(ctx, 13, 'pipe')
  const backend = native.install.mock.calls[0]![2]
  expect(backend.helperPath).toBe(config.helperPath)
  expect(native.architecture).not.toHaveBeenCalled()
  expect(backend.getGuidance('raw', false)).toBe(GUIDANCE)
  expect(backend.getGuidance('standalone', false)).toBe(GUIDANCE)
  expect(backend.permissionParameters('requestPermission', 'accessibility', 'en')).toEqual({ permission: 'accessibility' })
  expect(backend.capabilities).toMatchObject({ platform: 'windows', appLevelAccessibility: false, keyboard: ['window'] })
  expect(backend.capabilities.methods).toContain('getActionSchema')
  expect(backend.capabilities.methods).toContain('sendKeyEvent')
  expect(backend.capabilities.methods).toContain('toggleMouse')
  expect(backend.capabilities.methods).toContain('findApps')
  expect(backend.capabilities.methods).toContain('launchApp')
  expect(backend.heldInputState).toBe(true)
  for (const kind of ['raw', 'standalone'] as const) {
    expect(backend.getGuidance(kind, false)).not.toMatch(/useSystemInput|SendInput/)
    expect(backend.getGuidance(kind, true)).toContain('With useSystemInput: true, moveBy passes [dx, dy] directly to SendInput.')
  }
  const channel = { marker: 'native stream' }
  native.connect.mockReturnValue(channel)
  const options = { ...Config({}), helperPath: backend.helperPath, cwd: process.cwd() }
  expect(backend.createChannel(ctx, options)).toBe(channel)
  expect(native.connect).toHaveBeenCalledWith({ ...options, maxDiffNotifications: 7, activationWaitMs: 350 })
  await backend.disposeNative?.()
  expect(native.dispose).toHaveBeenCalledOnce()
})
it('resolves the selected helper before installation without a compiler or subprocess provider', async () => {
  const ctx = owner(), prepared = Promise.withResolvers<string>()
  native.prepare.mockReturnValueOnce(prepared.promise)
  const config = Config({ buildTimeoutMs: 90_000, graceMs: 250 })
  const pending = apply(ctx, config)
  expect(config.buildTimeoutMs).toBe(90_000)
  expect(Object.keys(native.prepare.mock.calls[0]![0]).sort()).toEqual(['architecture', 'logger', 'packageRoot'])
  expect(native.install).not.toHaveBeenCalled()
  expect(native.appCastPath).not.toHaveBeenCalled()
  prepared.resolve(resolve('compiled.exe'))
  await pending
  expect(native.install.mock.calls[0]![2].helperPath).toBe(resolve('compiled.exe'))
})
it.each(['windows', 'wsl'] as const)('does not stage an executable or install a provider after a skipped %s build', async (host) => {
  native.host.mockReturnValue(host)
  native.wsl.mockResolvedValue({ architecture: 'arm64', cacheDirectory: '/mnt/c/cache' })
  native.prepare.mockResolvedValueOnce(undefined)
  await apply(owner(), Config({}))
  expect(native.appCastPath).not.toHaveBeenCalled()
  expect(native.retain).not.toHaveBeenCalled()
  expect(native.construct).not.toHaveBeenCalled()
  expect(native.install).not.toHaveBeenCalled()
})
it('reports a missing helper without installing tool registrations', async () => {
  native.prepare.mockRejectedValueOnce(new Error('helper unavailable'))
  const ctx = owner()
  await expect(apply(ctx, Config({}))).rejects.toThrow('helper unavailable')
  await ctx.fiber.dispose()
  expect(native.install).not.toHaveBeenCalled()
})
it('joins canceled WSL staging and rejects its late success', async () => {
  const ctx = owner(), prepared = Promise.withResolvers<string>()
  const entered = Promise.withResolvers<AbortSignal>()
  native.host.mockReturnValue('wsl')
  native.wsl.mockResolvedValue({ architecture: 'arm64', cacheDirectory: '/mnt/c/cache' })
  native.retain.mockImplementationOnce((_path, _cache, signal) => { entered.resolve(signal); return prepared.promise })
  onTestFinished(() => { prepared.resolve(resolve('late.exe')) })
  const starting = apply(ctx, Config({ helperPath: resolve('override.exe') }))
  const rejected = expect(starting).rejects.toThrow()
  const signal = await entered.promise
  expect(native.prepare).not.toHaveBeenCalled()
  const aborted = new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  let closed = false
  const closing = ctx.fiber.dispose().then(() => { closed = true })
  await aborted
  expect(closed).toBe(false)
  prepared.resolve(resolve('late.exe'))
  await Promise.all([rejected, closing])
  expect(native.construct).not.toHaveBeenCalled()
  expect(native.install).not.toHaveBeenCalled()
})

it('prepares the Windows architecture and stdio transport for WSL', async () => {
  native.host.mockReturnValue('wsl')
  native.wsl.mockResolvedValue({ architecture: 'arm64', cacheDirectory: '/mnt/c/cache' })
  native.retain.mockResolvedValue('/mnt/c/cache/helper.exe')
  const ctx = owner()
  await apply(ctx, Config({}))
  expect(native.prepare.mock.calls[0]![0].architecture).toBe('arm64')
  expect(native.architecture).not.toHaveBeenCalled()
  expect(native.appCastPath).not.toHaveBeenCalled()
  expect(native.construct).toHaveBeenCalledWith(ctx, 25, 'stdio')
  expect(native.install.mock.calls[0]![2].helperPath).toBe('/mnt/c/cache/helper.exe')
})

it.each([
  { override: false, bundled: true },
  { override: true, bundled: true },
  { override: true, bundled: false },
])('discovers the capture helper with CUA override=$override and bundled=$bundled', async ({ override, bundled }) => {
  const root = mkdtempSync(join(tmpdir(), 'cua-win-cast-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const capture = join(root, 'dsh-app-cast-helper.exe')
  if (bundled) writeFileSync(capture, 'helper')
  native.appCastPath.mockReturnValueOnce(capture)
  const ctx = owner()
  const custom = { helperPath: resolve('custom-cua.exe') }
  await apply(ctx, Config(override ? custom : {}))
  expect(ctx.get('cuaAppCastHelperPath')).toBe(bundled ? capture : undefined)
  expect(native.appCastPath).toHaveBeenCalledWith(resolve(import.meta.dirname, '..'), process.arch)
  expect(native.install.mock.calls[0]![2].helperPath).toBe(override ? custom.helperPath : resolve('prepared-helper'))
  await ctx.fiber.dispose()
  expect(ctx.get('cuaAppCastHelperPath')).toBeUndefined()
})

it('skips capture discovery on an unsupported architecture without rejecting a CUA override', async () => {
  const arch = Object.getOwnPropertyDescriptor(process, 'arch')!
  const ctx = owner(), helperPath = resolve('custom-cua.exe')
  try {
    Object.defineProperty(process, 'arch', { ...arch, value: 'ia32' })
    await apply(ctx, Config({ helperPath }))
  } finally { Object.defineProperty(process, 'arch', arch) }
  expect(native.appCastPath).not.toHaveBeenCalled()
  expect(native.install.mock.calls[0]![2].helperPath).toBe(helperPath)
})

it('does not compile or register CUA when WSL interoperation fails', async () => {
  native.host.mockReturnValue('wsl')
  native.wsl.mockRejectedValue(new Error('Windows interoperation unavailable'))
  await expect(apply(owner(), Config({}))).rejects.toThrow('interoperation unavailable')
  expect(native.prepare).not.toHaveBeenCalled()
  expect(native.install).not.toHaveBeenCalled()
})
