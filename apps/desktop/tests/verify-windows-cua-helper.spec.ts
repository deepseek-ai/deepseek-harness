import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { verifyWindowsCuaHelper } from '../scripts/verify-windows-cua-helper.ts'

it.each(['missing', 'directory', 'file'] as const)('requires a regular Windows helper in the copied runtime (%s)', (kind) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-windows-cua-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const helper = join(root, 'node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe')
  mkdirSync(dirname(helper), { recursive: true })
  const verify = () => { verifyWindowsCuaHelper(root, 'x64') }
  if (kind === 'file') {
    writeFileSync(helper, 'fixture')
    expect(verify).not.toThrow()
  } else {
    if (kind === 'directory') mkdirSync(helper)
    expect(verify).toThrow(helper)
  }
})
