import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execa } from 'execa'
import yaml from 'js-yaml'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DESKTOP_PACKAGES_DIR, DESKTOP_PACKAGE_SET_FILE } from '../src/core-package-set.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { resolveDesktopPaths } from '../src/paths.ts'
import { createDevelopmentProjectMetadata, createPluginProfile, createRuntimeProjectMetadata, DesktopProjectManager } from '../src/project-manager.ts'
import { readProfileManifest, writeProfileManifest, readProfilePlugins } from '@deepseek-ai/dsh-app-boot'
import { pnpmCommand } from '../../../scripts/release/process.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const roots: string[] = []
function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-test-'))
  roots.push(root)
  return root
}
function seedPlugin(manager: DesktopProjectManager): void {
  const path = join(manager.paths.profile, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    dependencies: Record<string, string>
    dsh: { profile: { bundles: string[] } }
  }
  manifest.dependencies.plugin = '1.0.0'
  manifest.dsh.profile.bundles.push('plugin')
  writeFileSync(path, JSON.stringify(manifest))
  const directory = join(manager.paths.profile, 'node_modules/plugin')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'plugin', version: '1.0.0', dsh: { bundle: { patch: 'bundle.yml' } } }))
  writeFileSync(join(directory, 'bundle.yml'), '[]\n')
}
function plugins(manager: DesktopProjectManager) {
  return readProfilePlugins({ binName: 'dsh', profileDir: manager.paths.profile,
    installAnchor: join(manager.runtime.dsh, 'node_modules/@deepseek-ai/dsh/package.json') }).dependencies
    .map(({ name, version, enabled }) => ({ name, version, enabled }))
}
function setup(): { root: string; manager: DesktopProjectManager } {
  const root = temporaryRoot()
  const dsh = join(root, 'resources', 'dsh')
  runtimeFixture(dsh)
  return { root, manager: new DesktopProjectManager(resolveDesktopPaths(join(root, '.dsh')), { dsh }) }
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop external plugin profile', () => {
  it('preserves installed packages, profile state, and the lockfile when preparing a launch', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const profile = manager.paths.profile
    const name = '@deepseek-ai/dsh-web-app'
    const path = join(profile, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    const manifestPath = join(profile, 'package.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
    manifest.dependencies[name] = '1.0.0'
    writeFileSync(manifestPath, JSON.stringify(manifest))
    writeFileSync(join(profile, 'desktop-runtime-state.json'), JSON.stringify({ links: [] }))
    writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    const files = [
      'package.json',
      'pnpm-workspace.yaml',
      'desktop-runtime-state.json',
      'pnpm-lock.yaml',
      `node_modules/${name}/package.json`,
      'node_modules/plugin/package.json',
      'node_modules/plugin/bundle.yml',
    ]
    const before = files.map(file => readFileSync(join(profile, file), 'utf8'))

    await expect(manager.applyRelease()).resolves.toBeUndefined()

    expect(files.map(file => readFileSync(join(profile, file), 'utf8'))).toEqual(before)
    expect(lstatSync(path).isDirectory()).toBe(true)
    expect(lstatSync(join(profile, 'node_modules/plugin')).isDirectory()).toBe(true)
  })
  it('reuses plugin files without scanning manifests and can disable them', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const manifest = join(manager.paths.profile, 'node_modules/plugin/package.json')
    writeFileSync(manifest, '{broken')
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    await manager.disableAllPlugins()
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    expect(readFileSync(manifest, 'utf8')).toBe('{broken')
  })

  it('disables every third-party bundle without reading a broken plugin patch declaration', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const patch = join(manager.paths.profile, 'node_modules/plugin/bundle.yml')
    unlinkSync(patch)
    await manager.disableAllPlugins()
    expect((JSON.parse(readFileSync(join(manager.paths.profile, 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }).dsh.profile.bundles).not.toContain('plugin')
    expect(existsSync(join(manager.paths.profile, 'node_modules/plugin/package.json'))).toBe(true)
    await expect(manager.applyRelease()).resolves.toBeUndefined()
  })

  it('disables plugins before runtime initialization and backs up the patch while preserving package files', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const patch = join(manager.paths.profile, 'cordis.patch.yml')
    writeFileSync(patch, ': broken')
    const uninitialized = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh: 'missing-runtime' })
    const backupPath = await uninitialized.disableAllPlugins()
    expect(existsSync(patch)).toBe(false)
    const backups = readdirSync(manager.paths.profile).filter(name => name.startsWith('cordis.patch.yml.bak-'))
    expect(backups).toHaveLength(1)
    expect(backupPath).toBe(join(manager.paths.profile, backups[0]!))
    expect(readFileSync(join(manager.paths.profile, backups[0]!), 'utf8')).toBe(': broken')
    expect(existsSync(join(manager.paths.profile, 'node_modules/plugin/package.json'))).toBe(true)
    const manifest = JSON.parse(readFileSync(join(manager.paths.profile, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies.plugin).toBe('1.0.0')
    expect(manifest.dsh.profile.bundles).not.toContain('plugin')
    expect(manifest.dsh.profile.bundles).toContain('@deepseek-ai/dsh-web-app')
    await manager.applyRelease()
    expect(readFileSync(patch, 'utf8')).toContain('[]')
  })

  it('needs no runtime or package manifest when no plugins have been installed', async () => {
    const { manager } = setup()
    await expect(manager.disableAllPlugins()).resolves.toBeUndefined()
    expect(existsSync(join(manager.paths.profile, 'package.json'))).toBe(false)
    expect(existsSync(manager.paths.lock)).toBe(false)
  })

  it('reports invalid profile JSON without replacing it', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const path = join(manager.paths.profile, 'package.json')
    writeFileSync(path, '{broken')
    await expect(manager.disableAllPlugins()).rejects.toThrow()
    expect(readFileSync(path, 'utf8')).toBe('{broken')
    expect(existsSync(manager.paths.lock)).toBe(false)
  })

  it('initializes the same pnpm settings as a Web profile without a Desktop build allowlist', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    expect(readFileSync(join(manager.paths.profile, 'pnpm-workspace.yaml'), 'utf8'))
      .toBe('packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  })

  it('opens a linked profile and migrates only the generated pnpm defaults', async () => {
    const { root, manager } = setup()
    const target = join(root, 'linked-profile')
    mkdirSync(target)
    mkdirSync(join(manager.paths.profile, '..'), { recursive: true })
    symlinkSync(target, manager.paths.profile, process.platform === 'win32' ? 'junction' : 'dir')
    await manager.applyRelease()
    const path = join(target, 'pnpm-workspace.yaml')
    const defaults = readFileSync(path, 'utf8')
    writeFileSync(path, `${defaults}strictDepBuilds: true\nallowBuilds:\n  node-pty: true\n  koffi: true\n  fs-ext: true\n  "@deepseek-ai/dsh-subprocess-local": true\n  '@google/genai': false\n  protobufjs: false\n  node-addon-require-builtin: false\n`)
    await manager.applyRelease()
    expect(readFileSync(path, 'utf8')).toBe(defaults)
    const custom = `${defaults}allowBuilds:\n  my-plugin: true\n`
    writeFileSync(path, custom)
    await manager.applyRelease()
    expect(readFileSync(path, 'utf8')).toBe(custom)
  })

  it('reports damaged application metadata as a reinstall failure', async () => {
    const { manager } = setup()
    writeFileSync(join(manager.runtime.dsh, 'desktop-runtime.json'), '{broken')
    await expect(manager.applyRelease()).rejects.toThrow()
  })

  it('preserves unknown files when initializing a profile', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    writeFileSync(join(manager.paths.profile, '.DS_Store'), 'metadata')
    writeFileSync(join(manager.paths.profile, 'user-file'), 'retain')
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    expect(readFileSync(join(manager.paths.profile, '.DS_Store'), 'utf8')).toBe('metadata')
    expect(readFileSync(join(manager.paths.profile, 'user-file'), 'utf8')).toBe('retain')
    expect(readFileSync(join(manager.paths.profile, 'cordis.patch.yml'), 'utf8')).toContain('[]')
    expect(existsSync(join(manager.paths.profile, 'desktop-runtime-state.json'))).toBe(false)
  })

  it('initializes and restarts offline without executing pnpm', async () => {
    const { manager } = setup()
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    expect(plugins(manager)).toEqual([])
    expect(JSON.parse(readFileSync(join(manager.paths.profile, 'package.json'), 'utf8'))).toMatchObject({ dependencies: {} })
  })

  it.skipIf(process.platform !== 'win32')('reuses the profile when the launch path changes only Windows letter casing', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const relaunched = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh: manager.runtime.dsh.toUpperCase() })
    await expect(relaunched.applyRelease()).resolves.toBeUndefined()
  })

  it.each(['changed', 'same-size', 'extra', 'missing'])('starts and reuses a profile without checking %s runtime bytes', async (operation) => {
    const { manager } = setup()
    if (operation === 'changed') writeFileSync(join(manager.runtime.dsh, 'package.json'), '{}')
    if (operation === 'same-size') writeFileSync(join(manager.runtime.dsh, 'package.json'), '{"type":"Module"}\n')
    if (operation === 'extra') writeFileSync(join(manager.runtime.dsh, 'extra'), '')
    if (operation === 'missing') unlinkSync(join(manager.runtime.dsh, 'package.json'))
    await expect(manager.applyRelease()).resolves.toBeUndefined()
    const relaunched = new DesktopProjectManager(manager.paths, manager.runtime)
    await expect(relaunched.applyRelease()).resolves.toBeUndefined()
    expect(existsSync(manager.paths.profile)).toBe(true)
  })

  it('keeps plugin files and patches through a compatible release and application relocation', async () => {
    const { root, manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    writeFileSync(join(manager.paths.profile, 'cordis.patch.yml'), '[]\n')
    const nextRoot = join(root, 'relocated', 'dsh')
    runtimeFixture(nextRoot, '1.1.0')
    const next = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh: nextRoot })
    await expect(next.applyRelease()).resolves.toBeUndefined()
    expect(plugins(next)).toEqual(plugins(manager))
    expect(readFileSync(join(manager.paths.profile, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')
    expect(readFileSync(join(manager.paths.profile, 'node_modules/plugin/bundle.yml'), 'utf8')).toBe('[]\n')
  })

  it('preserves plugin files without running pnpm when bundled Node changes', async () => {
    const { root, manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const dsh = join(root, 'new-node')
    runtimeFixture(dsh, '1.1.0', '24.18.0')
    const next = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh })
    await next.applyRelease()
    expect(plugins(next)).toEqual([{ name: 'plugin', version: '1.0.0', enabled: true }])
  })

  it('allows peer version mismatches to reach Host startup and remain available for recovery', async () => {
    const { root, manager } = setup()
    await manager.applyRelease()
    seedPlugin(manager)
    const dsh = join(root, 'next-major')
    runtimeFixture(dsh, '2.0.0')
    const next = new DesktopProjectManager(manager.paths, { ...manager.runtime, dsh })
    await expect(next.applyRelease()).resolves.toBeUndefined()
    await next.disableAllPlugins()
    expect(plugins(next)).toEqual([{ name: 'plugin', version: '1.0.0', enabled: false }])
  })
})

