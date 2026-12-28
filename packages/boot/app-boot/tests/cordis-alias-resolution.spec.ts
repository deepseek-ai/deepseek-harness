/** Profile resolution answers either name of an aliased Cordis package pair with the package the other name installed. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ModuleLoader } from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it } from 'vitest'
import { installRuntimeInterception, type RuntimeInterception } from '../src/profile-resolution/resolver.ts'
import {
  createRuntimeResolution, type Profile, type ProfileLayer, type ProfileRuntimeResolution, type RuntimeResolution,
} from '../src/profile.ts'

const roots: string[] = []
const registrations: RuntimeInterception[] = []

afterEach(() => {
  for (const registration of registrations.splice(0).reverse()) registration.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** Write a dual-format package with a `./sub` export whose exports carry `marker`, and return its manifest path. */
function pkg(dir: string, name: string, marker: number, manifest: Record<string, unknown> = {}): string {
  file(join(dir, 'package.json'), JSON.stringify({
    name, version: `${String(marker)}.0.0`, type: 'module',
    exports: {
      '.': { import: './index.js', require: './index.cjs' },
      './sub': { import: './sub.js', require: './sub.cjs' },
    },
    ...manifest,
  }))
  for (const entry of ['index', 'sub']) {
    file(join(dir, `${entry}.js`), `export const marker = ${String(marker)}\n`)
    file(join(dir, `${entry}.cjs`), `module.exports = { marker: ${String(marker)} }\n`)
  }
  return join(dir, 'package.json')
}

function link(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}

function resolveFrom(specifier: string, parentURL: string): string {
  const loader = ModuleLoader.fromInternal()
  if (loader === undefined) throw new Error('the test needs the Node module loader')
  return loader.version === 'v2'
    ? loader.resolveSync(parentURL, { specifier, attributes: {} }).url
    : loader.resolveSync(specifier, parentURL, {}).url
}

async function importFrom(specifier: string, parentURL: string): Promise<unknown> {
  const loader = ModuleLoader.fromInternal()
  if (loader === undefined) throw new Error('the test needs the Node module loader')
  return await loader.import(specifier, parentURL, {})
}

/**
 * An installation that declares the Cordis core and the timer plugin under `declared` names, each installed at the
 * directory of its declared name, and an empty profile named `web`. `root` stands for the Harness home.
 */
function world(declared: { core: string; timer: string }) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-cordis-alias-')))
  roots.push(root)
  const installDir = join(root, 'install')
  const installAnchor = pkg(installDir, '@deepseek-ai/dsh', 0, {
    dependencies: { [declared.core]: 'npm:@deepseek-ai/cordis@*', [declared.timer]: 'npm:@deepseek-ai/cordis-plugin-timer@*' },
  })
  const core = join(installDir, 'node_modules', declared.core)
  pkg(core, '@deepseek-ai/cordis', 1)
  const timer = join(installDir, 'node_modules', declared.timer)
  pkg(timer, '@deepseek-ai/cordis-plugin-timer', 2)
  const profileDir = join(root, 'profiles', 'web')
  file(join(profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true }))
  const profile: Profile = {
    name: 'web', dir: profileDir, layers: [], skippedBundles: [],
    patchPath: join(profileDir, 'cordis.patch.yml'), patches: [],
  }
  const compute = async (layers: ProfileLayer[] = []): Promise<ProfileRuntimeResolution> => await createRuntimeResolution({
    installAnchor, home: root, profile: { ...profile, layers },
  })
  return { root, installDir, core, timer, profileDir, profile, compute }
}

function install(resolution: RuntimeResolution): RuntimeInterception {
  const registration = installRuntimeInterception(resolution)
  registrations.push(registration)
  return registration
}

