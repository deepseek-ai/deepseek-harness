/** Exercise the packaged SEA loader with Windows paths and an in-memory native addon cache. */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, win32 } from 'node:path'
import { Script } from 'node:vm'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const pkgRoot = dirname(require.resolve('@yao-pkg/pkg/package.json'))
const bootstrap = new Script(readFileSync(join(pkgRoot, 'prelude/sea-bootstrap.bundle.js'), 'utf8'))
const cacheRoot = 'C:\\cache'
const addon = '/node_modules/example/addon.node'
const content = Buffer.from('native addon')
const manifest = {
  entrypoint: '/snapshot/main.js',
  directories: { '/node_modules/example': ['addon.node'] },
  symlinks: {},
  offsets: { [addon]: [0, content.length] },
  stats: {
    '/node_modules/example': { size: 0, isFile: false, isDirectory: true },
    [addon]: { size: content.length, isFile: true, isDirectory: false },
  },
}

function loadAddon(filename: string) {
  const files = new Map<string, Buffer>()
  const fs = {
    promises: {},
    realpath() {},
    realpathSync() {},
    mkdirSync() {},
    existsSync: (path: string) => files.has(path),
    writeFileSync: (path: string, bytes: Buffer) => files.set(path, bytes),
    renameSync(from: string, to: string) {
      files.set(to, files.get(from)!)
      files.delete(from)
    },
  }
  const runtime = {
    platform: 'win32',
    env: { PKG_NATIVE_CACHE_PATH: cacheRoot },
    argv: ['dsh.exe'],
    emit() {},
    dlopen: (_module: object, path: string) => path,
  }
  // pkg patches these objects in place. Keep the test runner's builtins untouched.
  const modules = { _extensions: {}, runMain() {} }
  bootstrap.runInNewContext({
    Buffer,
    process: runtime,
    require(name: string): unknown {
      switch (name.replace(/^node:/, '')) {
        case 'sea': return { getAsset: () => JSON.stringify(manifest), getRawAsset: () => content }
        case 'vfs': throw new Error('Use the bundled VFS')
        case 'fs': return fs
        case 'path': return win32
        case 'module': return modules
        case 'child_process': return {}
        case 'worker_threads': return { Worker }
        default: return require(name)
      }
    },
  })
  const loaded = runtime.dlopen({}, filename)
  return { loaded, files }
}

it.each(['C', 'D', 'E', 'z', 'V'])('extracts a bundled addon when the working directory is on %s:', (drive) => {
  const filename = win32.resolve(`${drive}:\\workspace`, `/snapshot${addon}`)
  const { loaded, files } = loadAddon(win32.toNamespacedPath(filename))
  expect(win32.relative(cacheRoot, loaded).split(win32.sep)).toEqual(['pkg', expect.any(String), 'example', 'addon.node'])
  expect(files.get(loaded)).toEqual(content)
})

it.each([
  { path: 'D:\\snapshot\\external.node', scenario: 'snapshot prefix on another drive' },
  { path: 'D:\\project\\addon.node', scenario: 'same name outside the snapshot' },
  { path: 'C:\\snapshot\\external.node', scenario: 'default snapshot prefix' },
])('passes unbundled $path directly to the native loader ($scenario)', ({ path }) => {
  const filename = win32.toNamespacedPath(path)
  const { loaded, files } = loadAddon(filename)
  expect(loaded).toBe(filename)
  expect(files.size).toBe(0)
})
