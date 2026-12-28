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
    ['a path that is not absolute', 'DeepSeek Harness\\workspace', false],
  ] as const)('judges %s by Windows path rules', (_case, path, inside) => {
    expect(insideInstallationDirectory(path, 'D:\\DeepSeek Harness')).toBe(inside)
  })

  it('accepts only a fully qualified Windows path as the configured directory', () => {
    expect(() => { validateInstallationDirectory('D:\\DeepSeek Harness') }).not.toThrow()
    expect(() => { validateInstallationDirectory('\\\\server\\share\\DeepSeek Harness') }).not.toThrow()
    for (const directory of ['relative', 'C:relative', '\\rooted', '/opt/dsh']) {
      expect(() => { validateInstallationDirectory(directory) }).toThrow('fully qualified Windows path')
    }
  })
})
