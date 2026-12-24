/** Source helper selections are authoritative, including deliberate omissions. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { sourceNativeHelper, sourceNativePackage } from '../src/native-build.ts'

const generation = 'a'.repeat(64)

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cua-selection-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'packages/computer-use/cua-macos')
  const directory = join(packageRoot, 'native/.build/prepared/arm64')
  await mkdir(directory, { recursive: true })
  const selection = join(directory, 'selection.json')
  const logger = { warn: vi.fn() }
  const spec = { packageRoot, architecture: 'arm64' as const, logger }
  return { root, selection, spec, logger, directory }
}

it('recognizes only the repository-owned package location as a source build', async () => {
  const { root, spec } = await fixture()
  const directory = 'packages/computer-use/cua-macos'
  expect(await sourceNativePackage(spec.packageRoot, directory)).toBe(false)
  for (const value of [null, 2, {}, { name: 'another-project' }, { name: '@deepseek-ai/dsh-root' }]) {
    await writeFile(join(root, 'package.json'), JSON.stringify(value))
    expect(await sourceNativePackage(spec.packageRoot, directory)).toBe(typeof value === 'object' && value !== null && 'name' in value && value.name === '@deepseek-ai/dsh-root')
  }
  expect(await sourceNativePackage(join(root, 'node_modules/@deepseek-ai/dsh-cua'), directory)).toBe(false)
  await writeFile(join(root, 'package.json'), '{')
  await expect(sourceNativePackage(spec.packageRoot, directory)).rejects.toThrow(SyntaxError)
})

it('requires an exact selection even when an earlier generation is available', async () => {
  const { selection, spec, logger, directory } = await fixture()
  const executable = join(directory, generation, 'dsh-cua-windows.exe')
  await mkdir(join(directory, generation))
  await writeFile(executable, 'old helper')
  for (const contents of [undefined, '{', '{}', 'null', ...[
    { variant: 'skipped', generation }, { variant: 'skipped', extra: true }, { variant: 'dev' },
    { variant: 'unknown', generation }, { variant: 'release', generation, extra: true },
    ...['../outside', '/absolute', '', 'a'.repeat(63), 'A'.repeat(64)].map(value => ({ variant: 'release', generation: value })),
  ].map(value => JSON.stringify(value))]) {
    if (contents !== undefined) await writeFile(selection, contents)
    const loading = sourceNativeHelper(spec, 'windows')
    await expect(loading).rejects.toMatchObject({ code: 'NATIVE_HELPER_UNAVAILABLE' })
    await expect(loading).rejects.toThrow('pnpm run build:native-cua')
    await expect(loading).rejects.toHaveProperty('cause', expect.any(Error))
  }
  expect(logger.warn).not.toHaveBeenCalled()
})

it('rejects a directory in place of a helper executable', async () => {
  const { selection, spec, directory } = await fixture()
  await writeFile(selection, JSON.stringify({ variant: 'release', generation }))
  await mkdir(join(directory, generation, 'dsh-cua-windows.exe'), { recursive: true })
  await expect(sourceNativeHelper(spec, 'windows')).rejects.toMatchObject({ cause: { code: 'NATIVE_HELPER_INVALID' } })
})

it('reports the explicit skip once', async () => {
  const { selection, spec, logger } = await fixture()
  await writeFile(selection, JSON.stringify({ variant: 'skipped' }))
  await sourceNativeHelper(spec, 'macos')
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('skipped'))
})