/** Every request form, under either name, from one importer reaches the same file and module instance. */
async function expectOnePackage(
  registration: RuntimeInterception, importer: string, names: readonly string[], dir: string, marker: number,
): Promise<void> {
  const require = createRequire(join(importer, 'entry.cjs'))
  const parent = pathToFileURL(join(importer, 'entry.mjs')).href
  const namespaces: unknown[] = []
  const exports: unknown[] = []
  for (const name of names) {
    expect(resolveFrom(name, parent), name).toBe(pathToFileURL(join(dir, 'index.js')).href)
    expect(resolveFrom(`${name}/sub`, parent), name).toBe(pathToFileURL(join(dir, 'sub.js')).href)
    expect(require.resolve(name), name).toBe(join(dir, 'index.cjs'))
    expect(require.resolve(`${name}/sub`), name).toBe(join(dir, 'sub.cjs'))
    expect(registration.packageDir(name, parent), name).toBe(dir)
    namespaces.push(await importFrom(name, parent))
    exports.push(require(name))
  }
  expect(namespaces[0]).toMatchObject({ marker })
  expect(exports[0]).toEqual({ marker })
  for (const namespace of namespaces) expect(namespace).toBe(namespaces[0])
  for (const value of exports) expect(value).toBe(exports[0])
}