describe.each(['applyRelease', 'disableAllPlugins'] as const)('desktop profile lock during %s', (operation) => {
  it('preserves a live owner lock and leaves the profile untouched', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    const owner = `${String(process.pid)}\n`
    writeFileSync(manager.paths.lock, owner)
    await expect(manager[operation]()).rejects.toThrow('another profile operation is active')
    expect(readFileSync(manager.paths.lock, 'utf8')).toBe(owner)
    expect(readdirSync(manager.paths.profile)).toEqual(['lock'])
  })

  it('reclaims a stale owner lock and releases it after the operation', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    writeFileSync(manager.paths.lock, `${String(process.pid)}\n`)
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process absent'), { code: 'ESRCH' })
    })
    try {
      await expect(manager[operation]()).resolves.toBeUndefined()
      expect(probe).toHaveBeenCalledExactlyOnceWith(process.pid, 0)
      expect(existsSync(manager.paths.lock)).toBe(false)
    } finally {
      probe.mockRestore()
    }
  })

  it.each(['invalid', '0', '-1', '9007199254740992'])('preserves a lock with invalid owner %s', async (owner) => {
    const { manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    writeFileSync(manager.paths.lock, owner)
    await expect(manager[operation]()).rejects.toThrow('another profile operation is active')
    expect(readFileSync(manager.paths.lock, 'utf8')).toBe(owner)
  })

  it('rejects a directory at the lock path', async () => {
    const { manager } = setup()
    mkdirSync(manager.paths.lock, { recursive: true })
    await expect(manager[operation]()).rejects.toThrow('profile lock is not a regular file')
    expect(lstatSync(manager.paths.lock).isDirectory()).toBe(true)
  })

  it('rejects a linked lock without touching its target', async () => {
    const { root, manager } = setup()
    mkdirSync(manager.paths.profile, { recursive: true })
    const target = join(root, 'lock-target')
    mkdirSync(target)
    writeFileSync(join(target, 'sentinel'), 'retain')
    symlinkSync(target, manager.paths.lock, process.platform === 'win32' ? 'junction' : 'dir')
    try {
      await expect(manager[operation]()).rejects.toThrow('profile lock is not a regular file')
      expect(lstatSync(manager.paths.lock).isSymbolicLink()).toBe(true)
      expect(readFileSync(join(target, 'sentinel'), 'utf8')).toBe('retain')
    } finally {
      unlinkSync(manager.paths.lock)
    }
  })
})

