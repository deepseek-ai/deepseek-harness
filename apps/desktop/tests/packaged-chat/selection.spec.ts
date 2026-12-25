import assert from 'node:assert/strict'
import { test } from 'vitest'
import { isWindowsInstaller, selectArtifact } from './artifact.mjs'

for (const [platform, workflow, file] of [
  ['win32-x64', 'windows', 'windows-x64-signed-v-123-2.zip'],
  ['linux-x64', 'linux', 'linux-x64-production-nightly-123-2.zip'],
  ['darwin-arm64', 'macos', 'macos-arm64-signed-v-123-2.dmg'],
] as const) {
  test(`selects only the original build attempt for ${platform}`, () => {
    const args = { platform, run: '123', attempt: '2', workflow: `.github/workflows/${workflow}-package.yml` }
    const wanted = { name: file, expired: false }
    const others = [file.replace('-2.', '-1.'), file + '-metadata.zip', file + '-update.zip', file + '-logs'].map(name => ({ name }))
    assert.equal(selectArtifact({ ...args, artifacts: [...others, wanted] }), wanted)
    for (const artifacts of [others, [wanted, wanted], [{ ...wanted, expired: true }]]) {
      assert.throws(() => selectArtifact({ ...args, artifacts }))
    }
    assert.throws(() => selectArtifact({ ...args, workflow: 'other.yml', artifacts: [wanted] }))
  })
}

test('accepts signed and unsigned Windows x64 installers', () => {
  assert.equal(isWindowsInstaller('deepseek-harness-v1-win-x64.exe'), true)
  assert.equal(isWindowsInstaller('deepseek-harness-v1-win-x64-unsigned.exe'), true)
  assert.equal(isWindowsInstaller('deepseek-harness-v1-win-arm64-unsigned.exe'), false)
  assert.equal(isWindowsInstaller('uninstall.exe'), false)
})
