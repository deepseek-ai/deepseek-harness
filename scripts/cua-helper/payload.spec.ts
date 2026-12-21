/** Final application bytes and source identity survive packaging; invalid inputs never reach publication. */
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execa } from 'execa'
import { create } from 'tar'
import { expect, it, onTestFinished } from 'vitest'
import { CUA_APPLICATION, CUA_ARCHITECTURES, CUA_MANIFEST, cuaApplicationDigest, cuaHelperArchitectures, readCuaApplication, sealCuaApplication, stageCuaHelperPayload, verifyCuaHelperPayload } from './payload.ts'
import { verifyCuaHelperTarball } from './verify-tarball.ts'

const identity = { sourceDigest: 'a'.repeat(64), buildKey: 'b'.repeat(64) }
const npmPayload = { ...identity, architectures: CUA_ARCHITECTURES }
function fixture(architectures: readonly ('arm64' | 'x64')[] = CUA_ARCHITECTURES) {
  const root = mkdtempSync(join(tmpdir(), 'cua-payload-test-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const payload = join(root, 'payload')
  const applications = architectures.map((architecture) => {
    const directory = join(payload, 'native/bin', `darwin-${architecture}`)
    const application = join(directory, 'unsigned', CUA_APPLICATION)
    for (const [path, bytes] of Object.entries({
      'Contents/Info.plist': 'fixture identity', 'Contents/MacOS/dsh-cua-native': `executable ${architecture}`,
      'Contents/Helpers/dsh-app-cast-helper': 'capture executable', 'Contents/Resources/DSHComputerUse.icns': 'icon', 'Contents/_CodeSignature/CodeResources': 'signature',
    })) {
      mkdirSync(join(application, path, '..'), { recursive: true })
      writeFileSync(join(application, path), bytes)
    }
    chmodSync(join(application, 'Contents/MacOS/dsh-cua-native'), 0o755)
    chmodSync(join(application, 'Contents/Helpers/dsh-app-cast-helper'), 0o755)
    return { architecture, bundle: sealCuaApplication(directory, application) }
  })
  const manifest = { schemaVersion: 2, ...identity, version: '1.0.0', commit: 'a'.repeat(40), teamId: 'ABCDEFGHIJ', applications }
  writeFileSync(join(payload, CUA_MANIFEST), JSON.stringify(manifest))
  return { root, payload, manifest, directory: join(payload, 'native/bin/darwin-arm64') }
}

it.skipIf(process.platform === 'win32')('matches the native build receipt hash and includes post-signing ticket bytes', () => {
  const f = fixture()
  const before = readCuaApplication(f.directory)
  const script = resolve('packages/computer-use/cua-macos/native/build_app.py')
  const digest = execFileSync('python3', ['-c', 'import runpy,sys; from pathlib import Path; print(runpy.run_path(sys.argv[1])["bundle_digest"](Path(sys.argv[2])))', script, before.application], { encoding: 'utf8' }).trim()
  expect(cuaApplicationDigest(before.application)).toBe(digest)
  writeFileSync(join(before.application, 'Contents/ticket'), 'notarization ticket')
  expect(() => readCuaApplication(f.directory)).toThrow('digest')
  const after = sealCuaApplication(f.directory, before.application)
  expect(after).not.toBe(before.bundle)
  expect(readFileSync(join(readCuaApplication(f.directory).application, 'Contents/ticket'), 'utf8')).toBe('notarization ticket')
})

it('rejects unsupported Desktop targets instead of building both helpers', () => {
  expect(() => cuaHelperArchitectures('')).toThrow()
  expect(() => cuaHelperArchitectures('x86_64')).toThrow()
})

it.skipIf(process.platform === 'win32').each(CUA_ARCHITECTURES)('stages only the %s Desktop helper and rejects it for npm', async (arch) => {
  const f = fixture([arch])
  const expected = { ...identity, architectures: cuaHelperArchitectures(arch) }
  const packageRoot = join(f.root, 'package')
  stageCuaHelperPayload(f.payload, packageRoot, expected)
  expect(readdirSync(join(packageRoot, 'native/bin'))).toEqual([`darwin-${arch}`])
  expect(verifyCuaHelperPayload(packageRoot, expected)).toEqual(f.manifest)
  const tarball = join(f.root, 'provider.tgz')
  await create({ file: tarball, cwd: f.root, gzip: true, portable: true }, ['package'])
  await expect(verifyCuaHelperTarball(tarball, identity)).rejects.toThrow('arm64 and x64')

  const other = arch === 'arm64' ? 'x64' : 'arm64'
  expect(() => verifyCuaHelperPayload(f.payload, { ...identity, architectures: [other] })).toThrow(`exactly ${other}`)
  mkdirSync(join(f.payload, 'native/bin', `darwin-${other}`))
  expect(() => verifyCuaHelperPayload(f.payload, expected)).toThrow('unexpected architecture directories')
})

it.skipIf(process.platform === 'win32')('verifies staged and repacked provider bytes before publication', async () => {
  const f = fixture()
  expect(verifyCuaHelperPayload(f.payload, npmPayload)).toEqual(f.manifest)
  const packageRoot = join(f.root, 'package')
  stageCuaHelperPayload(f.payload, packageRoot, npmPayload)
  expect(() => { stageCuaHelperPayload(f.payload, packageRoot, npmPayload) }).toThrow('empty native/bin')
  const tarball = join(f.root, 'provider.tgz')
  await create({ file: tarball, cwd: f.root, gzip: true, portable: true }, ['package'])
  await verifyCuaHelperTarball(tarball, identity)
  const application = readCuaApplication(join(packageRoot, 'native/bin/darwin-arm64')).application
  writeFileSync(join(application, 'Contents/MacOS/dsh-cua-native'), 'changed after signing')
  await create({ file: tarball, cwd: f.root, gzip: true, portable: true }, ['package'])
  await expect(verifyCuaHelperTarball(tarball, identity)).rejects.toThrow('digest')
})

it.skipIf(process.platform === 'win32')('keeps npm tarball bytes when reusing a helper and changes them after re-signing', async ({ signal }) => {
  const f = fixture()
  const require = createRequire(import.meta.url)
  const pnpm = join(dirname(require.resolve('pnpm')), 'bin/pnpm.cjs')
  const pack = async (label: string, mtime: Date): Promise<Buffer> => {
    const packageRoot = join(f.root, label, 'provider')
    const output = join(f.root, label, 'packed')
    mkdirSync(join(packageRoot, 'lib'), { recursive: true })
    mkdirSync(output)
    stageCuaHelperPayload(f.payload, packageRoot, npmPayload)
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({
      name: '@deepseek-ai/dsh-cua-macos', version: f.manifest.version, type: 'module',
      files: ['lib/index.js', 'native/bin', CUA_MANIFEST],
    }))
    writeFileSync(join(packageRoot, 'lib/index.js'), 'export const provider = "fixture";\n')
    for (const entry of readdirSync(packageRoot, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) utimesSync(join(entry.parentPath, entry.name), mtime, mtime)
    }
    const result = await execa(process.execPath, [pnpm, '--dir', packageRoot, 'pack', '--pack-destination', output], {
      cwd: packageRoot, env: { CI: 'true' }, cancelSignal: signal, killDescendants: true, reject: false,
    })
    expect(result.isCanceled).toBe(false)
    expect(result.signal).toBeUndefined()
    expect(result.exitCode, result.stderr).toBe(0)
    const tarball = join(output, 'deepseek-ai-dsh-cua-macos-1.0.0.tgz')
    await verifyCuaHelperTarball(tarball, identity)
    return readFileSync(tarball)
  }
  const first = await pack('first', new Date('2001-01-01T00:00:00Z'))
  const reused = await pack('reused', new Date('2026-01-01T00:00:00Z'))
  expect(statSync(join(f.root, 'first/provider/cua-helper.json')).mtimeMs)
    .not.toBe(statSync(join(f.root, 'reused/provider/cua-helper.json')).mtimeMs)
  expect(reused.equals(first)).toBe(true)

  const application = readCuaApplication(f.directory).application
  writeFileSync(join(application, 'Contents/_CodeSignature/CodeResources'), 'another signing timestamp')
  f.manifest.applications[0]!.bundle = sealCuaApplication(f.directory, application)
  writeFileSync(join(f.payload, CUA_MANIFEST), JSON.stringify(f.manifest))
  const rebuilt = await pack('rebuilt', new Date('2026-01-01T00:00:00Z'))
  expect(rebuilt.equals(first)).toBe(false)
})

it.skipIf(process.platform === 'win32').each(['source', 'configuration', 'architecture', 'missing', 'companion', 'extra', 'permissions', 'symlink'] as const)('rejects %s damage before staging', (damage) => {
  const f = fixture()
  const before = readCuaApplication(f.directory)
  if (damage === 'source') f.manifest.sourceDigest = 'c'.repeat(64)
  if (damage === 'configuration') f.manifest.buildKey = 'd'.repeat(64)
  if (damage === 'architecture') f.manifest.applications[1] = f.manifest.applications[0]!
  if (damage === 'missing') rmSync(join(before.application, 'Contents/Info.plist'))
  if (damage === 'companion') rmSync(join(before.application, 'Contents/Helpers/dsh-app-cast-helper'))
  if (damage === 'extra') cpSync(before.application, join(f.directory, 'old-generation', CUA_APPLICATION), { recursive: true })
  if (damage === 'permissions') chmodSync(join(before.application, 'Contents/MacOS/dsh-cua-native'), 0o644)
  if (damage === 'symlink') symlinkSync(join(f.root, 'outside'), join(before.application, 'outside'))
  writeFileSync(join(f.payload, CUA_MANIFEST), JSON.stringify(f.manifest))
  expect(() => { stageCuaHelperPayload(f.payload, join(f.root, 'consumer'), npmPayload) }).toThrow()
})

it('keeps company signing outside pull-request release rehearsals', () => {
  const workflow = readFileSync(resolve('.github/workflows/cua-helper-package-macos.yml'), 'utf8')
  expect(workflow).toContain('workflow_dispatch:')
  expect(workflow).toContain('workflow_call:')
  expect(workflow).not.toContain('pull_request:')
  expect(workflow).toContain('dsh-mac-package-trial')
  const release = readFileSync(resolve('.github/workflows/release-publish.yml'), 'utf8')
  expect(release).toContain('needs: [cua-helper-macos, cua-helper-windows]')
  expect(release).toContain('scripts/cua-helper/stage.ts --from dist/cua-helper/extracted')
  expect(readFileSync(resolve('.github/workflows/release.yml'), 'utf8')).not.toContain('cua-helper-package-macos.yml')
})

it.skipIf(process.platform === 'win32')('retains the original build commit and version when consuming identical helper sources', () => {
  const f = fixture()
  f.manifest.version = '0.9.0'
  f.manifest.commit = 'c'.repeat(40)
  writeFileSync(join(f.payload, CUA_MANIFEST), JSON.stringify(f.manifest))
  const consumer = join(f.root, 'consumer')
  stageCuaHelperPayload(f.payload, consumer, npmPayload)
  expect(JSON.parse(readFileSync(join(consumer, CUA_MANIFEST), 'utf8'))).toEqual(f.manifest)
})
