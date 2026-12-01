import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { verifyMaterializedRuntimeFiles } from '../scripts/verify-materialized-runtime-files.ts'
import { DESKTOP_HOST_PACKAGE, DESKTOP_HOST_RUNTIME_FILES } from '../src/core-package-set.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-materialized-files-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const modules = join(root, 'node_modules')
  const hosts = DESKTOP_HOST_RUNTIME_FILES.map(file => join(modules, DESKTOP_HOST_PACKAGE, file))
  const office = join(modules, '@deepseek-ai/libreoffice-kit-wasm/prebuilds.json')
  const helper = join(modules, '@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe')
  for (const file of [...hosts, office]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  }
  return { root, hosts, office, helper }
}

const mac = { platform: 'darwin', arch: 'arm64' } as const
const win = { platform: 'win32', arch: 'x64' } as const

it('requires the Host files and the selected Office engine on macOS, but not a Windows helper', () => {
  const { root, hosts, office } = fixture()
  expect(() => { verifyMaterializedRuntimeFiles(root, mac, 'wasm') }).not.toThrow()
  rmSync(office)
  expect(() => { verifyMaterializedRuntimeFiles(root, mac, 'wasm') }).toThrow('desktop runtime: missing required LibreOffice engine wasm')
  writeFileSync(office, '')
  rmSync(hosts[0]!)
  expect(() => { verifyMaterializedRuntimeFiles(root, mac, 'wasm') }).toThrow(`desktop runtime: missing private Host file ${DESKTOP_HOST_RUNTIME_FILES[0]}`)
})

it.each(['missing', 'directory', 'file'] as const)('requires a regular Windows helper in the materialized runtime (%s)', (kind) => {
  const { root, helper } = fixture()
  if (kind === 'directory') mkdirSync(helper, { recursive: true })
  if (kind === 'file') {
    mkdirSync(dirname(helper), { recursive: true })
    writeFileSync(helper, 'fixture')
  }
  const verify = () => { verifyMaterializedRuntimeFiles(root, win, 'wasm') }
  if (kind === 'file') expect(verify).not.toThrow()
  else expect(verify).toThrow(`expected a regular file at ${helper}; check the Windows CUA provider tarball in the package set`)
})
