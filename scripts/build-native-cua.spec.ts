/** Exercise host selection and publication with real files and isolated compiler outputs. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { resolveNativeExecutable as resolveMac } from '../packages/computer-use/cua-macos/src/native-build.ts'
import { resolveNativeExecutable as resolveWindows } from '../packages/computer-use/cua-windows/src/native-build.ts'
import { buildNativeCua } from './build-native-cua.ts'

const official = {
  DSH_BUILD_CLIENT_PROFILE: 'official',
  DSH_CUA_SIGNING_IDENTITY: 'Developer ID Application: Example (ABCDEFGHIJ)',
  DSH_CUA_SIGNING_KEYCHAIN: '/fixture/signing.keychain-db',
}

function fixture(platform: NodeJS.Platform = 'darwin', arch = 'arm64') {
  const root = mkdtempSync(join(tmpdir(), 'dsh-build-native-cua-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const provider = platform === 'darwin' ? 'cua-macos' : 'cua-windows'
  const native = join(root, 'packages/computer-use', provider, 'native')
  const prepared = join(native, '.build/prepared', arch)
  const selection = () => JSON.parse(readFileSync(join(prepared, 'selection.json'), 'utf8')) as { variant: string; generation: string }
  const run = vi.fn(async (command: string, args: string[]) => {
    const value = (flag: string) => args[args.indexOf(flag) + 1]!
    if (command === 'dotnet') {
      const stage = value('--output')
      writeFileSync(join(stage, 'dsh-cua-windows.exe'), 'binary')
      writeFileSync(join(stage, 'protocol.dll'), 'protocol')
      return
    }
    const dev = value('--variant') === 'dev'
    const bundle = (dev ? 'a' : 'b').repeat(64)
    const directory = join(value('--output-directory'), bundle, dev ? 'DSH Computer Use Dev.app' : 'DSH Computer Use.app', 'Contents/MacOS')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'dsh-cua-native'), 'binary', { mode: 0o755 })
    writeFileSync(join(prepared, 'current.json'), JSON.stringify({ bundle }))
  })
  const verifyMacOSRuntimeCode = vi.fn()
  const build = (env: NodeJS.ProcessEnv = {}) => buildNativeCua(root, { platform, arch, env }, { run, verifyMacOSRuntimeCode })
  return { root, native, prepared, selection, run, verifyMacOSRuntimeCode, build }
}

it.each([['linux', 'x64'], ['darwin', 'ia32'], ['win32', 'arm']] as const)('does not cross-build on %s/%s', async (platform, arch) => {
  const f = fixture(platform, arch)
  await f.build({ DSH_BUILD_CLIENT_PROFILE: 'official', CUA_DESKTOP_ARCH: 'arm64' })
  expect(f.run).not.toHaveBeenCalled()
  expect(readdirSync(f.root)).toEqual([])
})

it.each(['release', 'offical', ''])('rejects the invalid standalone profile %j before selecting or compiling a helper', async (profile) => {
  const f = fixture()
  await f.build(official)
  const original = f.selection()
  f.run.mockClear()
  await expect(f.build({ DSH_BUILD_CLIENT_PROFILE: profile, DSH_CLIENT_BUILD_PROFILE: 'local' }))
    .rejects.toThrow('expected "official" or "local"')
  expect(f.run).not.toHaveBeenCalled()
  expect(f.selection()).toEqual(original)
})

it('builds an ad-hoc Dev app by default and passes an explicit personal certificate unchanged', async () => {
  const f = fixture('darwin', 'x64')
  await f.build()
  expect(f.run).toHaveBeenCalledWith('/usr/bin/xcrun', ['python3', join(f.native, 'build_app.py'),
    '--scratch-path', join(f.native, '.build/runtime-x64'), '--output-directory', f.prepared,
    '--arch', 'x86_64', '--variant', 'dev', '--identity', '-'])
  expect(f.selection()).toEqual({ variant: 'dev', generation: 'a'.repeat(64) })
  await f.build({ ...official, DSH_BUILD_CLIENT_PROFILE: 'local', DSH_CLIENT_BUILD_PROFILE: 'official', DSH_CUA_SIGNING_IDENTITY: 'a'.repeat(40) })
  expect(f.run.mock.calls[1]![1].slice(-6)).toEqual(['--variant', 'dev', '--identity', 'a'.repeat(40), '--keychain', official.DSH_CUA_SIGNING_KEYCHAIN])
  expect(f.verifyMacOSRuntimeCode).not.toHaveBeenCalled()
})

it('verifies the requested Developer ID before selecting the release bundle, without touching native/bin', async () => {
  const f = fixture()
  await f.build()
  f.verifyMacOSRuntimeCode.mockImplementationOnce(() => { throw new Error('signature mismatch') })
  await expect(f.build(official)).rejects.toThrow('signature mismatch')
  expect(f.selection()).toEqual({ variant: 'dev', generation: 'a'.repeat(64) })
  await f.build({ ...official, DSH_BUILD_CLIENT_PROFILE: undefined, DSH_CLIENT_BUILD_PROFILE: 'official' })
  expect(f.verifyMacOSRuntimeCode).toHaveBeenCalledTimes(2)
  expect(f.verifyMacOSRuntimeCode).toHaveBeenCalledWith(join(f.prepared, 'b'.repeat(64), 'DSH Computer Use.app'), {
    signingIdentity: 'Example (ABCDEFGHIJ)', teamId: 'ABCDEFGHIJ',
  })
  expect(f.selection()).toEqual({ variant: 'release', generation: 'b'.repeat(64) })
  expect(existsSync(join(f.native, 'bin'))).toBe(false)
})

it.each([
  { DSH_CUA_SIGNING_KEYCHAIN: '/keychain' }, { DSH_CUA_SIGNING_IDENTITY: 'private' },
  { ...official, DSH_CUA_SIGNING_KEYCHAIN: 'relative' }, { ...official, DSH_CUA_SIGNING_IDENTITY: '-' },
  { DSH_BUILD_CLIENT_PROFILE: 'official' }, { ...official, DSH_CUA_SIGNING_IDENTITY: 'personal' },
])('rejects incomplete or inappropriate signing inputs before compilation: %j', async (env) => {
  const f = fixture()
  await expect(f.build(env)).rejects.toThrow('DSH_CUA_SIGNING_IDENTITY')
  expect(f.run).not.toHaveBeenCalled()
  expect(readdirSync(f.prepared)).toEqual([])
})

it.each(['darwin', 'win32'] as const)('skipping %s supersedes a previous selection, even for official builds', async (platform) => {
  const f = fixture(platform)
  const spec = { packageRoot: dirname(f.native), architecture: 'arm64' as const, logger: { warn: vi.fn() } }
  const resolveHelper = platform === 'darwin' ? resolveMac : resolveWindows
  writeFileSync(join(f.root, 'package.json'), '{"name":"@deepseek-ai/dsh-root"}')
  const staged = join(f.native, 'bin', platform === 'darwin' ? 'darwin-arm64/current.json' : 'win-arm64/dsh-cua-windows.exe')
  mkdirSync(dirname(staged), { recursive: true })
  writeFileSync(staged, 'independent packaging output')
  await f.build()
  const previous = await resolveHelper(spec)
  expect(previous).toContain(f.prepared)
  await f.build({ DSH_BUILD_CLIENT_PROFILE: 'official', DSH_SKIP_CUA_HELPER_BUILD: '1' })
  expect(f.selection()).toEqual({ variant: 'skipped' })
  expect(await resolveHelper(spec)).toBeUndefined()
  await expect(f.build({ DSH_SKIP_CUA_HELPER_BUILD: '0' })).rejects.toThrow('DSH_SKIP_CUA_HELPER_BUILD')
  f.run.mockRejectedValueOnce(new Error('compiler failed'))
  await expect(f.build()).rejects.toThrow('compiler failed')
  expect(f.selection()).toEqual({ variant: 'skipped' })
  await f.build()
  expect(f.run).toHaveBeenCalledTimes(3)
  expect(f.selection().variant).toBe('dev')
  expect(await resolveHelper(spec)).toBe(previous)
  expect(readFileSync(staged, 'utf8')).toBe('independent packaging output')
})

it('rejects a receipt outside the generation directory', async () => {
  const f = fixture()
  f.run.mockImplementationOnce(async () => { writeFileSync(join(f.prepared, 'current.json'), '{"bundle":".."}') })
  await expect(f.build()).rejects.toThrow('bundle')
  expect(existsSync(join(f.prepared, 'selection.json'))).toBe(false)
})

it('does not publish a partial Windows build or leave the temporary executable directory behind', async () => {
  const f = fixture('win32')
  f.run.mockImplementationOnce(async (_command, args) => {
    mkdirSync(join(args[args.indexOf('--output') + 1]!, 'dsh-cua-windows.exe'))
  })
  await expect(f.build()).rejects.toThrow('did not produce a Windows helper')
  expect(readdirSync(f.prepared)).toEqual([])
})

it.each(['arm64', 'x64'])('retains a complete, immutable win-%s publish across rebuilds', async (arch) => {
  const f = fixture('win32', arch)
  await f.build()
  expect(f.run).toHaveBeenCalledWith('dotnet', ['publish', join(f.native, 'entry/CuaWindows.csproj'), '--configuration', 'Release',
    '--runtime', `win-${arch}`, '--self-contained', 'true', '--output', expect.stringContaining(f.prepared), '-p:EnableWindowsTargeting=true'])
  const { generation } = f.selection()
  expect(generation).toMatch(/^[a-f0-9]{64}$/u)
  await f.build({ DSH_CLIENT_BUILD_PROFILE: 'official' })
  expect(f.selection()).toEqual({ variant: 'release', generation })
  expect(readdirSync(f.prepared).sort()).toEqual([generation, 'selection.json'])
  expect(existsSync(join(f.native, 'bin'))).toBe(false)
  const dll = join(f.prepared, generation, 'protocol.dll')
  expect(readFileSync(dll, 'utf8')).toBe('protocol')
  writeFileSync(dll, 'changed')
  await expect(f.build()).rejects.toThrow('corrupted Windows helper')
  expect(f.selection()).toEqual({ variant: 'release', generation })
})
