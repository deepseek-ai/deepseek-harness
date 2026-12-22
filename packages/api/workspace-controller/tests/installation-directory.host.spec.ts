import { describe, expect, it } from 'vitest'
import { insideInstallationDirectory, validateInstallationDirectory } from '../src/installation-directory.ts'

describe('installation directory', () => {
  it.each([
    ['the directory itself', 'D:\\DeepSeek Harness', true],
    ['the directory with a trailing separator', 'D:\\DeepSeek Harness\\', true],
    ['a child', 'D:\\DeepSeek Harness\\workspace', true],
    ['a nested child spelled in another letter case', 'd:\\deepseek harness\\Projects\\Demo', true],
    ['a child whose name starts with two dots', 'D:\\DeepSeek Harness\\..cache', true],
    ['a sibling whose name starts with the directory name', 'D:\\DeepSeek Harness Projects\\demo', false],
    ['the parent', 'D:\\', false],
    ['a path that leaves the directory again', 'D:\\DeepSeek Harness\\..\\projects', false],
    ['another drive', 'E:\\DeepSeek Harness\\workspace', false],
    ['a network share', '\\\\server\\share\\DeepSeek Harness', false],
  ] as const)('judges %s by Windows path rules', (_case, path, inside) => {
    expect(insideInstallationDirectory(path, 'D:\\DeepSeek Harness', 'win32')).toBe(inside)
  })

  it.each([
    ['the directory itself', '/opt/dsh', true],
    ['a child', '/opt/dsh/workspace', true],
    ['a child spelled in another letter case', '/opt/DSH/workspace', false],
    ['a sibling whose name starts with the directory name', '/opt/dsh-projects', false],
    ['the parent', '/opt', false],
  ] as const)('judges %s by POSIX path rules', (_case, path, inside) => {
    expect(insideInstallationDirectory(path, '/opt/dsh', 'linux')).toBe(inside)
  })

  it('accepts only a fully qualified configured directory', () => {
    expect(() => { validateInstallationDirectory('D:\\DeepSeek Harness', 'win32') }).not.toThrow()
    expect(() => { validateInstallationDirectory('/opt/dsh', 'linux') }).not.toThrow()
    for (const directory of ['relative', 'C:relative', '\\rooted']) {
      expect(() => { validateInstallationDirectory(directory, 'win32') }).toThrow('fully qualified')
    }
    expect(() => { validateInstallationDirectory('relative', 'linux') }).toThrow('fully qualified')
  })
})