describe('desktop link-backend projections', () => {
  it('removes .dsh-module-fallback projections when preparing a launch', async () => {
    const { manager } = setup()
    await manager.applyRelease()
    const profile = manager.paths.profile
    const target = join(profile, 'node_modules', 'my-bundle', 'node_modules', 'bridge')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'package.json'), JSON.stringify({ name: 'bridge', version: '1.0.0' }))
    const owned = join(profile, '.dsh-module-fallback', 'node_modules', 'bridge')
    mkdirSync(dirname(owned), { recursive: true })
    symlinkSync(target, owned, process.platform === 'win32' ? 'junction' : 'dir')
    symlinkSync(owned, join(profile, 'node_modules', 'bridge'), process.platform === 'win32' ? 'junction' : 'dir')

    await manager.applyRelease()

    expect(existsSync(join(profile, '.dsh-module-fallback'))).toBe(false)
    expect(lstatSync(join(profile, 'node_modules', 'bridge'), { throwIfNoEntry: false })).toBeUndefined()
    expect(existsSync(join(target, 'package.json'))).toBe(true)
  })
})


it('adds the Desktop bundle to an existing profile before third-party overrides only once', () => {
  const root = temporaryRoot()
  createPluginProfile(root)
  const manifest = readProfileManifest('test', root)
  writeProfileManifest(root, { ...manifest, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'third-party'] } } })
  createPluginProfile(root)
  createPluginProfile(root)
  expect(readProfileManifest('test', root).dsh?.profile?.bundles).toEqual([
    '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host', 'third-party',
  ])
})

