/** Source selections are independent of Windows installation and packaging outputs. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { appCastExecutablePath, nativeExecutablePath, nativeHostArchitecture, resolveNativeExecutable, type NativeArchitecture } from '../src/native-build.ts'

async function fixture(source: boolean, architecture: NativeArchitecture = 'x64', asar = false) {
  const root = await mkdtemp(join(tmpdir(), 'cua-native-build-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const packageRoot = source ? join(root, 'packages', 'computer-use', 'cua-windows')
    : join(root, ...(asar ? ['app.asar'] : []), 'node_modules', '@deepseek-ai', 'dsh-cua-windows')
  const executable = nativeExecutablePath(packageRoot, architecture)
  const generation = 'c'.repeat(64)
  const prepared = join(packageRoot, 'native', '.build', 'prepared', architecture)
  const local = join(prepared, generation, 'dsh-cua-windows.exe')
  const otherArchitecture = nativeExecutablePath(packageRoot, architecture === 'x64' ? 'arm64' : 'x64')
  for (const path of [executable, local, otherArchitecture]) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'helper', { mode: 0o644 })
  }
  if (source) await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-root' }))
  const spec = { packageRoot, architecture, logger: { warn: vi.fn() } }
  return { executable, local, generation, selection: join(prepared, 'selection.json'), spec }
}

it.each(['x64', 'arm64'])('accepts the Windows %s runtime', (architecture) => {
  expect(nativeHostArchitecture('win32', architecture)).toBe(architecture)
})
it.each([['darwin', 'arm64'], ['linux', 'x64'], ['win32', 'ia32']])('rejects unsupported %s/%s runtimes', (platform, architecture) => {
  expect(() => nativeHostArchitecture(platform, architecture)).toThrow('requires Windows')
})

it.each(['x64', 'arm64'] as const)('uses only the selected local %s generation', async (architecture) => {
  const f = await fixture(true, architecture)
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow('pnpm run build:native-cua')
  for (const variant of ['dev', 'release']) {
    await writeFile(f.selection, JSON.stringify({ variant, generation: f.generation }))
    expect(await resolveNativeExecutable(f.spec)).toBe(f.local)
  }
  await rm(f.local)
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow('pnpm run build:native-cua')
})

it('does not use a previous or installed executable after an explicitly skipped build', async () => {
  const f = await fixture(true)
  await writeFile(f.selection, JSON.stringify({ variant: 'skipped' }))
  expect(await resolveNativeExecutable(f.spec)).toBeUndefined()
  expect(f.spec.logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('pnpm run build:native-cua'))
})

it.each(['x64', 'arm64'] as const)('uses only the installed-package path for %s', async (architecture) => {
  const f = await fixture(false, architecture)
  expect(await resolveNativeExecutable(f.spec)).toBe(f.executable)
  await rm(f.executable)
  await expect(resolveNativeExecutable(f.spec)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('uses the unpacked Electron payload', async () => {
  const f = await fixture(false, 'x64', true)
  expect(await resolveNativeExecutable(f.spec)).toBe(f.executable)
  expect(f.executable).toContain('app.asar.unpacked')
  expect(appCastExecutablePath(f.spec.packageRoot, 'x64')).toBe(join(dirname(f.executable), 'dsh-app-cast-helper.exe'))
})
