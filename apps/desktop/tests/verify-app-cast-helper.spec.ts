import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execa } from 'execa'
import { expect, it, onTestFinished } from 'vitest'
import { verifyAppCastHelper } from '../scripts/verify-app-cast-helper.ts'
import { pnpmCommand } from '../../../scripts/release/process.ts'

type Arch = 'arm64' | 'x64'

const windowsProvider = resolve(import.meta.dirname, '../../../packages/computer-use/cua-windows')
const appCastPackage = resolve(import.meta.dirname, '../../../packages/computer-use/app-cast')

/** The smallest PE header that names a CPU. */
function executableFor(arch: Arch): Buffer {
  const bytes = Buffer.alloc(80)
  bytes.writeUInt16LE(0x5a4d, 0)
  bytes.writeUInt32LE(64, 0x3c)
  bytes.writeUInt32LE(0x4550, 64)
  bytes.writeUInt16LE(arch === 'arm64' ? 0xaa64 : 0x8664, 68)
  return bytes
}

function temporaryDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), 'desktop-app-cast-helper-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  return root
}

/** Write the helper into a provider directory the way its build leaves it, with `record` replacing fields of the build record. */
function writeHelper(packageRoot: string, arch: Arch, options: { bytes?: Buffer; record?: object | null } = {}): string {
  const directory = join(packageRoot, 'native/bin', `win-${arch}`)
  mkdirSync(directory, { recursive: true })
  const bytes = options.bytes ?? executableFor(arch)
  const helper = join(directory, 'dsh-app-cast-helper.exe')
  writeFileSync(helper, bytes)
  writeFileSync(join(directory, 'dsh-app-cast-helper.LICENSE'), 'fixture license')
  if (options.record !== null) {
    writeFileSync(join(directory, 'dsh-app-cast-helper.json'), JSON.stringify({
      platform: `win32-${arch}`, sha256: createHash('sha256').update(bytes).digest('hex'), sdk: '1.2.3', ...options.record,
    }))
  }
  return helper
}

/** A copied runtime holding the helper inside the Windows CUA provider. */
function runtime(arch: Arch, options?: { bytes?: Buffer; record?: object | null }) {
  const root = temporaryDirectory()
  return { root, helper: writeHelper(join(root, 'node_modules/@deepseek-ai/dsh-cua-windows'), arch, options) }
}

it.each(['arm64', 'x64'] as const)('accepts the win32-%s helper its build record describes', (arch) => {
  const { root } = runtime(arch)
  expect(() => { verifyAppCastHelper(root, arch, '1.2.3') }).not.toThrow()
})

it('requires the helper of the installer target', () => {
  const { root } = runtime('arm64')
  expect(() => { verifyAppCastHelper(root, 'x64', '1.2.3') }).toThrow(/win-x64.dsh-app-cast-helper\.exe is missing/u)
})

it.each([
  ['no build record', null],
  ['a stale hash', { sha256: '0'.repeat(64) }],
  ['a record for another target', { platform: 'win32-arm64' }],
] as const)('rejects a helper with %s', (_name, record) => {
  const { root, helper } = runtime('x64', { record })
  expect(() => { verifyAppCastHelper(root, 'x64', '1.2.3') }).toThrow(`${helper} differs from its build record`)
})

it('rejects a helper for another CPU even when its directory and record name the target', () => {
  const { root, helper } = runtime('arm64', { bytes: executableFor('x64') })
  expect(() => { verifyAppCastHelper(root, 'arm64', '1.2.3') }).toThrow(`${helper} is not win32-arm64`)
})

it.each([
  ['another LibreOffice Kit SDK than the runtime installs', { sdk: '1.2.2' }, '1.2.2'],
  ['no LibreOffice Kit SDK', { sdk: undefined }, 'undefined'],
] as const)('rejects a helper whose record names %s', (_name, record, recorded) => {
  const { root } = runtime('x64', { record })
  expect(() => { verifyAppCastHelper(root, 'x64', '1.2.3') }).toThrow(`links LibreOffice Kit SDK ${recorded}, but the runtime installs 1.2.3`)
})

it('packs the built Windows helper inside @deepseek-ai/dsh-cua-windows and excludes native/bin from @deepseek-ai/dsh-app-cast', async () => {
  const root = temporaryDirectory()
  const source = join(root, 'cua-windows')
  writeHelper(source, 'x64')
  const manifest = JSON.parse(readFileSync(join(windowsProvider, 'package.json'), 'utf8')) as { name: string; files: string[]; os: string[] }
  expect(manifest.os).toEqual(['win32', 'linux'])
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: manifest.name, version: '1.0.0', files: manifest.files, os: manifest.os }))
  for (const file of ['.gitignore', '.npmignore']) copyFileSync(join(windowsProvider, 'native', file), join(source, 'native', file))

  const castSource = join(root, 'app-cast')
  mkdirSync(join(castSource, 'native/bin/win32-x64'), { recursive: true })
  writeFileSync(join(castSource, 'native/bin/win32-x64/dsh-app-cast-helper.exe'), 'local development build')
  const castManifest = JSON.parse(readFileSync(join(appCastPackage, 'package.json'), 'utf8')) as { name: string; files: string[] }
  writeFileSync(join(castSource, 'package.json'), JSON.stringify({ name: castManifest.name, version: '1.0.0', files: castManifest.files }))
  copyFileSync(join(appCastPackage, 'native/.gitignore'), join(castSource, 'native/.gitignore'))

  const userconfig = join(root, 'npmrc')
  writeFileSync(userconfig, '')
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(npm|pnpm|corepack)_/iu.test(key) && key !== 'NODE_OPTIONS' && key !== 'NODE_PATH'))
  const [pnpm, ...prefix] = pnpmCommand()
  await execa(pnpm, [...prefix, `--config.userconfig=${userconfig}`, 'pack', '--out', 'package.tgz'],
    { cwd: source, env: { ...environment, CI: 'true' }, extendEnv: false, timeout: 60_000 })
  await execa(pnpm, [...prefix, `--config.userconfig=${userconfig}`, 'pack', '--out', 'package.tgz'],
    { cwd: castSource, env: { ...environment, CI: 'true' }, extendEnv: false, timeout: 60_000 })

  const castListing = await execa('tar', ['-tzf', 'package.tgz'], { cwd: castSource })
  expect(castListing.stdout.split(/\r?\n/u).filter(entry => entry.startsWith('package/native/bin/'))).toEqual([])

  const installed = join(root, 'runtime/node_modules/@deepseek-ai/dsh-cua-windows')
  mkdirSync(installed, { recursive: true })
  // A relative archive name keeps GNU tar from reading a Windows drive letter as a remote host.
  const listing = await execa('tar', ['-tzf', 'package.tgz'], { cwd: source })
  expect(listing.stdout.split(/\r?\n/u).filter(entry => entry.startsWith('package/native/bin/')).sort()).toEqual([
    'package/native/bin/win-x64/dsh-app-cast-helper.LICENSE',
    'package/native/bin/win-x64/dsh-app-cast-helper.exe',
    'package/native/bin/win-x64/dsh-app-cast-helper.json',
  ])
  await execa('tar', ['-xzf', join('..', '..', '..', '..', 'cua-windows', 'package.tgz'), '--strip-components=1'], { cwd: installed })
  expect(() => { verifyAppCastHelper(join(root, 'runtime'), 'x64', '1.2.3') }).not.toThrow()
}, 90_000)
