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
import { verifyWindowsHelperTarball } from './verify-windows.ts'

vi.mock('../release/process.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../release/process.ts')>(),
  attempt: vi.fn(), attemptEchoed: vi.fn(),
}))

const commit = capture('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname })
const prefix = 'package/native/bin/win-x64/'
const exe = 'dsh-cua-windows.exe'
const castExe = 'dsh-app-cast-helper.exe'
const castLicense = 'dsh-app-cast-helper.LICENSE'
const castRecordName = 'dsh-app-cast-helper.json'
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
  const castRecord = JSON.stringify({
    platform: change === 'wrong app-cast platform' ? 'win32-arm64' : 'win32-x64',
    sha256: change === 'stale app-cast record' ? '0'.repeat(64) : sha256('cast-exe'),
    sdk: change === 'empty app-cast sdk' ? '' : '0.2.5',
  })
  const files: Record<string, string> = {
    [exe]: sha256('exe'),
    'lib/Protocol.dll': sha256('dll'),
    ...(change === 'no app-cast exe' ? {} : { [castExe]: sha256('cast-exe') }),
    ...(change === 'no app-cast license' ? {} : { [castLicense]: sha256('cast-license') }),
    ...(change === 'no app-cast record' ? {} : { [castRecordName]: sha256(castRecord) }),
  }
  const receipt = JSON.stringify({
    schemaVersion: 1, platform: 'windows', architecture: 'x64', executable: exe,
    commit: change === 'commit' ? '0'.repeat(40) : commit, signing: change === 'unsigned' ? 'unsigned' : 'authenticode',
    sha256: sha256('exe'), files,
  })
  if (change !== 'no manifest') add(prefix + 'cua-helper.json', receipt)
  if (change === 'duplicate manifest') add(prefix + 'cua-helper.json', receipt)
  add(prefix + exe, change === 'executable' ? 'modified' : 'exe')
  if (change === 'duplicate') add(prefix + exe, 'exe')
  if (change !== 'missing') add(prefix + 'lib/Protocol.dll', change === 'library' ? 'modified' : 'dll')
  if (change !== 'no app-cast exe') add(prefix + castExe, change === 'app-cast executable' ? 'modified' : 'cast-exe')
  if (change !== 'no app-cast license') add(prefix + castLicense, 'cast-license')
  if (change !== 'no app-cast record') add(prefix + castRecordName, castRecord)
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
  ['no app-cast exe', 'file list'], ['no app-cast license', 'file list'], ['no app-cast record', 'file list'],
  ['app-cast executable', 'dsh-app-cast-helper.exe'], ['stale app-cast record', 'differs from its build record'],
  ['wrong app-cast platform', 'platform'], ['empty app-cast sdk', 'sdk'],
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
