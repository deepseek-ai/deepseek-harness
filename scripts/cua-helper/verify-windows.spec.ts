/** Verify real Windows provider archives without executing native code or contacting npm. */
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Header } from 'tar'
import { expect, it, onTestFinished, vi } from 'vitest'
import { attempt, attemptEchoed, capture } from '../release/process.ts'
import { publishRelease } from '../release/publish.ts'
import { verifyWindowsAppCastTarball, verifyWindowsHelperTarball } from './verify-windows.ts'

vi.mock('../release/process.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../release/process.ts')>(),
  attempt: vi.fn(), attemptEchoed: vi.fn(),
}))

const commit = capture('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname })
const prefix = 'package/native/bin/win-x64/'
const exe = 'dsh-cua-windows.exe'
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

// Encode entries directly so the host filesystem cannot collapse duplicate or case-variant paths.
function archive(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'cua-tarball-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const chunks: Buffer[] = []
  function add(path: string, text: string, linkpath = ''): void {
    const header = Buffer.alloc(512)
    const size = Buffer.byteLength(text)
    const type = path.endsWith('/') ? 'Directory' : 'File'
    new Header({ path, type: linkpath ? 'SymbolicLink' : type, linkpath, size }).encode(header)
    chunks.push(header, Buffer.from(text), Buffer.alloc((512 - size % 512) % 512))
  }
  add('package/package.json', JSON.stringify({ name: '@deepseek-ai/dsh-cua-windows', version: '1.0.0' }))
  const receipt = JSON.stringify({
    schemaVersion: 1, platform: 'windows', architecture: 'x64', executable: exe,
    commit: change === 'commit' ? '0'.repeat(40) : commit, signing: change === 'unsigned' ? 'unsigned' : 'authenticode',
    sha256: sha256('exe'), files: { [exe]: sha256('exe'), 'lib/Protocol.dll': sha256('dll') },
  })
  if (change !== 'no manifest') add(prefix + 'cua-helper.json', receipt)
  if (change === 'duplicate manifest') add(prefix + 'cua-helper.json', receipt)
  add(prefix + exe, change === 'executable' ? 'modified' : 'exe')
  if (change === 'duplicate') add(prefix + exe, 'exe')
  if (change !== 'missing') add(prefix + 'lib/Protocol.dll', change === 'library' ? 'modified' : 'dll')
  if (change === 'extra') add(prefix + 'other.dll', 'extra')
  if (change === 'symlink') add(prefix + 'link', '', exe)
  if (change.includes('/')) add(change, '')
  const file = join(root, 'provider.tgz')
  writeFileSync(file, gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)])))
  return { root, file }
}

it.each([
  ['unsigned', 'authenticode'], ['commit', 'different commit'], ['no manifest', 'manifest is missing'],
  ['duplicate manifest', 'Duplicate Windows CUA manifest'], ['duplicate', 'Duplicate Windows CUA file'],
  ['library', 'Protocol.dll'], ['extra', 'file list'], ['missing', 'file list'],
  ['package/native/bin/Win-X64/' + exe, 'native path'], ['package/native/BIN/win-x64/version.dll', 'native path'],
  ['package/native/bin/win-arm64/' + exe, 'native path'], ['package/native/bin/win-x86/', 'native path'],
])('rejects a Windows provider with %s', (change, failure) => {
  const { file } = archive(change)
  expect(() => { verifyWindowsHelperTarball(file, { commit }) }).toThrow(failure)
})

it.each([
  'outside/file', 'package/./file', 'package/../file', 'package//file', 'symlink',
  // On Windows tar converts backslashes to slashes before handing entries to the verifier.
  ...(process.platform === 'win32' ? [] : ['package/sub\\file']),
])('rejects an invalid archive entry: %s', (change) => {
  const { file } = archive(change)
  expect(() => { verifyWindowsHelperTarball(file, { commit }) }).toThrow('Invalid Windows CUA package entry')
})

it('rejects a changed provider in publish-order.txt even with a valid filename match beside it', async () => {
  const { root } = archive('executable')
  const decoy = join(root, 'deepseek-ai-dsh-cua-windows-1.0.0.tgz')
  copyFileSync(archive().file, decoy)
  verifyWindowsHelperTarball(decoy, { commit })
  writeFileSync(join(root, 'publish-order.txt'), 'provider.tgz\n')
  await expect(publishRelease('dsh', root)).rejects.toThrow('Windows CUA executable or file list differs')
  expect(attempt).not.toHaveBeenCalled()
  expect(attemptEchoed).not.toHaveBeenCalled()
})

function appCastArchive(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'app-cast-tarball-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const chunks: Buffer[] = []
  function add(path: string, text: string): void {
    const header = Buffer.alloc(512)
    const size = Buffer.byteLength(text)
    new Header({ path, type: path.endsWith('/') ? 'Directory' : 'File', size }).encode(header)
    chunks.push(header, Buffer.from(text), Buffer.alloc((512 - size % 512) % 512))
  }
  const castPrefix = 'package/native/bin/win32-x64/'
  const castExe = 'dsh-app-cast-helper.exe'
  const license = 'dsh-app-cast-helper.LICENSE'
  add('package/package.json', JSON.stringify({ name: '@deepseek-ai/dsh-app-cast', version: '1.0.0' }))
  add('package/native/windows/Main.cpp', '// source')
  add('package/native/build.mjs', '// build')
  const receipt = JSON.stringify({
    platform: 'win32-x64', sdk: '0.2.5',
    commit: change === 'commit' ? '0'.repeat(40) : commit,
    signing: change === 'unsigned' ? 'unsigned' : 'authenticode',
    sha256: sha256('exe'),
    files: { [castExe]: sha256('exe'), ...(change === 'no license' ? {} : { [license]: sha256('license') }) },
  })
  if (change !== 'no manifest') add(castPrefix + 'dsh-app-cast-helper.json', receipt)
  add(castPrefix + castExe, change === 'executable' ? 'modified' : 'exe')
  if (change !== 'no license') add(castPrefix + license, 'license')
  if (change === 'other arch') add('package/native/bin/win32-arm64/' + castExe, 'exe')
  const file = join(root, 'app-cast.tgz')
  writeFileSync(file, gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)])))
  return file
}

it('accepts a signed win32-x64 app-cast archive alongside its native sources', () => {
  expect(() => { verifyWindowsAppCastTarball(appCastArchive(), { commit }) }).not.toThrow()
})

it.each([
  ['no manifest', 'manifest is missing'],
  ['unsigned', 'authenticode'],
  ['commit', 'different commit'],
  ['executable', 'executable or file list'],
  ['no license', 'executable or file list'],
  ['other arch', 'native path'],
])('rejects an app-cast archive with %s', (change, failure) => {
  expect(() => { verifyWindowsAppCastTarball(appCastArchive(change), { commit }) }).toThrow(failure)
})
