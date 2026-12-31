/** Development launches patch a private copy even when Electron's distribution is linked. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as focusPatch from '../packaging/electron-focus-patch/patch.ts'
import { prepareDevelopmentElectron } from '../scripts/development-electron.ts'

it.each(['win32', 'linux'] as const)('reuses a patched %s copy without writing through a linked distribution', (platform) => {
  const executable = platform === 'win32' ? 'electron.exe' : 'electron'
  const root = mkdtempSync(join(tmpdir(), 'dsh-electron-copy-'))
  const patch = vi.spyOn(focusPatch, 'patchElectronDistribution').mockImplementation((directory) => {
    const binary = join(directory, executable)
    writeFileSync(binary, 'patched')
    return binary
  })
  try {
    const source = join(root, 'source')
    const dist = join(root, 'dist')
    mkdirSync(source)
    writeFileSync(join(source, executable), 'original')
    symlinkSync(source, dist, process.platform === 'win32' ? 'junction' : 'dir')
    const options = { electron: join(dist, executable), directory: join(root, 'stage'), platform, arch: 'x64' } as const
    const staged = prepareDevelopmentElectron(options)
    expect(readFileSync(options.electron, 'utf8')).toBe('original')
    expect(prepareDevelopmentElectron(options)).toBe(staged)
    expect(patch).toHaveBeenCalledTimes(1)
    expect(readFileSync(staged, 'utf8')).toBe('patched')
    expect(readFileSync(options.electron, 'utf8')).toBe('original')
  } finally {
    patch.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})