describe('aliased Cordis package names', { concurrent: false }, () => {
  it.each([
    ['published', { core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' }],
    ['upstream', { core: 'cordis', timer: '@cordisjs/timer' }],
  ] as const)('answers both names when the installation declares the %s names', async (_kind, declared) => {
    const w = world(declared)
    const registration = install(await w.compute())
    const plugin = join(w.profileDir, 'node_modules', 'plugin')
    pkg(plugin, 'plugin', 9)
    for (const importer of [w.profileDir, plugin]) {
      await expectOnePackage(registration, importer, ['cordis', '@deepseek-ai/cordis'], w.core, 1)
      await expectOnePackage(registration, importer, ['@cordisjs/timer', '@deepseek-ai/cordis-plugin-timer'], w.timer, 2)
    }
  })

  it('keeps an entry of the requested name ahead of the entry of its alias', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const upstream = join(w.installDir, 'node_modules', 'cordis')
    pkg(upstream, 'cordis', 3)
    pkg(w.installDir, '@deepseek-ai/dsh', 0, {
      dependencies: { '@deepseek-ai/cordis': '*', 'cordis': '*', '@deepseek-ai/cordis-plugin-timer': '*' },
    })
    const registration = install(await w.compute())
    await expectOnePackage(registration, w.profileDir, ['cordis'], upstream, 3)
    await expectOnePackage(registration, w.profileDir, ['@deepseek-ai/cordis'], w.core, 1)
  })

  it('leaves names without a pair and the Loader to Node', async () => {
    const w = world({ core: 'cordis', timer: '@cordisjs/timer' })
    pkg(join(w.installDir, 'node_modules', '@deepseek-ai', 'cordis-plugin-loader'), '@deepseek-ai/cordis-plugin-loader', 4)
    pkg(w.installDir, '@deepseek-ai/dsh', 0, {
      dependencies: { 'cordis': '*', '@cordisjs/timer': '*', '@deepseek-ai/cordis-plugin-loader': '*' },
    })
    install(await w.compute())
    const parent = pathToFileURL(join(w.profileDir, 'entry.mjs')).href
    expect(() => resolveFrom('@cordisjs/loader', parent)).toThrow(expect.objectContaining({ code: 'ERR_MODULE_NOT_FOUND' }))
    expect(() => createRequire(join(w.profileDir, 'entry.cjs')).resolve('@cordisjs/loader'))
      .toThrow(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }))
  })

  it('answers the other name from a profile-local package of the profile itself', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const local = join(w.profileDir, 'node_modules', 'cordis')
    pkg(local, '@deepseek-ai/cordis', 5)
    file(join(w.profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web', private: true, dependencies: { cordis: 'npm:@deepseek-ai/cordis@*' },
    }))
    const registration = install(await w.compute())
    await expectOnePackage(registration, w.profileDir, ['cordis', '@deepseek-ai/cordis'], local, 5)
    // A lookup with explicit conditions is answered the same way without memoizing its route.
    const cjs = (createRequire(import.meta.url)('node-addon-require-builtin') as { requireBuiltin(id: string): unknown })
      .requireBuiltin('internal/modules/cjs/loader') as {
      Module: {
        new(id?: string): { filename?: string; paths?: string[] }
        _nodeModulePaths(path: string): string[]
        _resolveFilename(request: string, parent: object, isMain: boolean, options: { conditions: Set<string> }): string
      }
    }
    const parentFile = join(w.profileDir, 'conditional-entry.cjs')
    const parent = new cjs.Module(parentFile)
    parent.filename = parentFile
    parent.paths = cjs.Module._nodeModulePaths(w.profileDir)
    expect(cjs.Module._resolveFilename('@deepseek-ai/cordis', parent, false, { conditions: new Set(['node', 'require']) }))
      .toBe(join(local, 'index.cjs'))
  })

  it('occupies a linked plugin peer declared under the other name', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const linkedRoot = join(w.root, 'work', 'my-plugin')
    file(join(linkedRoot, 'package.json'), JSON.stringify({
      name: 'my-plugin', version: '30.0.0', type: 'module',
      peerDependencies: { cordis: 'npm:@deepseek-ai/cordis@*' },
      devDependencies: { cordis: 'npm:@deepseek-ai/cordis@*' },
    }))
    // The devDependency copy a type checker needs is never loaded.
    pkg(join(linkedRoot, 'node_modules', 'cordis'), '@deepseek-ai/cordis', 21)
    link(linkedRoot, join(w.profileDir, 'node_modules', 'my-plugin'))
    file(join(w.profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web', private: true, dependencies: { 'my-plugin': '*' },
    }))
    const registration = install(await w.compute())
    await expectOnePackage(registration, linkedRoot, ['cordis', '@deepseek-ai/cordis'], w.core, 1)
  })

  it('requires a restart for a successor that installs the other name of a profile-local package', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const manifest = (dependencies: Record<string, string>): void => {
      file(join(w.profileDir, 'package.json'), JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies }))
    }
    pkg(join(w.profileDir, 'node_modules', '@cordisjs', 'hmr'), '@deepseek-ai/cordis-plugin-hmr', 24)
    manifest({ '@cordisjs/hmr': 'npm:@deepseek-ai/cordis-plugin-hmr@*' })
    const registration = install(await w.compute())
    pkg(join(w.profileDir, 'node_modules', '@deepseek-ai', 'cordis-plugin-hmr'), '@deepseek-ai/cordis-plugin-hmr', 25)
    manifest({ '@cordisjs/hmr': 'npm:@deepseek-ai/cordis-plugin-hmr@*', '@deepseek-ai/cordis-plugin-hmr': '*' })
    await expect(w.compute().then((next) => { registration.replace(next) }))
      .rejects.toThrow('overriding "@deepseek-ai/cordis-plugin-hmr" locally requires a process restart')
  })

  it('answers both names from the own copy of a linked plugin that declares no peer', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const linkedRoot = join(w.root, 'work', 'my-plugin')
    file(join(linkedRoot, 'package.json'), JSON.stringify({
      name: 'my-plugin', version: '30.0.0', type: 'module', dependencies: { cordis: 'npm:@deepseek-ai/cordis@*' },
    }))
    const own = join(linkedRoot, 'node_modules', 'cordis')
    pkg(own, '@deepseek-ai/cordis', 22)
    link(linkedRoot, join(w.profileDir, 'node_modules', 'my-plugin'))
    file(join(w.profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web', private: true, dependencies: { 'my-plugin': '*' },
    }))
    const registration = install(await w.compute())
    await expectOnePackage(registration, linkedRoot, ['cordis', '@deepseek-ai/cordis'], own, 22)
  })

  it('answers both names from the own copy of a linked plugin when no entry supplies the pair', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const linkedRoot = join(w.root, 'work', 'my-plugin')
    file(join(linkedRoot, 'package.json'), JSON.stringify({
      name: 'my-plugin', version: '30.0.0', type: 'module', dependencies: { '@cordisjs/hmr': 'npm:@deepseek-ai/cordis-plugin-hmr@*' },
    }))
    const own = join(linkedRoot, 'node_modules', '@cordisjs', 'hmr')
    pkg(own, '@deepseek-ai/cordis-plugin-hmr', 23)
    link(linkedRoot, join(w.profileDir, 'node_modules', 'my-plugin'))
    file(join(w.profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web', private: true, dependencies: { 'my-plugin': '*' },
    }))
    const registration = install(await w.compute())
    await expectOnePackage(registration, linkedRoot, ['@cordisjs/hmr', '@deepseek-ai/cordis-plugin-hmr'], own, 23)
    // A pair with no copy under either name stays missing.
    expect(() => resolveFrom('@cordisjs/include', pathToFileURL(join(linkedRoot, 'entry.mjs')).href))
      .toThrow(expect.objectContaining({ code: 'ERR_MODULE_NOT_FOUND' }))
  })

  it('binds a row naming the other name to the bundle that declares the package', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const bundleDir = join(w.profileDir, 'node_modules', 'my-bundle')
    pkg(bundleDir, 'my-bundle', 6, { dependencies: { '@cordisjs/timer': 'npm:@deepseek-ai/cordis-plugin-timer@*' } })
    const bundled = join(bundleDir, 'node_modules', '@cordisjs', 'timer')
    pkg(bundled, '@deepseek-ai/cordis-plugin-timer', 7)
    const layer: ProfileLayer = {
      packageName: 'my-bundle', packageDir: bundleDir, patchPaths: [],
      patches: [{ insert: [{ id: 'timer', name: '@deepseek-ai/cordis-plugin-timer' }] }],
    }
    const resolution = await w.compute([layer])
    expect(resolution.bundlePlugins).toEqual([{ name: '@cordisjs/timer', bundleDir }])
    const registration = install(resolution)
    const tree = pathToFileURL(w.profileDir).href + '/'
    for (const name of ['@deepseek-ai/cordis-plugin-timer', '@cordisjs/timer']) {
      expect(resolveFrom(name, tree), name).toBe(pathToFileURL(join(bundled, 'index.js')).href)
      expect(registration.packageDir(name, tree), name).toBe(bundled)
    }
  })

  it.each([
    ['the published name for a row naming the upstream name', '@deepseek-ai/cordis-plugin-timer', '@cordisjs/timer'],
    ['the upstream name for a row naming the published name', '@cordisjs/timer', '@deepseek-ai/cordis-plugin-timer'],
  ])('routes a bound row to the installation entry when its bundle declares %s', async (_case, declared, row) => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const bundleDir = join(w.profileDir, 'node_modules', 'my-bundle')
    pkg(bundleDir, 'my-bundle', 6, { dependencies: { [declared]: '*' } })
    const layer: ProfileLayer = {
      packageName: 'my-bundle', packageDir: bundleDir, patchPaths: [], patches: [{ insert: [{ id: 'timer', name: row }] }],
    }
    const registration = install(await w.compute([layer]))
    const tree = pathToFileURL(w.profileDir).href + '/'
    expect(resolveFrom(row, tree)).toBe(pathToFileURL(join(w.timer, 'index.js')).href)
    expect(registration.packageDir(row, tree)).toBe(w.timer)
  })

  it('resolves a package import target under the other name', async () => {
    const w = world({ core: 'cordis', timer: '@cordisjs/timer' })
    const plugin = join(w.profileDir, 'node_modules', 'plugin')
    pkg(plugin, 'plugin', 9, { imports: { '#core': '@deepseek-ai/cordis' } })
    install(await w.compute())
    expect(createRequire(join(plugin, 'entry.cjs')).resolve('#core')).toBe(join(w.core, 'index.cjs'))
    expect(resolveFrom('#core', pathToFileURL(join(plugin, 'entry.mjs')).href)).toBe(pathToFileURL(join(w.core, 'index.js')).href)
  })

  it('binds both names of a pair once and reports a later bundle that reaches another copy', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const bundle = (name: string, declared: string, marker: number): ProfileLayer => {
      const packageDir = join(w.profileDir, 'node_modules', name)
      pkg(packageDir, name, marker, { dependencies: { [declared]: '*' } })
      pkg(join(packageDir, 'node_modules', declared), '@deepseek-ai/cordis-plugin-timer', marker)
      return { packageName: name, packageDir, patchPaths: [], patches: [{ insert: [{ id: name, name: declared }] }] }
    }
    const first = bundle('first-bundle', '@cordisjs/timer', 7)
    const later = bundle('later-bundle', '@deepseek-ai/cordis-plugin-timer', 8)
    const resolution = await w.compute([first, later])
    expect(resolution.bundlePlugins).toEqual([{ name: '@cordisjs/timer', bundleDir: first.packageDir }])
    expect(resolution.bundlePluginWarnings).toEqual([expect.stringContaining(
      `bundle "later-bundle" resolves plugin "@deepseek-ai/cordis-plugin-timer" to ${join(later.packageDir, 'node_modules', '@deepseek-ai', 'cordis-plugin-timer')}`,
    )])
    const registration = install(resolution)
    const tree = pathToFileURL(w.profileDir).href + '/'
    expect(registration.packageDir('@deepseek-ai/cordis-plugin-timer', tree))
      .toBe(join(first.packageDir, 'node_modules', '@cordisjs', 'timer'))
  })

  it('keeps a nearer copy of the requested name ahead of a profile-local copy of the other name', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const local = join(w.profileDir, 'node_modules', 'cordis')
    pkg(local, '@deepseek-ai/cordis', 5)
    file(join(w.profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web', private: true, dependencies: { cordis: 'npm:@deepseek-ai/cordis@*' },
    }))
    const plugin = join(w.profileDir, 'node_modules', 'plugin')
    pkg(plugin, 'plugin', 9)
    const nested = join(plugin, 'node_modules', '@deepseek-ai', 'cordis')
    pkg(nested, '@deepseek-ai/cordis', 11)
    const registration = install(await w.compute())
    await expectOnePackage(registration, plugin, ['@deepseek-ai/cordis'], nested, 11)
    await expectOnePackage(registration, w.profileDir, ['cordis', '@deepseek-ai/cordis'], local, 5)
  })

  it('answers both names from a hoisted copy that the profile does not declare', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const hoisted = join(w.profileDir, 'node_modules', 'cordis')
    pkg(hoisted, '@deepseek-ai/cordis', 12)
    const plugin = join(w.profileDir, 'node_modules', 'plugin')
    pkg(plugin, 'plugin', 9)
    const registration = install(await w.compute())
    await expectOnePackage(registration, plugin, ['cordis', '@deepseek-ai/cordis'], hoisted, 12)
  })

  it('collects no profile entry for the other name of a package the installation supplies', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const bundleDir = join(w.profileDir, 'node_modules', 'my-bundle')
    pkg(bundleDir, 'my-bundle', 6, { dependencies: { cordis: 'npm:@deepseek-ai/cordis@*' } })
    pkg(join(bundleDir, 'node_modules', 'cordis'), '@deepseek-ai/cordis', 13)
    const resolution = await w.compute([{ packageName: 'my-bundle', packageDir: bundleDir, patchPaths: [], patches: [] }])
    expect(resolution.entries.map(entry => entry.name)).not.toContain('cordis')
    const registration = install(resolution)
    const plugin = join(w.profileDir, 'node_modules', 'plugin')
    pkg(plugin, 'plugin', 9)
    await expectOnePackage(registration, plugin, ['cordis', '@deepseek-ai/cordis'], w.core, 1)
  })

  it('requires a restart for a successor that gives the other name its own copy', async () => {
    const w = world({ core: '@deepseek-ai/cordis', timer: '@deepseek-ai/cordis-plugin-timer' })
    const current = await w.compute()
    const registration = install(current)
    const other = join(w.installDir, 'node_modules', 'cordis')
    pkg(other, 'cordis', 14)
    const core = current.entries.find(entry => entry.name === '@deepseek-ai/cordis')
    if (core === undefined) throw new Error('the installation supplies the Cordis core')
    const { profilesDir, profileDir, localPackageNames, entries, linkedRoots } = current
    const successor: RuntimeResolution = {
      profilesDir, profileDir, localPackageNames, linkedRoots, entries: [...entries, { ...core, name: 'cordis', packageDir: other }],
    }
    expect(() => { registration.replace(successor) }).toThrow('replacing "cordis" requires a process restart')
    pkg(join(w.profileDir, 'node_modules', 'cordis'), '@deepseek-ai/cordis', 5)
    file(join(w.profileDir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web', private: true, dependencies: { cordis: 'npm:@deepseek-ai/cordis@*' },
    }))
    expect(() => { registration.replace(current) }).not.toThrow()
    await expect(w.compute().then((next) => { registration.replace(next) }))
      .rejects.toThrow('overriding "cordis" locally requires a process restart')
  })
})
