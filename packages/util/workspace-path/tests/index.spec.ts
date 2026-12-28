import { describe, expect, it } from 'vitest'
import {
  abbreviateHomePath, fileAddressFor, isAbsoluteWorkspacePath, listedWorkingDirectory, parseFileAddress, pathPartsOf,
  relativeDirectoryUnder, relativePathUnder, relativizeToCwd, resolveWorkspacePath, workspaceTitleOf,
} from '@deepseek-ai/dsh-util-workspace-path'

describe('Workspace path helpers', () => {
  it('reads a listed directory from the row and falls back to the original project for a malformed projection', () => {
    const byId = {
      plain: { cwd: '/project' },
      moved: { cwd: '/project', projectionValues: { workingDirectory: '/checkout' } },
      malformed: { cwd: '/project', projectionValues: { workingDirectory: 123 } },
      toString: { cwd: '/named' },
    }
    expect(listedWorkingDirectory({ byId }, 'plain')).toBe('/project')
    expect(listedWorkingDirectory({ byId }, 'moved')).toBe('/checkout')
    expect(listedWorkingDirectory({ byId }, 'malformed')).toBe('/project')
    expect(listedWorkingDirectory({ byId }, 'toString')).toBe('/named')
  })

  it('finds no listed directory for an id without a row, including inherited property names', () => {
    const byId: Record<string, { cwd?: string }> = { known: { cwd: '/project' } }
    for (const id of ['unknown', 'toString', 'valueOf', 'constructor', '__proto__']) {
      expect(listedWorkingDirectory({ byId }, id)).toBeUndefined()
    }
  })

  it('addresses a file by its absolute path when the path or the Session directory supplies one', () => {
    expect(fileAddressFor('s', '/w', 'src/a.ts')).toBe('dsh-resource://file/session/s//w/src/a.ts')
    expect(fileAddressFor('s', '/w/', './src/a.ts')).toBe('dsh-resource://file/session/s//w/src/a.ts')
    expect(fileAddressFor('s', '/w/', '/w/src/a.ts')).toBe('dsh-resource://file/session/s//w/src/a.ts')
    expect(fileAddressFor('s', '/w', '/w')).toBe('dsh-resource://file/session/s//w')
    expect(fileAddressFor('s', '/w', '/work/a.ts')).toBe('dsh-resource://file/session/s//work/a.ts')
    expect(fileAddressFor('s', undefined, '/etc/hosts')).toBe('dsh-resource://file/session/s//etc/hosts')
    expect(fileAddressFor('s', 'C:\\w', 'x.ts')).toBe('dsh-resource://file/session/s/C:/w/x.ts')
    expect(fileAddressFor('s', 'C:\\w', 'C:\\w\\x.ts')).toBe('dsh-resource://file/session/s/C:/w/x.ts')
    expect(fileAddressFor('s', 'C:\\w', 'D:\\x.ts')).toBe('dsh-resource://file/session/s/D:/x.ts')
    expect(fileAddressFor('s', '\\\\server\\share', 'x.ts')).toBe('dsh-resource://file/session/s///server/share/x.ts')
    expect(fileAddressFor('s', '\\\\server\\share', '\\\\server\\share\\x.ts')).toBe('dsh-resource://file/session/s///server/share/x.ts')
    expect(fileAddressFor('s', undefined, '\\\\server\\share\\x.ts')).toBe('dsh-resource://file/session/s///server/share/x.ts')
    expect(fileAddressFor('s', '/srv/app', 'src/a.ts', 'dev-01')).toBe('dsh-resource://file/session/s//srv/app/src/a.ts?host=dev-01')
  })

  it('keeps a relative path relative while the Session directory is unknown', () => {
    expect(fileAddressFor('s', undefined, 'src/a.ts')).toBe('dsh-resource://file/session/s/src/a.ts')
    expect(fileAddressFor('s', '', './src/a.ts')).toBe('dsh-resource://file/session/s/src/a.ts')
  })

  it('keeps parent segments in the address for the Host to resolve', () => {
    const joined = fileAddressFor('s', '/workspace', '../outside/a.txt')
    expect(joined).toBe('dsh-resource://file/session/s//workspace/../outside/a.txt')
    expect(parseFileAddress(joined)).toEqual({ scope: 'session', sessionId: 's', path: '/workspace/../outside/a.txt' })
    const relative = fileAddressFor('s', undefined, '../outside/a.txt')
    expect(relative).toBe('dsh-resource://file/session/s/../outside/a.txt')
    expect(parseFileAddress(relative)).toEqual({ scope: 'session', sessionId: 's', path: '../outside/a.txt' })
  })

  it('classifies POSIX, Windows drive, and UNC paths as absolute and everything else as relative', () => {
    expect(isAbsoluteWorkspacePath('/a/b')).toBe(true)
    expect(isAbsoluteWorkspacePath('C:\\x\\a.ts')).toBe(true)
    expect(isAbsoluteWorkspacePath('C:/x/a.ts')).toBe(true)
    expect(isAbsoluteWorkspacePath('\\\\server\\share')).toBe(true)
    expect(isAbsoluteWorkspacePath('src/a.ts')).toBe(false)
    expect(isAbsoluteWorkspacePath('')).toBe(false)
  })

  it('resolves relative paths without changing absolute paths', () => {
    expect(resolveWorkspacePath('/w', 'src/a.ts')).toBe('/w/src/a.ts')
    expect(resolveWorkspacePath('/w', '././src/a.ts')).toBe('/w/src/a.ts')
    expect(resolveWorkspacePath('C:\\w', '.\\src\\a.ts')).toBe('C:\\w\\src\\a.ts')
    expect(resolveWorkspacePath('/w', '../a.ts')).toBe('/w/../a.ts')
    expect(resolveWorkspacePath('/w/', '/abs/a.ts')).toBe('/abs/a.ts')
    expect(resolveWorkspacePath(undefined, 'src/a.ts')).toBe('src/a.ts')
    expect(resolveWorkspacePath('', 'src/a.ts')).toBe('src/a.ts')
    expect(resolveWorkspacePath('/w', 'C:\\x\\a.ts')).toBe('C:\\x\\a.ts')
    expect(resolveWorkspacePath('/w', '\\\\server\\share')).toBe('\\\\server\\share')
  })

  it('keeps Windows drive-root and directory joins fully qualified', () => {
    expect(resolveWorkspacePath('C:\\', 'src\\a.ts')).toBe('C:\\src\\a.ts')
    expect(resolveWorkspacePath('C:\\work\\', 'src\\a.ts')).toBe('C:\\work\\src\\a.ts')
    expect(resolveWorkspacePath('C:/work/', 'src/a.ts')).toBe('C:/work/src/a.ts')
  })

  it('abbreviates only descendants of a POSIX home', () => {
    expect(abbreviateHomePath('/Users/u', '/Users/u')).toBe('~')
    expect(abbreviateHomePath('/Users/u/', '/Users/u')).toBe('~')
    expect(abbreviateHomePath('/Users/u/Documents/project', '/Users/u')).toBe('~/Documents/project')
    expect(abbreviateHomePath('/Users/u2/a.ts', '/Users/u')).toBe('/Users/u2/a.ts')
    expect(abbreviateHomePath('/Users/u/a.ts')).toBe('/Users/u/a.ts')
    expect(abbreviateHomePath('/Users/u/a.ts', '')).toBe('/Users/u/a.ts')
    expect(abbreviateHomePath('/etc/hosts', '/')).toBe('/etc/hosts')
    expect(abbreviateHomePath('C:\\Users\\u\\project', 'C:\\Users\\u')).toBe('C:\\Users\\u\\project')
    expect(abbreviateHomePath('\\\\server\\share\\u', '\\\\server\\share\\u'))
      .toBe('\\\\server\\share\\u')
  })

  it('reads the final path segment on both path styles', () => {
    expect(workspaceTitleOf('/work/project/')).toBe('project')
    expect(workspaceTitleOf('C:\\work\\project\\')).toBe('project')
    expect(workspaceTitleOf('/')).toBe('')
  })

  it('splits a path for display after the last separator of either kind, keeping the separator with the directories', () => {
    expect(pathPartsOf('/work/project/notes.md')).toEqual({ directory: '/work/project/', name: 'notes.md' })
    expect(pathPartsOf('C:\\work\\project\\notes.md')).toEqual({ directory: 'C:\\work\\project\\', name: 'notes.md' })
    expect(pathPartsOf('\\\\host\\share/notes.md')).toEqual({ directory: '\\\\host\\share/', name: 'notes.md' })
    expect(pathPartsOf('/work/project/')).toEqual({ directory: '/work/', name: 'project' })
  })

  it('makes a separator-less or separator-only path all name', () => {
    expect(pathPartsOf('notes.md')).toEqual({ directory: '', name: 'notes.md' })
    expect(pathPartsOf('/')).toEqual({ directory: '', name: '/' })
  })

  it('returns what an absolute path spells below a root, leaving its segments as written', () => {
    expect(relativePathUnder('/work/app', '/work/app/src/deep')).toBe('src/deep')
    // The caller owns what a trailing, `.`, `..`, or empty segment means here.
    expect(relativePathUnder('/work/app', '/work/app/src/')).toBe('src/')
    expect(relativePathUnder('/work/app', '/work/app/src/./deep')).toBe('src/./deep')
    expect(relativePathUnder('/work/app', '/work/app/src/../deep')).toBe('src/../deep')
    // Outside the root, the root itself, and a prefix that only looks like it.
    expect(relativePathUnder('/work/app', '/work/other')).toBeUndefined()
    expect(relativePathUnder('/work/app', '/work/app')).toBeUndefined()
    expect(relativePathUnder('/work/app', '/work/appendix/src')).toBeUndefined()
    expect(relativePathUnder('C:\\work\\app', 'c:/work/app/src')).toBe('src')
  })

  it('names an absolute directory under a root, as a tree keys one', () => {
    expect(relativeDirectoryUnder('/work/app', '/work/app/src')).toBe('src')
    // A link may spell the folder with a trailing separator; the tree's keys never carry one.
    expect(relativeDirectoryUnder('/work/app', '/work/app/src/deep/')).toBe('src/deep')
    // Trailing separators on the root are not part of the prefix it matches.
    expect(relativeDirectoryUnder('/work/app/', '/work/app/src')).toBe('src')
    // `.` names the directory it sits in, so it drops out wherever it appears.
    expect(relativeDirectoryUnder('/work/app', '/work/app/src/./deep')).toBe('src/deep')
    expect(relativeDirectoryUnder('/work/app', '/work/app/./src')).toBe('src')
    expect(relativeDirectoryUnder('/work/app/', '/work/./app/src')).toBe('src')
  })

  it('names nothing the tree could not look up by name', () => {
    // Nothing to name: absent, the root itself, or outside it.
    expect(relativeDirectoryUnder('/work/app', undefined)).toBeUndefined()
    expect(relativeDirectoryUnder('/work/app', '/work/app')).toBeUndefined()
    expect(relativeDirectoryUnder('/work/app', '/work/app/.')).toBeUndefined()
    expect(relativeDirectoryUnder('/work/app', '/work/other')).toBeUndefined()
    // A relative spelling is not the tree's own key, and neither is a segment naming no entry.
    expect(relativeDirectoryUnder('/work/app', 'src')).toBeUndefined()
    expect(relativeDirectoryUnder('/work/app', '/work/app/src/../other')).toBeUndefined()
    expect(relativeDirectoryUnder('/work/app', '/work/app/src//deep')).toBeUndefined()
  })

  it('compares a Windows root regardless of case and separator', () => {
    expect(relativeDirectoryUnder('C:\\work\\app', 'c:/work/app/src')).toBe('src')
    expect(relativeDirectoryUnder(String.raw`C:\work\app`, String.raw`C:\work\app\src`)).toBe('src')
    expect(relativeDirectoryUnder('C:\\work\\app', '/work/app/src')).toBeUndefined()
  })

  it.each([
    ['/work/report.txt', '/work', 'report.txt'],
    ['/work/reports/result.pdf', '/work/', 'reports/result.pdf'],
    ['/work-other/report.txt', '/work', '/work-other/report.txt'],
    ['/other/report.txt', '/work', '/other/report.txt'],
    ['report.txt', '/work', 'report.txt'],
    ['/work/report.txt', undefined, '/work/report.txt'],
    ['/work/report.txt', '', '/work/report.txt'],
    ['/report.txt', '/', 'report.txt'],
    [String.raw`C:\work\reports\result.pdf`, String.raw`C:\work`, String.raw`reports\result.pdf`],
    [String.raw`\\server\share\report.txt`, String.raw`\\server\share`, 'report.txt'],
  ])('displays %s relative to %s only within that workspace', (path, cwd, label) => {
    expect(relativizeToCwd(path, cwd)).toBe(label)
  })
})