describe('desktop project metadata', () => {
  const release = {
    schemaVersion: 1,
    version: '1.0.0',
    hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    nodeVersion: '24.18.1',
    pnpmVersion: '11.28.5',
  } as const

  function stageTarballs(project: string, entries: ReadonlyArray<readonly [string, string, Buffer]>): void {
    const packages = join(project, DESKTOP_PACKAGES_DIR)
    mkdirSync(packages, { recursive: true })
    const records = [...entries].sort(([left], [right]) => left.localeCompare(right)).map(([name, file, bytes]) => {
      writeFileSync(join(packages, file), bytes)
      return {
        name,
        version: release.version,
        file,
        bytes: bytes.byteLength,
        integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
      }
    })
    writeFileSync(join(project, DESKTOP_PACKAGE_SET_FILE), `${JSON.stringify({ schemaVersion: 1, packages: records })}\n`)
  }

  it.each([true, false])('writes runtime build policy with koffi builds disabled (coreSubprocess=%s)', (coreSubprocess) => {
    const project = temporaryRoot()
    stageTarballs(project, [
      ['@deepseek-ai/dsh', 'dsh.tgz', Buffer.from('dsh')],
      ['@deepseek-ai/dsh-desktop-host', 'desktop-host.tgz', Buffer.from('host')],
      ...(coreSubprocess ? [['@deepseek-ai/dsh-subprocess-local', 'subprocess-local.tgz', Buffer.from('subprocess')] as const] : []),
    ])
    createRuntimeProjectMetadata(project, release)
    const workspace = yaml.load(readFileSync(join(project, 'pnpm-workspace.yaml'), 'utf8')) as {
      nodeLinker: string
      autoInstallPeers: boolean
      overrides: Record<string, string>
      allowBuilds: Record<string, boolean>
    }
    expect(workspace.nodeLinker).toBe('hoisted')
    expect(workspace.autoInstallPeers).toBe(false)
    expect(workspace.allowBuilds).toEqual({
      'node-pty': true,
      koffi: false,
      'fs-ext': true,
      [coreSubprocess ? '@deepseek-ai/dsh-subprocess-local@file:desktop-packages/subprocess-local.tgz' : '@deepseek-ai/dsh-subprocess-local']: true,
      '@google/genai': false,
      protobufjs: false,
      'node-addon-require-builtin': false,
    })
  })

  it('writes development metadata without overrides or a build allowlist', () => {
    const project = temporaryRoot()
    createDevelopmentProjectMetadata(project, release)
    expect(readFileSync(join(project, 'pnpm-workspace.yaml'), 'utf8'))
      .toBe('packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
    expect(JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))).toMatchObject({
      dependencies: { '@deepseek-ai/dsh': '1.0.0', '@deepseek-ai/dsh-desktop-host': '1.0.0' },
    })
  })

  it('installs only the pnpm target OS/CPU koffi package without running koffi install scripts', async () => {
    const root = temporaryRoot()
    const userconfig = join(root, 'npmrc')
    writeFileSync(userconfig, '')
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/KEY|SECRET|TOKEN|PASSWORD/iu.test(key) && !/^(npm|pnpm|corepack)_/iu.test(key)
      && key !== 'NODE_OPTIONS' && key !== 'NODE_PATH'))
    const [pnpm, ...prefix] = pnpmCommand()
    const runPnpm = async (args: string[], cwd: string) => {
      const result = await execa(pnpm, [...prefix, `--config.userconfig=${userconfig}`, ...args], {
        cwd,
        env: {
          ...environment,
          CI: 'true',
          XDG_CACHE_HOME: join(cwd, 'xdg-cache'),
          XDG_DATA_HOME: join(cwd, 'xdg-data'),
          XDG_STATE_HOME: join(cwd, 'xdg-state'),
          XDG_CONFIG_HOME: join(cwd, 'xdg-config'),
        },
        extendEnv: false,
        reject: false,
        timeout: 60_000,
      })
      expect(result.timedOut, result.stderr).toBe(false)
      expect(result.signal, result.stderr).toBeUndefined()
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0)
    }

    const pack = async (directoryName: string, manifest: Record<string, unknown>): Promise<Buffer> => {
      const dir = join(root, 'pack', directoryName)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
      await runPnpm(['pack', '--out', 'package.tgz'], dir)
      return readFileSync(join(dir, 'package.tgz'))
    }

    const dshTgz = await pack('dsh', { name: '@deepseek-ai/dsh', version: release.version, dependencies: { koffi: '3.1.1' } })
    const hostTgz = await pack('desktop-host', { name: '@deepseek-ai/dsh-desktop-host', version: release.version })
    const registryPackages = new Map<string, { manifest: Record<string, unknown>; bytes: Buffer }>()
    for (const [slug, manifest] of [
      ['koffi', {
        name: 'koffi',
        version: '3.1.1',
        scripts: { install: 'node -e "process.exit(1)"' },
        optionalDependencies: {
          '@koromix/koffi-win32-arm64': '3.1.1',
          '@koromix/koffi-win32-x64': '3.1.1',
          '@koromix/koffi-darwin-arm64': '3.1.1',
          '@koromix/koffi-linux-x64': '3.1.1',
        },
      }],
      ['koffi-win32-arm64', { name: '@koromix/koffi-win32-arm64', version: '3.1.1', os: ['win32'], cpu: ['arm64'] }],
      ['koffi-win32-x64', { name: '@koromix/koffi-win32-x64', version: '3.1.1', os: ['win32'], cpu: ['x64'] }],
      ['koffi-darwin-arm64', { name: '@koromix/koffi-darwin-arm64', version: '3.1.1', os: ['darwin'], cpu: ['arm64'] }],
      ['koffi-linux-x64', { name: '@koromix/koffi-linux-x64', version: '3.1.1', os: ['linux'], cpu: ['x64'] }],
    ] as const) {
      registryPackages.set(manifest.name, { manifest, bytes: await pack(slug, manifest) })
    }

    const tarballsFetched: string[] = []
    const server = createServer((request, response) => {
      const urlPath = decodeURIComponent(request.url ?? '')
      const isTarball = urlPath.endsWith('.tgz')
      const name = urlPath.slice(1).replace(/\.tgz$/u, '')
      const entry = registryPackages.get(name)
      if (!entry) { response.writeHead(404); response.end(); return }
      if (isTarball) {
        tarballsFetched.push(name)
        response.end(entry.bytes)
        return
      }
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        name,
        'dist-tags': { latest: '3.1.1' },
        versions: {
          '3.1.1': {
            ...entry.manifest,
            dist: {
              tarball: `http://${request.headers.host}/${name}.tgz`,
              integrity: `sha512-${createHash('sha512').update(entry.bytes).digest('base64')}`,
            },
          },
        },
      }))
    })
    onTestFinished(async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
    })
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('fixture registry has no TCP address')

    const project = join(root, 'runtime-project')
    stageTarballs(project, [
      ['@deepseek-ai/dsh', 'dsh.tgz', dshTgz],
      ['@deepseek-ai/dsh-desktop-host', 'desktop-host.tgz', hostTgz],
    ])
    createRuntimeProjectMetadata(project, release)
    const commonArgs = [
      `--config.registry=http://127.0.0.1:${address.port}/`,
      `--config.store-dir=${join(project, 'store')}`,
      '--config.package-import-method=copy',
      '--config.enable-global-virtual-store=false',
      '--config.minimumReleaseAge=0',
    ]
    await runPnpm([...commonArgs, 'install', '--os=win32', '--cpu=arm64', '--lockfile-only'], project)
    await runPnpm([...commonArgs, 'install', '--os=win32', '--cpu=arm64', '--prod', '--frozen-lockfile', '--trust-lockfile'], project)

    expect(tarballsFetched).toEqual(['koffi', '@koromix/koffi-win32-arm64'])
    expect(readdirSync(join(project, 'node_modules', '@koromix'))).toEqual(['koffi-win32-arm64'])
  }, 60_000)
})
