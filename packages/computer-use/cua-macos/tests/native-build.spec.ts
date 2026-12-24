/** Selection of prebuilt source applications and unchanged installed receipts. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { nativeHostArchitecture, resolveNativeExecutable } from '../src/native-build.ts'

const generation = 'b'.repeat(64)

async function publish(directory: string, variant: 'release' | 'dev'): Promise<string> {
  const executable = join(directory, generation, variant === 'dev' ? 'DSH Computer Use Dev.app' : 'DSH Computer Use.app', 'Contents/MacOS/dsh-cua-native')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'signed application executable', { mode: 0o755 })
  await writeFile(join(directory, 'current.json'), JSON.stringify({ bundle: generation }))
  return executable
}

async function fixture(source = false) {
  const root = await mkdtemp(join(tmpdir(), 'cua-native-build-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'packages/computer-use/cua-macos')
  if (source) await writeFile(join(root, 'package.json'), '{"name":"@deepseek-ai/dsh-root"}')
  const spec = { packageRoot, architecture: 'arm64' as const, logger: { warn: vi.fn() } }
  const directory = join(packageRoot, 'native/bin/darwin-arm64')
  const prepared = join(packageRoot, 'native/.build/prepared/arm64')
  return { root, spec, directory, prepared, selection: join(prepared, 'selection.json') }
}

it.each([['darwin', 'arm64'], ['darwin', 'x64']])('selects the %s/%s application', (platform, architecture) => {
  expect(nativeHostArchitecture(platform, architecture)).toBe(architecture)
})
it.each([['linux', 'arm64'], ['win32', 'x64'], ['darwin', 'ia32']])('refuses unsupported %s/%s hosts', (platform, architecture) => {
  expect(() => nativeHostArchitecture(platform, architecture)).toThrow('requires macOS')
})

it.each(['dev', 'release'] as const)('uses the selected %s identity and generation without following current.json', async (variant) => {
  const f = await fixture(true)
  const executable = await publish(f.prepared, variant)
  await writeFile(join(f.prepared, 'current.json'), '{')
  await writeFile(f.selection, JSON.stringify({ variant, generation }))
  expect(await resolveNativeExecutable(f.spec)).toBe(executable)
  expect(f.spec.logger.warn).not.toHaveBeenCalled()
  await writeFile(f.selection, JSON.stringify({ variant: variant === 'dev' ? 'release' : 'dev', generation }))
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow('pnpm run build:native-cua')
})

it('never falls back to a stale or installed helper for an omitted source build', async () => {
  const f = await fixture(true)
  await publish(f.prepared, 'dev')
  await publish(f.directory, 'release')
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow('pnpm run build:native-cua')
  await writeFile(f.selection, JSON.stringify({ variant: 'skipped' }))
  expect(await resolveNativeExecutable(f.spec)).toBeUndefined()
  expect(f.spec.logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('pnpm run build:native-cua'))
})

it('reads an installed application regardless of source build settings and receipts', async () => {
  const f = await fixture()
  const path = await publish(f.directory, 'release')
  await mkdir(f.prepared, { recursive: true })
  await writeFile(f.selection, JSON.stringify({ variant: 'skipped' }))
  expect(await resolveNativeExecutable(f.spec)).toBe(path)
  expect(f.spec.logger.warn).not.toHaveBeenCalled()
  await rm(path)
  await expect(resolveNativeExecutable(f.spec)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reads an application that an Electron archive installation keeps beside app.asar', async () => {
  const f = await fixture()
  const archived = join(f.root, 'Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-cua-macos')
  const path = await publish(join(f.root, 'Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64'), 'release')
  expect(await resolveNativeExecutable({ ...f.spec, packageRoot: archived })).toBe(path)
})

it('names the expected directory when an installed package carries no helper application', async () => {
  const f = await fixture()
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow(
    `Computer use helper application is missing from ${f.directory}; this installation does not include the signed helper`)
  await mkdir(f.directory, { recursive: true })
  await writeFile(join(f.directory, 'current.json'), '{')
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow(SyntaxError)
})

it.each(['../outside', '/absolute', '', 'a'.repeat(63), 'A'.repeat(64)])('rejects an invalid installed generation %s', async (bundle) => {
  const f = await fixture()
  await mkdir(f.directory, { recursive: true })
  await writeFile(join(f.directory, 'current.json'), JSON.stringify({ bundle }))
  await expect(resolveNativeExecutable(f.spec)).rejects.toThrow()
})
