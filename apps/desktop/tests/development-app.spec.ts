/** macOS development bundle preparation, signing and cold-start arguments. */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as focusPatch from '../packaging/electron-focus-patch/patch.ts'
import { developmentLauncher, prepareDevelopmentApp } from '../scripts/development-app.ts'

vi.mock('node:child_process', { spy: true })

it.skipIf(process.platform === 'win32')('passes literal workspace paths and cold-start settings to Electron', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-development-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const bundle = join(root, "Harness ' $(false).app")
  const binary = join(bundle, 'Contents', 'MacOS', 'Electron')
  mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$DSH_HOME" "$DSH_DESKTOP_DEV_APP" "$DSH_DESKTOP_OPEN_DEVTOOLS" "$@"\n', { mode: 0o755 })
  const launcher = join(root, 'launcher')
  const home = join(root, "home ' $(false)")
  writeFileSync(launcher, developmentLauncher({ electron: binary, arch: 'arm64', appRoot: root, directory: root,
    home, userData: join(root, 'browser data'), mainPort: 9229, rendererPort: 9222, hostPort: 9230, openDevtools: '0' }, bundle))
  const result = execFileSync('/bin/sh', [launcher, '--test-launch-argument'], { encoding: 'utf8' })
  expect(result.trimEnd().split('\n')).toEqual([home, '1', '0', '--inspect=127.0.0.1:9229',
    '--remote-debugging-port=9222', `--user-data-dir=${join(root, 'browser data')}`, root, '--test-launch-argument'])
})

function developmentBundle() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-development-app-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const source = join(root, 'Electron.app')
  const bundle = join(root, 'Harness Dev.app')
  mkdirSync(join(source, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(source, 'Contents', 'Resources'))
  writeFileSync(join(source, 'Contents', 'Info.plist'), '<plist/>')
  const sign = vi.fn()
  const exec = vi.mocked(execFileSync).mockImplementation((command) => {
    if (command === '/usr/bin/ditto') cpSync(source, bundle, { recursive: true })
    if (command === '/usr/bin/codesign') sign()
    return Buffer.alloc(0)
  })
  onTestFinished(() => { exec.mockRestore() })
  const patch = vi.spyOn(focusPatch, 'patchElectronBinary').mockImplementation(file => file)
  onTestFinished(() => { patch.mockRestore() })
  const prepare = (arch: string) => prepareDevelopmentApp({
    electron: join(source, 'Contents', 'MacOS', 'Electron'), arch, appRoot: root, directory: root,
    home: root, userData: join(root, 'user-data'), mainPort: 9229, rendererPort: 9222, hostPort: 9230, openDevtools: '0',
  })
  return { bundle, prepare, patch, sign }
}

it('reuses the signed bundle only for the same Electron architecture and an existing launcher', () => {
  const { bundle, prepare, patch, sign } = developmentBundle()
  const launcher = prepare('arm64')
  expect(prepare('arm64')).toBe(launcher)
  expect(sign).toHaveBeenCalledTimes(1)
  prepare('x64')
  rmSync(bundle, { recursive: true })
  prepare('x64')
  expect(patch.mock.calls.map(([, , arch]) => arch)).toEqual(['arm64', 'x64', 'x64'])
  expect(sign).toHaveBeenCalledTimes(3)
})

it('retries signing after a failed first launch', () => {
  const { prepare, sign } = developmentBundle()
  sign.mockImplementationOnce(() => { throw new Error('signing failed') })
  expect(() => prepare('arm64')).toThrow('signing failed')
  prepare('arm64')
  expect(sign).toHaveBeenCalledTimes(2)
})

it.each(['arm64', 'x64'])('rebuilds for %s after signing a replacement bundle fails', (retryArch) => {
  const { prepare, sign } = developmentBundle()
  prepare('arm64')
  sign.mockImplementationOnce(() => { throw new Error('signing failed') })
  expect(() => prepare('x64')).toThrow('signing failed')
  const launcher = prepare(retryArch)
  expect(prepare(retryArch)).toBe(launcher)
  expect(sign).toHaveBeenCalledTimes(3)
})
