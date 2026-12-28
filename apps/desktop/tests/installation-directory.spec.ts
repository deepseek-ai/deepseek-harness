import { describe, expect, it } from 'vitest'
import { installationDirectoryEnvironment } from '../src/installation-directory.ts'

describe('Desktop installation directory', () => {
  it('names the executable directory of the installed Windows application', () => {
    expect(installationDirectoryEnvironment('win32', true, 'D:\\DeepSeek Harness\\DeepSeek Harness.exe'))
      .toEqual({ DSH_DESKTOP_INSTALLATION_DIRECTORY: 'D:\\DeepSeek Harness' })
  })

  it.each([
    ['a Windows development run', 'win32', false, 'C:\\repo\\node_modules\\electron\\dist\\electron.exe'],
    ['the installed macOS application', 'darwin', true, '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'],
    ['the installed Linux application', 'linux', true, '/opt/DeepSeek Harness/deepseek-harness'],
  ] as const)('names no directory for %s', (_case, platform, packaged, executable) => {
    expect(installationDirectoryEnvironment(platform, packaged, executable)).toEqual({})
  })
})
