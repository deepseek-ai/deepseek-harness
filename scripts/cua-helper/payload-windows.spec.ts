/** The exact Windows helper files selected by the producer must survive staging and npm packing. */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execa } from 'execa'
import { create, list } from 'tar'
import { expect, it, onTestFinished } from 'vitest'
import { stageCuaHelperPayloadWindows, verifyCuaHelperPayloadWindows } from './payload-windows.ts'
import { verifyCuaHelperTarball, verifyCuaHelperTarballWindows } from './verify-tarball.ts'

const exe = 'dsh-cua-windows.exe'
const record = 'cua-helper.json'
const expected = { buildKey: 'a'.repeat(64) }
const commit = 'b'.repeat(40)
function fixture(architecture: 'x64' | 'arm64' = 'x64') {
  const root = mkdtempSync(join(tmpdir(), 'cua-win-payload-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const payload = join(root, 'payload')
  const pkg = join(root, 'package')
  const destination = join(pkg, `native/bin/win-${architecture}`)
  const files = Object.fromEntries([exe, 'de/messages.dll'].map((path) => {
    mkdirSync(dirname(join(payload, path)), { recursive: true })
    writeFileSync(join(payload, path), path)
    return [path, createHash('sha256').update(path).digest('hex')] as const
  }))
  const manifest = { schemaVersion: 1, platform: 'windows', ...expected, version: '1.0.0', commit,
    architecture, executable: exe, sha256: files[exe]!, signing: 'unsigned', files }
  const save = (changes: Record<string, unknown> = {}) => {
    writeFileSync(join(payload, record), JSON.stringify({ ...manifest, ...changes }))
  }
  save()
  const stage = () => { stageCuaHelperPayloadWindows(payload, pkg, expected) }
  return { root, payload, pkg, destination, files, manifest, save, stage }
}

it.each([true, false])('copies all files including the manifest to a new or empty win-x64 tree (exists: %s)', (exists) => {
  const f = fixture()
  if (exists) mkdirSync(f.destination, { recursive: true })
  expect(verifyCuaHelperPayloadWindows(f.payload, expected)).toEqual(f.manifest)
  f.stage()
  for (const path of [record, ...Object.keys(f.files)]) {
    expect(readFileSync(join(f.destination, path))).toEqual(readFileSync(join(f.payload, path)))
  }
  writeFileSync(join(f.destination, exe), 'existing executable')
  expect(f.stage).toThrow('requires an empty')
  expect(readFileSync(join(f.destination, exe), 'utf8')).toBe('existing executable')
})

it('requires x64 by default and checks an explicit architecture', () => {
  const f = fixture('arm64')
  expect(f.stage).toThrow('architecture')
  stageCuaHelperPayloadWindows(f.payload, f.pkg, { ...expected, architecture: 'arm64' })
  expect(existsSync(join(f.destination, exe))).toBe(true)
})

it('requires only the executable when the manifest lists no runtime files', () => {
  const f = fixture()
  rmSync(join(f.payload, 'de'), { recursive: true })
  f.save({ files: { [exe]: f.files[exe] } })
  f.stage()
  expect(existsSync(join(f.destination, exe))).toBe(true)
})

it.each([
  ['schema version', { schemaVersion: 2 }], ['platform', { platform: 'macos' }], ['missing field', { version: undefined }],
  ['extra field', { sourceDigest: 'unused' }], ['build key', { buildKey: 'c'.repeat(64) }], ['malformed key', { buildKey: 'A'.repeat(64) }],
  ['commit', { commit: 'short' }], ['architecture', { architecture: 'ia32' }], ['signing', { signing: 'authenticode' }],
  ['executable', { executable: 'other.exe' }], ['alias', { sha256: 'd'.repeat(64) }], ['null inventory', { files: null }],
  ['string inventory', { files: 'files' }], ['array inventory', { files: [] }], ['malformed digest', { files: { [exe]: 123 } }],
] as const)('rejects invalid %s before creating the destination', (_label, changes) => {
  const f = fixture()
  f.save(changes)
  expect(f.stage).toThrow()
  expect(existsSync(f.pkg)).toBe(false)
})

it.each(['../outside', '/absolute', 'C:/absolute', 'de\\messages.dll', 'de/../messages.dll', 'DE/messages.dll', 'nul.txt',
  record, '__proto__'])('does not trust the manifest path %j', (path) => {
  const f = fixture()
  f.save({ files: { ...f.files, [path]: f.manifest.sha256 } })
  expect(f.stage).toThrow('missing manifest files')
  expect(existsSync(f.pkg)).toBe(false)
})

it.each(['changed', 'unlisted', 'missing', 'no executable', 'unlisted executable'])('rejects %s files before staging', (damage) => {
  const f = fixture()
  if (damage === 'changed') writeFileSync(join(f.payload, 'de/messages.dll'), 'different bytes')
  if (damage === 'unlisted') writeFileSync(join(f.payload, 'extra.dll'), 'not in inventory')
  if (damage === 'missing') rmSync(join(f.payload, 'de/messages.dll'))
  if (damage === 'no executable') rmSync(join(f.payload, exe))
  if (damage === 'unlisted executable') f.save({ files: {} })
  expect(f.stage).toThrow()
  expect(existsSync(f.pkg)).toBe(false)
})

it('rejects directory names that collide on Windows', ({ skip }) => {
  const f = fixture()
  const alias = join(f.payload, 'DE')
  skip(existsSync(alias), 'Requires a case-sensitive filesystem')
  mkdirSync(alias)
  expect(f.stage).toThrow('Invalid Windows helper path')
})

it.skipIf(process.platform === 'win32').each(['nul.txt', 'Lpt².log', 'AUX .log', 'x.', 'de:ads', 'dir\\name'])(
  'rejects a directory named %j before copying to Windows', (name) => {
    const f = fixture()
    mkdirSync(join(f.payload, name))
    expect(f.stage).toThrow('Invalid Windows helper path')
  },
)

it('rejects links in the source or destination, without following them', () => {
  const f = fixture()
  const link = join(f.payload, 'linked')
  symlinkSync(f.root, link, 'junction')
  expect(f.stage).toThrow('link or special file')
  rmSync(link)
  const linkedRoot = join(f.root, 'linked-payload')
  symlinkSync(f.payload, linkedRoot, 'junction')
  expect(() => verifyCuaHelperPayloadWindows(linkedRoot, expected)).toThrow('real directory')
  mkdirSync(f.pkg)
  symlinkSync(f.payload, join(f.pkg, 'native'), 'junction')
  expect(f.stage).toThrow('requires a real directory')
  expect(existsSync(join(f.payload, 'bin'))).toBe(false)
})

it('requires the manifest to be a regular file', () => {
  const f = fixture()
  rmSync(join(f.payload, record))
  mkdirSync(join(f.payload, record))
  expect(f.stage).toThrow('real directory and manifest')
})

it('keeps the staged payload in an npm tarball packed with the provider files list', async ({ signal }) => {
  const f = fixture()
  chmodSync(join(f.payload, exe), 0o644)
  f.stage()
  const { name, files } = JSON.parse(readFileSync(resolve('packages/experimental/cua-windows/package.json'), 'utf8')) as {
    name: string
    files: string[]
  }
  writeFileSync(join(f.pkg, 'package.json'), JSON.stringify({ name, files, version: f.manifest.version }))
  const pnpm = join(dirname(createRequire(import.meta.url).resolve('pnpm')), 'bin/pnpm.cjs')
  const result = await execa(process.execPath, [pnpm, 'pack', '--pack-destination', f.root], {
    cwd: f.pkg, env: { CI: 'true' }, cancelSignal: signal, killDescendants: true, reject: false,
  })
  expect(result.isCanceled).toBe(false)
  expect(result.signal).toBeUndefined()
  expect(result.exitCode, result.stderr).toBe(0)
  const tarball = join(f.root, 'deepseek-ai-dsh-cua-windows-1.0.0.tgz')
  await verifyCuaHelperTarballWindows(tarball, { commit })
  if (process.platform !== 'win32') {
    expect(statSync(join(f.destination, exe)).mode & 0o777).toBe(0o755)
    const modes = new Map<string, number | undefined>()
    await list({ file: tarball, onReadEntry: (entry) => { modes.set(entry.path, entry.mode) } })
    expect(modes.get(`package/native/bin/win-x64/${exe}`)! & 0o777).toBe(0o755)
  }
  await expect(verifyCuaHelperTarballWindows(tarball, { commit: 'c'.repeat(40) })).rejects.toThrow('commit')
})

it('rejects damaged runtime bytes from the tarball and entries outside the package', async () => {
  const f = fixture()
  f.stage()
  const tarball = join(f.root, 'damaged.tgz')
  writeFileSync(join(f.destination, 'de/messages.dll'), 'changed after staging')
  await create({ file: tarball, cwd: f.root, gzip: true }, ['package'])
  await expect(verifyCuaHelperTarballWindows(tarball, { commit })).rejects.toThrow('SHA-256 mismatch')
  await create({ file: tarball, cwd: f.root, gzip: true }, ['payload'])
  await expect(verifyCuaHelperTarballWindows(tarball, { commit })).rejects.toThrow('Invalid CUA package entry')
})

it('passes the unpacked package root to the macOS verifier', async () => {
  const f = fixture()
  mkdirSync(f.pkg)
  const tarball = join(f.root, 'empty.tgz')
  await create({ file: tarball, cwd: f.root, gzip: true }, ['package'])
  await expect(verifyCuaHelperTarball(tarball, { sourceDigest: 'a'.repeat(64) })).rejects.toThrow(record)
})
