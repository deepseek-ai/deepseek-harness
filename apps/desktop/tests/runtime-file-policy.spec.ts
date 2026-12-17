import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { desktopRuntimeFileExclusion } from '../scripts/runtime-file-policy.ts'
import { verifyDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const windows = { platform: 'win32' as const, arch: 'x64' }

it.each(['sharp', '@img/sharp-linux-x64', 'plugin/node_modules/@img/sharp-libvips-linux-x64'])('replaces %s only in the Linux x64 payload', (path) => {
  expect(desktopRuntimeFileExclusion(path, { platform: 'linux', arch: 'x64' }, 'linux-x64-glibc')).toBeDefined()
  expect(desktopRuntimeFileExclusion(path, windows, 'win32-x64')).toBeUndefined()
})

it.each(['x64', 'arm64'])('omits the %s Koffi import library and keeps the native binding', (arch) => {
  const prefix = `@koromix/koffi-win32-${arch}/win32_${arch}/koffi.`
  expect(desktopRuntimeFileExclusion(prefix + 'lib', { platform: 'win32', arch }, 'win32-' + arch)).toBeDefined()
  expect(desktopRuntimeFileExclusion(prefix + 'node', { platform: 'win32', arch }, 'win32-' + arch)).toBeUndefined()
})

it('omits development artifacts while preserving executable modules, assets and license files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-file-policy-'))
  const source = join(root, 'source')
  const output = join(root, 'output')
  const removed = [
    'example/index.d.ts', 'example/index.d.mts', 'example/index.d.cts',
    'example/index.js.map', 'example/index.mjs.map', 'example/index.cjs.map',
    'example/style.css.map', 'example/index.d.ts.map', 'example/index.d.mts.map',
    'example/index.d.cts.map', 'example/tsconfig.tsbuildinfo',
    'fs-ext/build/Release/obj/fs_ext/native.obj', 'fs-ext/build/Release/fs_ext.pdb',
    'fs-ext/build/Release/fs_ext.lib', 'fs-ext/build/Release/fs_ext.exp',
    'fs-ext/build/Release/fs_ext.iobj', 'fs-ext/build/Release/fs_ext.ipdb',
    'fs-ext/build/binding.sln', 'fs-ext/build/config.gypi',
    'fs-ext/build/fs_ext.vcxproj', 'fs-ext/build/fs_ext.vcxproj.filters',
    'node-pty/prebuilds/win32-arm64/conpty.node',
    'node-pty/prebuilds/linux-x64/pty.node', 'node-pty/prebuilds/darwin-x64/pty.node',
    'node-pty/prebuilds/win32-x64/conpty.pdb',
    '@koromix/koffi-win32-x64/win32_x64/koffi.lib',
    '@mixmark-io/domino/test/entities.html',
    '@mixmark-io/domino/.yarn/plugins/@yarnpkg/plugin-version.cjs',
    '@mixmark-io/domino/.yarn/versions/release.yml',
    '@deepseek-ai/libreoffice-kit-wasm/assets/soffice.data',
    '@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice',
    '.modules.yaml', '.pnpm-workspace-state-v1.json', '.bin/tool', '.pnpm/cache',
  ]
  const retained = [
    'example/index.js', 'example/index.cjs', 'example/index.mjs', 'example/worker.js',
    'example/source.ts', 'example/src/entry.ts', 'example/test/runtime-fixture.json',
    'example/locale.json', 'example/data.map', 'example/module.wasm',
    'example/package.json', 'example/LICENSE', 'example/NOTICE', 'example/README.md',
    'example/native.lib', 'example/native.obj', 'example/symbols.pdb',
    'fs-ext/build/Release/fs_ext.node', 'fs-ext/build/Release/runtime.dll',
    'node-pty/prebuilds/win32-x64/conpty.node',
    'node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'node-pty/prebuilds/win32-x64/conpty/conpty.dll',
    'node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
    'node-pty/third_party/conpty/win10-x64/OpenConsole.exe',
    '@koromix/koffi-win32-x64/win32_x64/koffi.node',
    '@mixmark-io/domino/lib/HTMLParser.js', '@mixmark-io/domino/lib/EntityParser.js',
    '@mixmark-io/domino/LICENSE', '@mixmark-io/domino/package.json',
    'example/.yarn/runtime.cjs', '@mixmark-io/domino/.yarn-data.json',
    '@img/sharp-win32-x64/lib/libvips-42.dll',
    '@deepseek-ai/libreoffice-kit-win32-x64/bin/dsoffice.exe',
    '@deepseek-ai/libreoffice-kit-win32-x64/sources/core-source.json',
    '@deepseek-ai/libreoffice-kit-win32-x64/licenses/MPL-2.0.txt',
    '@deepseek-ai/dsh/lib/index.js', '@deepseek-ai/dsh/lib/bin.js',
    '@deepseek-ai/dsh-session/lib/index.js',
    '@deepseek-ai/dsh/src/bin.ts', '@deepseek-ai/dsh/docs/architecture.md',
    '@deepseek-ai/dsh/docs/upgrade-guide/v0.2.0/example/guide.md',
    '@deepseek-ai/dsh-session/src/index.ts',
    '@deepseek-ai/dsh-client-ui-chat/src/client/Page.tsx',
  ]
  try {
    const runtime = runtimeFixture(source)
    const modules = join(source, 'node_modules')
    for (const path of [...removed, ...retained]) {
      mkdirSync(join(modules, path, '..'), { recursive: true })
      writeFileSync(join(modules, path), `payload:${path}`)
    }
    cpSync(modules, join(output, 'node_modules'), {
      recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(modules, path), windows, 'win32-x64') === undefined,
    })
    for (const path of removed) expect(existsSync(join(output, 'node_modules', path)), path).toBe(false)
    for (const path of retained) expect(readFileSync(join(output, 'node_modules', path), 'utf8'), path).toBe(`payload:${path}`)
    const sealed = writeDesktopRuntime(output, runtime.release, runtime.sharedPackages.map(entry => entry.name))
    expect(await verifyDesktopRuntime(output, runtime.release.version)).toEqual(sealed)
    expect(readFileSync(join(modules, removed[0]!), 'utf8')).toBe(`payload:${removed[0]}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('applies package-specific rules inside scoped and nested dependency containers', () => {
  expect(desktopRuntimeFileExclusion('outer/node_modules/@mixmark-io/domino/test/data.html', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer/node_modules/@mixmark-io/domino/.yarn/plugin.cjs', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('@mixmark-io/domino/.yarn', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer\\node_modules\\node-pty\\prebuilds\\win32-arm64\\conpty.node', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer/node_modules/unrelated/test/data.html', windows, 'win32-x64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('outer/fs-ext/build/Release/fs_ext.lib', windows, 'win32-x64')).toBeUndefined()
})

it('retains native prebuilds for the selected macOS architecture', () => {
  const mac = { platform: 'darwin' as const, arch: 'arm64' }
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/darwin-arm64/pty.node', mac, 'darwin-arm64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/darwin-x64/pty.node', mac, 'darwin-arm64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/win32-x64/conpty.node', mac, 'darwin-arm64')).toBeDefined()
})

it.each(['arm64', 'x64'])('copies only the %s Computer Use helper from a dual-architecture provider', (arch) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-cua-policy-'))
  try {
    const source = join(root, 'source')
    const output = join(root, 'output')
    const bin = '@deepseek-ai/dsh-cua-macos/native/bin'
    const files = ['current.json', 'generation/DSH Computer Use.app/Contents/MacOS/dsh-cua-native',
      'generation/DSH Computer Use.app/Contents/Helpers/dsh-app-cast-helper']
    for (const cpu of ['arm64', 'x64']) {
      for (const file of files) {
        const path = join(source, bin, `darwin-${cpu}`, file)
        mkdirSync(join(path, '..'), { recursive: true })
        writeFileSync(path, `${cpu}/${file}`)
      }
    }
    const target = { platform: 'darwin' as const, arch }
    cpSync(source, output, {
      recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(source, path), target, `darwin-${arch}`) === undefined,
    })
    expect(readdirSync(join(source, bin)).sort()).toEqual(['darwin-arm64', 'darwin-x64'])
    expect(readdirSync(join(output, bin))).toEqual([`darwin-${arch}`])
    for (const file of files) {
      expect(readFileSync(join(output, bin, `darwin-${arch}`, file), 'utf8')).toBe(`${arch}/${file}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['darwin', 'arm64'], ['darwin', 'x64'],
  ['linux', 'arm64'], ['linux', 'x64'],
  ['win32', 'arm64'], ['win32', 'x64'],
] as const)('copies ConPTY sources only for Windows targets (%s/%s)', (platform, arch) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-conpty-policy-'))
  try {
    const source = join(root, 'source')
    const output = join(root, 'output')
    const prefixes = ['', '@example/outer/node_modules/']
    const conpty = ['arm64', 'x64'].flatMap(cpu => ['conpty.dll', 'OpenConsole.exe'].map(
      file => `node-pty/third_party/conpty/1.25.260303002/win10-${cpu}/${file}`,
    ))
    const native = platform === 'win32'
      ? ['conpty.node', 'conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']
      : ['pty.node', 'spawn-helper']
    const retained = [
      ...native.map(file => `node-pty/prebuilds/${platform}-${arch}/${file}`),
      ...native.map(file => `node-pty/build/Release/${file}`),
      'node-pty/lib/index.js', 'node-pty/LICENSE',
      'node-pty/third_party/conpty-notes/README.md', 'node-pty/third_party/conpty.dll',
      'other/third_party/conpty/conpty.dll',
    ]
    for (const prefix of prefixes) {
      for (const path of [...conpty, ...retained]) {
        mkdirSync(join(source, prefix, path, '..'), { recursive: true })
        writeFileSync(join(source, prefix, path), `payload:${prefix}${path}`)
      }
    }
    cpSync(source, output, {
      recursive: true, dereference: true,
      filter: (path) => {
        const entry = relative(source, path)
        return desktopRuntimeFileExclusion(
          platform === 'win32' ? entry.replaceAll('/', '\\') : entry,
          { platform, arch }, `${platform}-${arch}`,
        ) === undefined
      },
    })
    for (const prefix of prefixes) {
      expect(existsSync(join(output, prefix, 'node-pty/third_party/conpty'))).toBe(platform === 'win32')
      for (const path of conpty) {
        expect(existsSync(join(output, prefix, path)), `${prefix}${path}`).toBe(platform === 'win32')
      }
      for (const path of [...retained, ...(platform === 'win32' ? conpty : [])]) {
        expect(readFileSync(join(output, prefix, path), 'utf8')).toBe(`payload:${prefix}${path}`)
      }
      for (const path of conpty) {
        expect(readFileSync(join(source, prefix, path), 'utf8')).toBe(`payload:${prefix}${path}`)
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['linux', 'x64', 'linux-x64'],
  ['linux', 'arm64', 'wasm'],
  ['freebsd', 'x64', 'wasm'],
] as const)('retains only the selected Office engine for %s/%s', (platform, arch, engine) => {
  for (const candidate of ['linux-x64', 'darwin-arm64', 'wasm']) {
    const omitted = desktopRuntimeFileExclusion(
      `@deepseek-ai/libreoffice-kit-${candidate}/prebuilds.json`, { platform, arch }, engine,
    )
    expect(omitted === undefined).toBe(candidate === engine)
  }
})
