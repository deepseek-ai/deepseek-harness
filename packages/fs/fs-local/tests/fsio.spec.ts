/**
 * Cordis-free tests for the raw local-filesystem I/O: path resolution, probe,
 * whole-file/streamed text reads, binary/UTF-8 rejection, atomic-write temp
 * safety, literal edit matching, and line-ending handling. Line WINDOWING is
 * policy and lives in `dsh-fs-observation-policy`, so it is not tested here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdtemp, readFile, rename, rm, stat, symlink, unlink, writeFile, mkdir, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { createServer } from 'node:net'
import { localFileOperation, readByteWindow, streamWholeText } from '../src/fsio.ts'
import type { LocalTarget } from '../src/fsio.ts'
import { fileOperations, type FileOperationHooks } from '@deepseek-ai/dsh-util-file-operations'
import { copyFileDaclWin32, readFileDaclWin32 } from '../src/win32.ts'
import { FsError, type FsTargetKey } from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-fsio-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const localTarget = (path: string): LocalTarget => ({ displayPath: path, targetKey: brandString<FsTargetKey>(path) })

type Fsio = Pick<typeof import('../src/fsio.ts'), 'localFileOperation'>

// The shared operations, addressed the way the provider addresses them.
async function resolveLocalTarget(cwd: string, path: string): Promise<LocalTarget> {
  const { display, real } = await localFileOperation({ op: 'resolve', path, cwd })
  return { displayPath: display, targetKey: brandString<FsTargetKey>(real) }
}
const probe = (path: string) => localFileOperation({ op: 'stat', path })
const probeNoFollow = (path: string) => localFileOperation({ op: 'lstat', path, cwd: undefined })
const listDirectory = (target: LocalTarget, signal?: AbortSignal) =>
  fileOperations(localFileOperation, { keyOf: real => real, pathOf: t => t.targetKey, cwd: undefined, basisMaxBytes: 1 })
    .listDir(target, signal)
const readWholeText = (target: LocalTarget, signal?: AbortSignal) =>
  localFileOperation({ op: 'read', path: target.targetKey, display: target.displayPath }, signal)
const readWholeBytes = (target: LocalTarget, signal: AbortSignal | undefined, maxBytes: number, hooks?: FileOperationHooks) =>
  localFileOperation({ op: 'bytes', path: target.targetKey, display: target.displayPath, maxBytes }, signal, hooks)
/** The diff basis a deletion of `path` reports; the file is removed. */
const basisThrough = (fsio: Fsio) => async (path: string, maxBytes: number, signal?: AbortSignal): Promise<string | null> =>
  (await fsio.localFileOperation({ op: 'delete', path, display: path, expected: undefined, basisMaxBytes: maxBytes }, signal)).before
const readTextForDiff = basisThrough({ localFileOperation })
/** Publish `content` at `path` through a write; `mode` documents the existing file's mode the write keeps. */
async function writeFileAtomic(
  path: string, content: string, _mode: number | undefined, signal: AbortSignal | undefined, hooks: FileOperationHooks = {},
  options: { displayPath?: string; createIfAbsent?: boolean } = {},
): Promise<void> {
  await localFileOperation({
    op: 'write', path, display: options.displayPath ?? path, content, basisMaxBytes: 0,
    options: { createMode: 0o644, expected: options.createIfAbsent === true ? { kind: 'createIfAbsent' } : undefined },
  }, signal, hooks)
}

async function collect(chunks: AsyncIterable<string>): Promise<string> {
  let out = ''
  for await (const chunk of chunks) out += chunk
  return out
}

describe('resolveLocalTarget', () => {
  it('resolves a relative path from cwd and realpaths it', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'hi')
    const target = await resolveLocalTarget(dir, 'a.txt')
    expect(target.displayPath).toBe(file)
    expect(target.targetKey).toBe(await realpath(file))
  })

  it('uses the realpathed parent + basename when the file does not exist (stable across create)', async () => {
    const target = await resolveLocalTarget(dir, 'missing.txt')
    expect(target.targetKey).toBe(join(await realpath(dir), 'missing.txt'))
  })

  it('two paths to the same file via a symlink share one targetKey', async () => {
    const real = join(dir, 'real.txt')
    await writeFile(real, 'hi')
    const link = join(dir, 'link.txt')
    await symlink(real, link)
    const viaReal = await resolveLocalTarget(dir, 'real.txt')
    const viaLink = await resolveLocalTarget(dir, 'link.txt')
    expect(viaLink.targetKey).toBe(viaReal.targetKey)
    expect(viaLink.displayPath).toBe(link)
  })

  it('realpaths the nearest existing ancestor when intermediate dirs are missing', async () => {
    const target = await resolveLocalTarget(dir, 'no-such-dir/child.txt')
    expect(target.targetKey).toBe(join(await realpath(dir), 'no-such-dir', 'child.txt'))
  })

  it('keeps the key stable across create when an ancestor is a symlink', async () => {
    // A symlinked workspace root with a not-yet-created subdirectory: the
    // pre-create key (via the symlink, missing parent) must equal the
    // post-create key (file exists, realpathed) so observed-state survives.
    const realRoot = join(dir, 'real-root')
    await mkdir(realRoot)
    const linkRoot = join(dir, 'link-root')
    await symlink(realRoot, linkRoot)

    const before = await resolveLocalTarget(linkRoot, 'sub/file.txt')
    await mkdir(join(realRoot, 'sub'), { recursive: true })
    await writeFile(join(realRoot, 'sub', 'file.txt'), 'hi') // create through the real path
    const after = await resolveLocalTarget(linkRoot, 'sub/file.txt')
    expect(before.targetKey).toBe(after.targetKey)
  })

  it('rejects a blank path', async () => {
    await expect(resolveLocalTarget(dir, '   ')).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })

  it('anchors a relative cwd before retaining parent traversal in a display path', async () => {
    await mkdir(join(dir, 'nested'))
    const cwd = relative(process.cwd(), dir)
    const target = await resolveLocalTarget(cwd, 'nested/../created.txt')
    expect(isAbsolute(target.displayPath)).toBe(true)
    expect(target.targetKey).toBe(join(await realpath(dir), 'created.txt'))
    expect((await resolveLocalTarget(cwd, target.displayPath)).targetKey).toBe(target.targetKey)
  })

  it.skipIf(process.platform === 'win32')('rejects parent traversal through a missing directory hierarchy', async () => {
    await expect(resolveLocalTarget(dir, 'missing/deeper/../created.txt')).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })

  it.skipIf(process.platform !== 'win32')('preserves native drive-relative cwd and path resolution', async () => {
    await mkdir(join(dir, 'nested'))
    await writeFile(join(dir, 'created.txt'), 'native')
    const drive = parse(dir).root.slice(0, 2)
    // Resolve the temp drive independently when the checkout lives on another volume.
    const driveCwd = `${drive}${relative(resolve(drive), dir)}`
    // Both separators spell the same drive-relative directory, and each must keep its own base.
    for (const cwd of [dir, driveCwd, driveCwd.replaceAll('\\', '/')]) {
      for (const requested of ['created.txt', `${drive}nested/../created.txt`]) {
        const target = await resolveLocalTarget(cwd, requested)
        const expected = resolve(cwd, requested)
        expect(target.displayPath).toBe(expected)
        expect(target.targetKey).toBe(await realpath(expected))
      }
    }
    const missing = await resolveLocalTarget(dir, 'missing/deeper/../created.txt')
    expect(missing.targetKey).toBe(join(await realpath(dir), 'missing', 'created.txt'))
  })

  it.skipIf(process.platform === 'win32')('resolves parent traversal after a symlink in the provider filesystem', async () => {
    const physical = join(dir, 'physical')
    await mkdir(join(physical, 'nested'), { recursive: true })
    await mkdir(join(dir, 'lexical'))
    await symlink(join(physical, 'nested'), join(dir, 'lexical', 'link'))
    const cwd = `${join(dir, 'lexical', 'link')}/..`
    const before = await resolveLocalTarget(cwd, 'created.txt')
    expect(before.targetKey).toBe(join(await realpath(physical), 'created.txt'))
    await writeFile(join(physical, 'created.txt'), 'physical')
    expect((await resolveLocalTarget(dir, 'lexical/link/../created.txt')).targetKey).toBe(before.targetKey)
    await expect(resolveLocalTarget(dir, 'missing/../created.txt')).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  })

  it('rejects a path whose ancestor is a file with a structured FsError (ENOTDIR)', async () => {
    // "afile" is a regular file, so "afile/child.txt" hits ENOTDIR on realpath;
    // the raw Node error must be translated into the FsError taxonomy so the tool
    // result keeps its { name, code } metadata.
    await writeFile(join(dir, 'afile'), 'i am a file')
    const err = await resolveLocalTarget(dir, 'afile/child.txt').then(() => undefined, (e: unknown) => e)
    expect(err).toBeInstanceOf(FsError)
    expect(err).toMatchObject({ code: 'FS_NOT_FOUND' })
  })
})

describe('probe', () => {
  it('returns null for a missing path and metadata for a file', async () => {
    expect(await probe(join(dir, 'nope'))).toBeNull()
    const file = join(dir, 'a.txt')
    await writeFile(file, 'hi')
    const info = await probe(file)
    expect(info?.type).toBe('file')
    expect(info?.size).toBe(2)
    expect(typeof info?.version).toBe('string')
  })

  it('reports a directory and a non-regular type', async () => {
    const sub = join(dir, 'sub')
    await mkdir(sub)
    expect((await probe(sub))?.type).toBe('directory')
  })

  it('reports a socket/special file as type "other"', async () => {
    const sockPath = join(dir, 'sock')
    const server = createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(sockPath, () => { resolve() })
      })
    } catch (error: unknown) {
      // A restricted sandbox may forbid unix-domain sockets; that is an
      // environment limit, not a filesystem regression — skip rather than fail.
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') return
      throw error
    }
    try {
      expect((await probe(sockPath))?.type).toBe('other')
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    }
  })

  it('returns null when an ancestor path segment is a file (ENOTDIR), not a raw throw', async () => {
    await writeFile(join(dir, 'afile'), 'i am a file')
    expect(await probe(join(dir, 'afile', 'child.txt'))).toBeNull()
  })
})

describe('probeNoFollow', () => {
  it('reports symlinks without following them', async () => {
    const real = join(dir, 'real.txt')
    const link = join(dir, 'link.txt')
    await writeFile(real, 'hi')
    await symlink(real, link)

    expect((await probeNoFollow(real))?.type).toBe('file')
    const linkInfo = await probeNoFollow(link)
    expect(linkInfo?.type).toBe('symlink')
    expect(typeof linkInfo?.version).toBe('string')
    expect(linkInfo?.size).toBeGreaterThan(0)
  })

  it('returns null for a missing path or a file-valued ancestor path segment', async () => {
    expect(await probeNoFollow(join(dir, 'missing'))).toBeNull()
    await writeFile(join(dir, 'afile'), 'i am a file')
    expect(await probeNoFollow(join(dir, 'afile', 'child.txt'))).toBeNull()
  })
})

describe('listDirectory', () => {
  it.skipIf(process.platform === 'win32')('preserves physical parent traversal in displayed child paths', async () => {
    const lexical = join(dir, 'lexical')
    const physical = join(dir, 'physical')
    await mkdir(lexical)
    await mkdir(join(physical, 'nested'), { recursive: true })
    await symlink(join(physical, 'nested'), join(lexical, 'link'))
    await writeFile(join(lexical, 'same.txt'), 'lexical file')
    await writeFile(join(physical, 'same.txt'), 'physical file')

    const parent = await resolveLocalTarget(dir, 'lexical/link/..')
    const entries = await listDirectory(parent)
    const child = entries.find(entry => entry.name === 'same.txt')!
    expect(await readFile(child.target.displayPath, 'utf8')).toBe('physical file')
    expect((await resolveLocalTarget(dir, child.target.displayPath)).targetKey).toBe(child.target.targetKey)
  })

  it('lists direct children in stable order without reading content', async () => {
    const root = join(dir, 'skills')
    await mkdir(join(root, 'dir-skill'), { recursive: true })
    await writeFile(join(root, 'zeta.md'), 'zeta')
    await writeFile(join(root, 'alpha.md'), 'alpha')
    await symlink(join(root, 'missing-target'), join(root, 'broken-link'))

    const entries = await listDirectory(localTarget(root))
    expect(entries.map(entry => [entry.name, entry.type])).toEqual([
      ['alpha.md', 'file'],
      ['broken-link', 'other'],
      ['dir-skill', 'directory'],
      ['zeta.md', 'file'],
    ])
    expect(entries.find(entry => entry.name === 'alpha.md')?.size).toBe(5)
    expect(typeof entries.find(entry => entry.name === 'alpha.md')?.version).toBe('string')
    expect(entries.find(entry => entry.name === 'broken-link')?.version).toBeUndefined()
    expect(entries.find(entry => entry.name === 'dir-skill')?.size).toBeUndefined()
  })

  it('derives child target keys from the listed parent identity', async () => {
    const realOne = join(dir, 'real-one')
    const realTwo = join(dir, 'real-two')
    const link = join(dir, 'link')
    await mkdir(realOne)
    await mkdir(realTwo)
    await writeFile(join(realOne, 'same.txt'), 'one')
    await writeFile(join(realTwo, 'same.txt'), 'different two')
    await symlink(realOne, link)
    const target = await resolveLocalTarget(dir, 'link')

    await unlink(link)
    await symlink(realTwo, link)

    const entries = await listDirectory(target)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      name: 'same.txt',
      target: {
        displayPath: join(link, 'same.txt'),
        targetKey: await realpath(join(realOne, 'same.txt')),
      },
      size: 3,
    })
  })

  it('rejects missing, non-directory, and aborted listing requests', async () => {
    await expect(listDirectory(localTarget(join(dir, 'missing')))).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    const file = join(dir, 'a.txt')
    await writeFile(file, 'hi')
    await expect(listDirectory(localTarget(file))).rejects.toMatchObject({ code: 'FS_NOT_DIRECTORY' })
    await expect(listDirectory(localTarget(dir), AbortSignal.abort())).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })

  it('translates directory permission failures into FS_PERMISSION_DENIED', async () => {
    const root = join(dir, 'restricted')
    await mkdir(root)
    await chmod(root, 0o000)
    try {
      const error = await listDirectory(localTarget(root)).then(() => undefined, (caught: unknown) => caught)
      // Root-like environments may still be able to list mode-000 directories.
      if (error === undefined) return
      expect(error).toBeInstanceOf(FsError)
      expect(error).toMatchObject({ code: 'FS_PERMISSION_DENIED' })
    } finally {
      await chmod(root, 0o700)
    }
  })

  it('translates preflight metadata IO failures into FS_IO_ERROR', async () => {
    const loop = join(dir, 'loop')
    await symlink(loop, loop)
    await expect(listDirectory(localTarget(loop))).rejects.toMatchObject({ code: 'FS_IO_ERROR' })
  })

  it('translates child resolution failures into structured listing errors', async () => {
    const root = join(dir, 'listed')
    await mkdir(root)
    const loop = join(root, 'loop')
    await symlink(loop, loop)
    await expect(listDirectory(localTarget(root))).rejects.toMatchObject({ code: 'FS_IO_ERROR' })
  })

  it('translates child permission failures into FS_PERMISSION_DENIED', async () => {
    const root = join(dir, 'listed')
    const protectedRoot = join(dir, 'protected')
    const secret = join(protectedRoot, 'secret')
    await mkdir(root)
    await mkdir(secret, { recursive: true })
    await symlink(secret, join(root, 'secret-link'))
    await chmod(protectedRoot, 0o000)
    try {
      const error = await listDirectory(localTarget(root)).then(() => undefined, (caught: unknown) => caught)
      // Root-like environments may still resolve through mode-000 directories.
      if (error === undefined) return
      expect(error).toBeInstanceOf(FsError)
      expect(error).toMatchObject({ code: 'FS_PERMISSION_DENIED' })
    } finally {
      await chmod(protectedRoot, 0o700)
    }
  })
})

describe('readWholeText', () => {
  it('reads a small file', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one\ntwo\nthree')
    expect(await readWholeText(localTarget(file))).toBe('one\ntwo\nthree')
  })

  it('rejects a missing file and a directory', async () => {
    await expect(readWholeText(localTarget(join(dir, 'nope')))).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    await expect(readWholeText(localTarget(dir))).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
  })

  it('rejects binary and invalid UTF-8', async () => {
    await writeFile(join(dir, 'bin'), Buffer.from([0x68, 0x00, 0x69]))
    await expect(readWholeText(localTarget(join(dir, 'bin')))).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
    await writeFile(join(dir, 'bad'), Buffer.from([0x68, 0xff, 0x69]))
    await expect(readWholeText(localTarget(join(dir, 'bad')))).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
  })

  it('honors a pre-aborted signal', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one')
    await expect(readWholeText(localTarget(file), AbortSignal.abort())).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })

  it('passes a live (non-aborted) signal through', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one\ntwo')
    expect(await readWholeText(localTarget(file), new AbortController().signal)).toBe('one\ntwo')
  })

  it('translates a mid-read AbortError into FS_ABORTED', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one\ntwo')
    const ac = new AbortController()
    // Abort after the synchronous entry check but before readFile runs (the
    // stat await yields control back here), so readFile rejects AbortError.
    const pending = readWholeText(localTarget(file), ac.signal)
    ac.abort()
    await expect(pending).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })
})

describe('readTextForDiff', () => {
  it('returns normalized text only when the opened file is strictly below the limit', async () => {
    const file = join(dir, 'basis.txt')
    await writeFile(file, 'a\r\nb')
    expect(await readTextForDiff(file, 5)).toBe('a\nb')
    await writeFile(file, 'a\r\nb')
    expect(await readTextForDiff(file, 4)).toBeNull()
  })

  it('bounds the actual opened file rather than trusting an earlier path size', async () => {
    const file = join(dir, 'replaced.txt')
    await writeFile(file, 'tiny')
    const earlierSize = (await stat(file)).size
    await writeFile(file, '123456789')
    expect(earlierSize).toBeLessThan(8)
    expect(await readTextForDiff(file, 8)).toBeNull()
  })

  it('returns null when the opened file shrinks after descriptor stat', async () => {
    const file = join(dir, 'shrinking.txt')
    await writeFile(file, 'abcdef')
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async open(...args: Parameters<typeof actual.open>) {
          const handle = await actual.open(...args)
          return {
            close: handle.close.bind(handle),
            read: handle.read.bind(handle),
            async stat(...statArgs: Parameters<typeof handle.stat>) {
              const info = await handle.stat(...statArgs)
              await writeFile(file, 'abc')
              return info
            },
          }
        },
      }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      expect(await isolatedReadTextForDiff(file, 8)).toBeNull()
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('returns null when the opened file grows after descriptor stat', async () => {
    const file = join(dir, 'growing.txt')
    await writeFile(file, 'abcdef')
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async open(...args: Parameters<typeof actual.open>) {
          const handle = await actual.open(...args)
          return {
            close: handle.close.bind(handle),
            read: handle.read.bind(handle),
            async stat(...statArgs: Parameters<typeof handle.stat>) {
              const info = await handle.stat(...statArgs)
              await writeFile(file, 'abcdef-grown')
              return info
            },
          }
        },
      }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      expect(await isolatedReadTextForDiff(file, 32)).toBeNull()
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('returns null when the file vanishes before the basis open (deletion race)', async () => {
    const file = join(dir, 'deleted-after-preflight.txt')
    await writeFile(file, 'abcdef')
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return { ...actual, async open() { throw Object.assign(new Error('vanished'), { code: 'ENOENT' }) } }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      expect(await isolatedReadTextForDiff(file, 32)).toBeNull()
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('returns null when the opened descriptor is no longer a regular file', async () => {
    const file = join(dir, 'swapped.txt')
    await writeFile(file, 'abcdef')
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async open(...args: Parameters<typeof actual.open>) {
          const handle = await actual.open(...args)
          return {
            close: handle.close.bind(handle),
            read: handle.read.bind(handle),
            async stat(...statArgs: Parameters<typeof handle.stat>) {
              const info = await handle.stat(...statArgs)
              return Object.assign(info, { isFile: () => false })
            },
          }
        },
      }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      expect(await isolatedReadTextForDiff(file, 32)).toBeNull()
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('propagates a non-errno fault instead of masking it as a null basis', async () => {
    const file = join(dir, 'faulted.txt')
    await writeFile(file, 'abcdef')
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async open() {
          throw new TypeError('forged programming fault')
        },
      }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      await expect(isolatedReadTextForDiff(file, 32)).rejects.toThrow('forged programming fault')
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('returns null for binary and invalid UTF-8 without blocking the caller write', async () => {
    await writeFile(join(dir, 'bin'), Buffer.from([0x68, 0x00, 0x69]))
    await writeFile(join(dir, 'bad'), Buffer.from([0x68, 0xff, 0x69]))
    expect(await readTextForDiff(join(dir, 'bin'), 8)).toBeNull()
    expect(await readTextForDiff(join(dir, 'bad'), 8)).toBeNull()
  })

  it('honors a pre-aborted signal', async () => {
    const file = join(dir, 'basis.txt')
    await writeFile(file, 'text')
    await expect(readTextForDiff(file, 8, AbortSignal.abort())).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })

  it.each(['open', 'stat'] as const)('observes cancellation immediately after %s', async (stage) => {
    const file = join(dir, 'basis.txt')
    await writeFile(file, 'text')
    const reached = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    let statCalls = 0
    const allocUnsafe = Buffer.allocUnsafe.bind(Buffer)
    // Buffer.allocUnsafe is also called by vitest's fork IPC
    // (node:internal/child_process serialization), so a process-wide call count
    // is timing-racy under CI load. Attribute allocations to the fsio read path
    // instead: the abort must prevent the diff-basis buffer allocation.
    const fsioAllocations: string[] = []
    const allocate = vi.spyOn(Buffer, 'allocUnsafe').mockImplementation((size: number) => {
      const stack = new Error().stack ?? ''
      if (stack.includes('at basis ')) fsioAllocations.push(stack)
      return allocUnsafe(size)
    })
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async open(...args: Parameters<typeof actual.open>) {
          const handle = await actual.open(...args)
          if (stage === 'open') {
            reached.resolve(undefined)
            await release.promise
          }
          return {
            close: handle.close.bind(handle),
            read: handle.read.bind(handle),
            async stat(...statArgs: Parameters<typeof handle.stat>) {
              statCalls += 1
              const info = await handle.stat(...statArgs)
              if (stage === 'stat') {
                reached.resolve(undefined)
                await release.promise
              }
              return info
            },
          }
        },
      }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      const controller = new AbortController()
      const pending = isolatedReadTextForDiff(file, 8, controller.signal)
      await reached.promise
      controller.abort()
      release.resolve(undefined)
      await expect(pending).rejects.toMatchObject({ code: 'FS_ABORTED' })
      expect(statCalls).toBe(stage === 'open' ? 0 : 1)
      expect(fsioAllocations).toEqual([])
    } finally {
      release.resolve(undefined)
      allocate.mockRestore()
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('bounds descriptor reads and observes cancellation before the next chunk', async () => {
    const file = join(dir, 'large-basis.txt')
    const fileBytes = 200 * 1024
    await writeFile(file, 'x'.repeat(fileBytes))
    const firstRead = Promise.withResolvers<undefined>()
    const releaseFirstRead = Promise.withResolvers<undefined>()
    const readLengths: number[] = []
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async open(...args: Parameters<typeof actual.open>) {
          const handle = await actual.open(...args)
          return {
            stat: handle.stat.bind(handle),
            close: handle.close.bind(handle),
            async read(buffer: Buffer, offset: number, length: number, position: number | null) {
              readLengths.push(length)
              const result = await handle.read(buffer, offset, length, position)
              if (readLengths.length === 1) {
                firstRead.resolve(undefined)
                await releaseFirstRead.promise
              }
              return result
            },
          }
        },
      }
    })

    try {
      const isolatedReadTextForDiff = basisThrough(await import('../src/fsio.ts'))
      const controller = new AbortController()
      const pending = isolatedReadTextForDiff(file, fileBytes + 1, controller.signal)
      await firstRead.promise
      expect(readLengths).toEqual([64 * 1024])
      controller.abort()
      releaseFirstRead.resolve(undefined)
      await expect(pending).rejects.toMatchObject({ code: 'FS_ABORTED' })
      expect(readLengths).toHaveLength(1)
    } finally {
      releaseFirstRead.resolve(undefined)
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })
})

describe('streamWholeText', () => {
  it('streams the whole file as decoded text', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one\ntwo\nthree')
    expect(await collect(streamWholeText(localTarget(file)))).toBe('one\ntwo\nthree')
  })

  it('streams a large multi-chunk file correctly', async () => {
    const file = join(dir, 'big.txt')
    const content = Array.from({ length: 50 }, (_, i) => `line ${i}: ${'x'.repeat(3000)}`).join('\n')
    await writeFile(file, content)
    expect(await collect(streamWholeText(localTarget(file)))).toBe(content)
  })

  it('decodes a character split across two reads, and rejects one split by the end of the file', async () => {
    // A read chunk ends mid-character: the head byte is carried into the next step, as a whole-file decode would see it.
    const split = join(dir, 'split.txt')
    const head = 'x'.repeat(64 * 1024 - 1)
    const content = `${head}é${'y'.repeat(10)}`
    await writeFile(split, content)
    expect(await collect(streamWholeText(localTarget(split)))).toBe(content)
    // A file ending inside a character has no completing bytes, so the text is invalid.
    const truncated = join(dir, 'truncated.txt')
    await writeFile(truncated, Buffer.from([0x78, 0xc3]))
    await expect(collect(streamWholeText(localTarget(truncated)))).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
  })

  it('carries only the leading bytes of a well-formed sequence between steps', async () => {
    const step = (bytes: number[], tail: number[] = [], last = false) => localFileOperation({
      op: 'text', bytes: Uint8Array.from(bytes), tail: Uint8Array.from(tail), offset: 0, final: last, display: 'f',
    })
    // A three-byte character arrives one byte at a time, and a four-byte one keeps all of its continuation bytes.
    expect(await step([0xe2])).toMatchObject({ text: '', tail: Uint8Array.from([0xe2]) })
    expect(await step([0x82], [0xe2])).toMatchObject({ text: '', tail: Uint8Array.from([0xe2, 0x82]) })
    expect(await step([0xac], [0xe2, 0x82])).toMatchObject({ text: '€', tail: new Uint8Array(0) })
    expect(await step([0xf0, 0x9f, 0x98])).toMatchObject({ text: '', tail: Uint8Array.from([0xf0, 0x9f, 0x98]) })
    expect(await step([0x80], [0xf0, 0x9f, 0x98])).toMatchObject({ text: '😀', tail: new Uint8Array(0) })
    // A continuation byte that follows no lead byte is invalid, as is a partial sequence at the end of the stream.
    await expect(step([0xe2, 0x41])).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
    await expect(step([0x78, 0xe2], [], true)).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
  })

  it('drops a byte order mark split across steps only at the start of the stream', async () => {
    const step = (bytes: number[], tail: number[], offset: number) => localFileOperation({
      op: 'text', bytes: Uint8Array.from(bytes), tail: Uint8Array.from(tail), offset, final: false, display: 'f',
    })
    expect(await step([0xef], [], 0)).toMatchObject({ text: '', tail: Uint8Array.from([0xef]) })
    expect(await step([0xbb, 0xbf, 0x62], [0xef], 1)).toMatchObject({ text: 'b' })
    expect(await step([0xbb, 0xbf, 0x62], [0xef], 2)).toMatchObject({ text: '\uFEFFb' })
  })

  it('rejects a missing file, directory, binary, and invalid UTF-8', async () => {
    await expect(collect(streamWholeText(localTarget(join(dir, 'nope'))))).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    await expect(collect(streamWholeText(localTarget(dir)))).rejects.toMatchObject({ code: 'FS_NOT_REGULAR_FILE' })
    await writeFile(join(dir, 'bin'), Buffer.from([0x68, 0x00, 0x69]))
    await expect(collect(streamWholeText(localTarget(join(dir, 'bin'))))).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
    await writeFile(join(dir, 'bad'), Buffer.from([0x68, 0xff, 0x69]))
    await expect(collect(streamWholeText(localTarget(join(dir, 'bad'))))).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
  })

  it('honors a pre-aborted signal', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one')
    await expect(collect(streamWholeText(localTarget(file), AbortSignal.abort()))).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })

  it('passes a live (non-aborted) signal through the stream', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one\ntwo')
    expect(await collect(streamWholeText(localTarget(file), new AbortController().signal))).toBe('one\ntwo')
  })

  it('translates a mid-stream abort into FS_ABORTED', async () => {
    // A multi-chunk file so the stream yields more than once; abort after the
    // first chunk and assert the structured code, not a raw AbortError.
    const file = join(dir, 'big.txt')
    await writeFile(file, 'x'.repeat(256 * 1024))
    const ac = new AbortController()
    const run = async (): Promise<void> => {
      let seen = 0
      for await (const _chunk of streamWholeText(localTarget(file), ac.signal)) {
        seen += 1
        if (seen === 1) ac.abort()
      }
    }
    await expect(run()).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })
})

// Windows drives only the read-only attribute through `chmod` and reports synthetic `stat` mode
// bits, so mode assertions are POSIX-only; native DACL preservation is asserted separately.
const posixModes = process.platform !== 'win32'

function daclAcePolicy(descriptor: Buffer): string[] {
  const daclOffset = descriptor.readUInt32LE(16)
  if (daclOffset === 0) return []
  const aceCount = descriptor.readUInt16LE(daclOffset + 4)
  const policy: string[] = []
  const seen = new Set<string>()
  let offset = daclOffset + 8
  for (let index = 0; index < aceCount; index++) {
    const size = descriptor.readUInt16LE(offset + 2)
    const ace = Buffer.from(descriptor.subarray(offset, offset + size))
    // INHERITED_ACE records which parent ACE produced this entry, not the entry's access policy.
    ace.writeUInt8(ace.readUInt8(1) & ~0x10, 1)
    const key = ace.toString('hex')
    if (!seen.has(key)) {
      seen.add(key)
      policy.push(key)
    }
    offset += size
  }
  return policy
}

describe('writeFileAtomic — temp-file safety', () => {
  it('writes through a private staging dir and owner-only temp file', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'old')
    if (posixModes) await chmod(file, 0o640)
    let inspected = false
    await writeFileAtomic(file, 'hello', 0o640, undefined, {
      inspectTemp: async ({ stagingDir, tempPath }) => {
        inspected = true
        const [staging, temp] = await Promise.all([stat(stagingDir), stat(tempPath)])
        expect(staging.isDirectory()).toBe(true)
        expect(temp.isFile()).toBe(true)
        if (posixModes) {
          expect(staging.mode & 0o777).toBe(0o700)
          expect(temp.mode & 0o777).toBe(0o600)
        }
      },
    })
    expect(inspected).toBe(true)
    expect(await readFile(file, 'utf8')).toBe('hello')
    if (posixModes) expect((await stat(file)).mode & 0o777).toBe(0o640)
    expect((await readdir(dir)).filter(n => n.includes('.tmp'))).toEqual([])
  })

  it.skipIf(process.platform !== 'win32')('protects staged content with the existing target DACL and preserves it after replacement', async () => {
    const file = join(dir, 'protected.txt')
    await writeFile(file, 'old')
    await copyFileDaclWin32(file, file)
    const expectedDacl = await readFileDaclWin32(file)

    await writeFileAtomic(file, 'new', (await stat(file)).mode, undefined, {
      inspectTemp: async ({ tempPath }) => {
        expect(await readFileDaclWin32(tempPath)).toEqual(expectedDacl)
      },
    })

    expect(await readFile(file, 'utf8')).toBe('new')
    expect(daclAcePolicy(await readFileDaclWin32(file))).toEqual(daclAcePolicy(expectedDacl))
  })

  it('copies a Windows target DACL before content and publishes through secure replacement', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'old')
    const calls: string[] = []

    await writeFileAtomic(file, 'new', 0o666, undefined, {
      platform: 'win32',
      copyFileDacl: async (source, temp) => {
        calls.push(`copy:${source}`)
        expect(await readFile(temp, 'utf8')).toBe('')
      },
      replaceFile: async (target, temp) => {
        calls.push(`replace:${target}`)
        await rename(temp, target)
      },
    })

    expect(calls).toEqual([`copy:${file}`, `replace:${file}`])
    expect(await readFile(file, 'utf8')).toBe('new')
  })

  it('creates a new Windows file through directory inheritance without replacement calls', async () => {
    const file = join(dir, 'new.txt')
    const unexpected = async (): Promise<void> => { throw new Error('unexpected native replacement call') }

    await writeFileAtomic(file, 'new', undefined, undefined, {
      platform: 'win32',
      copyFileDacl: unexpected,
      replaceFile: unexpected,
    })

    expect(await readFile(file, 'utf8')).toBe('new')
  })

  it('recreates a vanished Windows target with the already-protected temp', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'old')
    const missing = Object.assign(new Error('target vanished'), { code: 'ENOENT' })

    await writeFileAtomic(file, 'new', 0o666, undefined, {
      platform: 'win32',
      copyFileDacl: () => Promise.resolve(),
      replaceFile: async () => { throw missing },
    })

    expect(await readFile(file, 'utf8')).toBe('new')
  })

  it('surfaces a Windows secure-replacement failure and cleans the staging directory', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'old')
    const denied = Object.assign(new Error('replace denied'), { code: 'EACCES' })

    await expect(writeFileAtomic(file, 'new', 0o666, undefined, {
      platform: 'win32',
      copyFileDacl: () => Promise.resolve(),
      replaceFile: async () => { throw denied },
    })).rejects.toMatchObject({ code: 'FS_PERMISSION_DENIED', cause: denied })
    expect(await readFile(file, 'utf8')).toBe('old')
    expect((await readdir(dir)).filter(name => name.includes('.tmp'))).toEqual([])
  })

  it('maps a non-collision guarded-create publication failure and cleans staging', async () => {
    const file = join(dir, 'a.txt')
    const denied = Object.assign(new Error('link denied'), { code: 'EACCES' })

    await expect(writeFileAtomic(file, 'ours', undefined, undefined, {
      linkFile: async () => { throw denied },
    }, { displayPath: file, createIfAbsent: true })).rejects.toMatchObject({ code: 'FS_IO_ERROR', cause: denied })
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(dir)).filter(name => name.includes('.tmp'))).toEqual([])
  })

  it('maps a guarded-create target-inspection failure and cleans staging', async () => {
    const file = join(dir, 'a.txt')
    const linkFailure = Object.assign(new Error('link failed'), { code: 'EIO' })
    const inspectionFailure = Object.assign(new Error('inspection denied'), { code: 'EACCES' })

    await expect(writeFileAtomic(file, 'ours', undefined, undefined, {
      linkFile: async () => { throw linkFailure },
      inspectPublicationTarget: async () => { throw inspectionFailure },
    }, { displayPath: file, createIfAbsent: true })).rejects.toMatchObject({ code: 'FS_IO_ERROR', cause: inspectionFailure })
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(dir)).filter(name => name.includes('.tmp'))).toEqual([])
  })

  it('rejects a guarded-create collision that vanishes before inspection', async () => {
    const file = join(dir, 'a.txt')
    const collision = Object.assign(new Error('target existed'), { code: 'EEXIST' })

    await expect(writeFileAtomic(file, 'ours', undefined, undefined, {
      linkFile: async () => { throw collision },
    }, { displayPath: file, createIfAbsent: true })).rejects.toMatchObject({
      code: 'FS_NOT_OBSERVED',
      message: `cannot overwrite existing "${file}" without reading it first`,
      cause: collision,
    })
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(dir)).filter(name => name.includes('.tmp'))).toEqual([])
  })

  it('uses the display path and target type when guarded publication finds a competitor', async () => {
    const file = join(dir, 'a.txt')
    const displayPath = join(dir, 'linked-workspace', 'a.txt')

    await expect(writeFileAtomic(file, 'ours', undefined, undefined, {
      inspectTemp: async () => { await writeFile(file, 'competitor') },
    }, { displayPath, createIfAbsent: true })).rejects.toMatchObject({
      code: 'FS_NOT_OBSERVED',
      message: `cannot overwrite existing "${displayPath}" without reading it first`,
    })
    expect(await readFile(file, 'utf8')).toBe('competitor')

    await rm(file)
    await expect(writeFileAtomic(file, 'ours', undefined, undefined, {
      inspectTemp: async () => { await mkdir(file) },
    }, { displayPath, createIfAbsent: true })).rejects.toMatchObject({
      code: 'FS_NOT_REGULAR_FILE',
      message: `cannot write "${displayPath}": not a regular file`,
    })
    expect((await stat(file)).isDirectory()).toBe(true)
  })

  it('does not turn post-commit staging cleanup failure into a failed guarded write', async () => {
    const file = join(dir, 'a.txt')
    const cleanupFailure = new Error('staging cleanup failed')

    await expect(writeFileAtomic(file, 'ours', undefined, undefined, {
      removeStagingDir: async () => { throw cleanupFailure },
    }, { displayPath: file, createIfAbsent: true })).resolves.toBeUndefined()
    expect(await readFile(file, 'utf8')).toBe('ours')
  })

  it.skipIf(!posixModes)('applies the umask to 0644 for new text and keeps private files at 0600 on replacement', async () => {
    const file = join(dir, 'a.txt')
    const reference = join(dir, 'reference')
    await writeFile(reference, '', { mode: 0o644 })
    await writeFileAtomic(file, 'hello', undefined, undefined, {
      inspectTemp: async ({ tempPath }) => {
        expect((await stat(tempPath)).mode & 0o777).toBe(0o600)
      },
    })
    expect((await stat(file)).mode & 0o777).toBe((await stat(reference)).mode & 0o777)
    await chmod(file, 0o600)
    await writeFileAtomic(file, 'updated', 0o600, undefined)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('opens staging paths exclusively — a pre-existing path is never clobbered', async () => {
    const file = join(dir, 'a.txt')
    const tempDirName = '.fixed-temp.tmpdir'
    await mkdir(join(dir, tempDirName))
    await writeFile(join(dir, tempDirName, 'PRECIOUS'), 'keep')
    await expect(
      writeFileAtomic(file, 'hello', undefined, undefined, { tempDirName: () => tempDirName }),
    ).rejects.toMatchObject({ code: 'FS_IO_ERROR', cause: { code: 'EEXIST' } })
    expect(await readFile(join(dir, tempDirName, 'PRECIOUS'), 'utf8')).toBe('keep')
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('creates parent directories as needed', async () => {
    const file = join(dir, 'nested', 'deep', 'a.txt')
    await writeFileAtomic(file, 'hi', undefined, undefined)
    expect(await readFile(file, 'utf8')).toBe('hi')
  })

  it('passes a live (non-aborted) signal through the write', async () => {
    const file = join(dir, 'a.txt')
    await writeFileAtomic(file, 'hi', undefined, new AbortController().signal)
    expect(await readFile(file, 'utf8')).toBe('hi')
  })

  it('aborts before writing when the signal is already aborted', async () => {
    const file = join(dir, 'a.txt')
    await expect(writeFileAtomic(file, 'hi', undefined, AbortSignal.abort())).rejects.toMatchObject({ code: 'FS_ABORTED' })
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('cleans up the temp file when the final rename fails', async () => {
    const sub = join(dir, 'occupied')
    await mkdir(sub)
    await expect(writeFileAtomic(sub, 'hi', undefined, undefined)).rejects.toBeInstanceOf(Error)
    expect((await readdir(dir)).filter(n => n.includes('.tmp'))).toEqual([])
  })
})

describe('edit', () => {
  const edit = (path: string, oldString: string, newString: string, replaceAll = false, signal?: AbortSignal) =>
    localFileOperation({ op: 'edit', path, display: path, edit: { oldString, newString, replaceAll }, expected: undefined }, signal)

  it('matches on LF and writes back CRLF', async () => {
    const file = join(dir, 'crlf.txt')
    await writeFile(file, 'one\r\ntwo\r\n')
    expect(await edit(file, 'one\r\ntwo', 'one\nTWO')).toMatchObject({ before: 'one\ntwo\n', after: 'one\nTWO\n' })
    expect(await readFile(file, 'utf8')).toBe('one\r\nTWO\r\n')
  })

  it('passes a live signal through and reports a mid-read abort as FS_ABORTED', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'one\ntwo')
    expect(await edit(file, 'one', '1', false, new AbortController().signal)).toMatchObject({ after: '1\ntwo' })
    const ac = new AbortController()
    const pending = edit(file, 'two', '2', false, ac.signal)
    ac.abort()
    await expect(pending).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })

  it('classifies a missing file and a directory by the display path', async () => {
    const editAs = (path: string, display: string) =>
      localFileOperation({ op: 'edit', path, display, edit: { oldString: 'a', newString: 'b', replaceAll: false }, expected: undefined })
    // The version guard runs first, so a file missing before the edit reads as changed since it was read.
    await expect(editAs(join(dir, 'missing'), '~/missing')).rejects.toMatchObject({
      name: 'FsError', code: 'FS_STALE_VERSION', message: 'cannot edit "~/missing": file changed since it was read',
    })
    await expect(editAs(dir, '~/dir')).rejects.toMatchObject({
      name: 'FsError', code: 'FS_NOT_REGULAR_FILE', message: 'cannot edit "~/dir": not a regular file',
    })
  })

  it('classifies a file removed or replaced by a directory between the version guard and the read', async () => {
    const file = join(dir, 'a.txt')
    let beforeRead = async (): Promise<void> => {}
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return {
        ...actual,
        async readFile(...args: Parameters<typeof actual.readFile>) {
          await beforeRead()
          return actual.readFile(...args)
        },
      }
    })
    try {
      const { localFileOperation: isolated } = await import('../src/fsio.ts')
      const editAs = (display: string) =>
        isolated({ op: 'edit', path: file, display, edit: { oldString: 'a', newString: 'b', replaceAll: false }, expected: undefined })
      await writeFile(file, 'a')
      beforeRead = () => unlink(file)
      await expect(editAs('~/missing')).rejects.toMatchObject({
        name: 'FsError', code: 'FS_NOT_FOUND', message: 'cannot edit "~/missing": not found',
      })
      await writeFile(file, 'a')
      beforeRead = async () => {
        await unlink(file)
        await mkdir(file)
      }
      await expect(editAs('~/dir')).rejects.toMatchObject({
        name: 'FsError', code: 'FS_NOT_REGULAR_FILE', message: 'cannot edit "~/dir": not a regular file',
      })
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })
})

describe('atomic write failures', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('maps denied parent and staging creation to typed permission failures', async () => {
    const locked = join(dir, 'locked')
    await mkdir(locked, { mode: 0o555 })
    try {
      for (const target of [join(locked, 'file'), join(locked, 'missing', 'file')]) {
        await expect(writeFileAtomic(target, 'content', undefined, undefined)).rejects.toMatchObject({
          code: 'FS_PERMISSION_DENIED', message: `cannot write "${target}": permission denied`,
        })
        await expect(writeFileAtomic(target, 'content', undefined, undefined, {}, { displayPath: '~/shown' })).rejects.toMatchObject({
          code: 'FS_PERMISSION_DENIED', message: 'cannot write "~/shown": permission denied',
        })
      }
      expect(await readdir(locked)).toEqual([])
    } finally { await chmod(locked, 0o755) }
  })

  it('maps a parent path blocked by a regular file to FS_IO_ERROR on every platform', async () => {
    const blocker = join(dir, 'blocker')
    await writeFile(blocker, 'file')
    const target = join(blocker, 'child')
    await expect(writeFileAtomic(target, 'content', undefined, undefined)).rejects.toMatchObject({
      code: 'FS_IO_ERROR', message: expect.stringContaining(`cannot write "${target}": `) as string, cause: expect.any(Error) as Error,
    })
    expect(await readFile(blocker, 'utf8')).toBe('file')
  })

  it.each([new Error('provider defect'), Object.assign(new Error('invalid errno'), { code: 1 }), 'provider defect'])(
    'preserves unexpected failures during staging: %s', async (failure) => {
      const file = join(dir, 'a')
      await expect(writeFileAtomic(file, 'new', undefined, undefined, {
        inspectTemp: async () => { throw failure },
      })).rejects.toBe(failure)
      expect(await readdir(dir)).toEqual([])
    },
  )
})

describe('publication staging', () => {
  it('stages in this process and a fresh UUID, so two writers of one target never share a directory', async () => {
    const file = join(dir, 'a.txt')
    const staging: string[] = []
    for (const content of ['one', 'two']) {
      await localFileOperation({ op: 'write', path: file, display: file, content, options: { createMode: 0o644 }, basisMaxBytes: 0 }, undefined, {
        inspectTemp: ({ stagingDir }) => { staging.push(stagingDir) },
      })
    }
    const pattern = new RegExp(`^\\.a\\.txt\\.${process.pid}\\.[0-9a-f-]{36}\\.tmpdir$`, 'u')
    expect(staging).toHaveLength(2)
    for (const stagingDir of staging) expect(basename(stagingDir)).toMatch(pattern)
    expect(staging[0]).not.toBe(staging[1])
  })
})

describe('Node errno classification', () => {
  it('passes a metadata failure without an errno code through as a defect', async () => {
    vi.resetModules()
    const defect = new TypeError('forged metadata fault')
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs/promises')>()
      return { ...actual, async stat() { throw defect } }
    })
    try {
      const { localFileOperation: isolated } = await import('../src/fsio.ts')
      await expect(isolated({ op: 'stat', path: dir })).rejects.toBe(defect)
    } finally {
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('refuses a move onto its own source before touching it', async () => {
    const file = join(dir, 'a.txt')
    await writeFile(file, 'a')
    await expect(localFileOperation({
      op: 'move', source: file, sourceDisplay: file, sourceVersion: 'v', destination: file, destinationDisplay: file,
      content: 'b', crlf: false, expected: undefined, basisMaxBytes: 0,
    })).rejects.toMatchObject({ code: 'FS_SAME_TARGET' })
    expect(await readFile(file, 'utf8')).toBe('a')
  })

  it('classifies metadata, resolution, and read faults on a symlink loop', async () => {
    const loop = join(dir, 'loop')
    await symlink(loop, loop)
    const ioError = { name: 'FsError', code: 'FS_IO_ERROR' }
    await expect(probe(loop)).rejects.toMatchObject(ioError)
    await expect(resolveLocalTarget(dir, 'loop')).rejects.toMatchObject(ioError)
    await expect(readWholeText(localTarget(loop))).rejects.toMatchObject(ioError)
  })

  it('classifies a regular file replaced by a directory after the raw-read stat', async () => {
    const file = join(dir, 'swap.bin')
    await writeFile(file, 'bytes')
    const failure = await readWholeBytes(localTarget(file), undefined, 1024, {
      inspectReadBytesAfterStat: async () => {
        await unlink(file)
        await mkdir(file)
      },
    }).then(() => undefined, (caught: unknown) => caught)
    expect(failure).toBeInstanceOf(FsError)
    expect(failure).toMatchObject({ name: 'FsError', code: 'FS_NOT_REGULAR_FILE', cause: expect.objectContaining({ code: 'EISDIR' }) as Error })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('maps unreadable file content to FS_PERMISSION_DENIED', async () => {
    const file = join(dir, 'locked.txt')
    await writeFile(file, 'secret')
    await chmod(file, 0o000)
    try {
      const denied = { name: 'FsError', code: 'FS_PERMISSION_DENIED', message: `cannot read "${file}": permission denied` }
      await expect(readWholeText(localTarget(file))).rejects.toMatchObject(denied)
      await expect(collect(streamWholeText(localTarget(file)))).rejects.toMatchObject(denied)
      await expect(readByteWindow(localTarget(file), { offset: 0, length: 4 })).rejects.toMatchObject(denied)
      await expect(localFileOperation({ op: 'edit', path: file, display: file, edit: { oldString: 's', newString: 'S', replaceAll: false }, expected: undefined }))
        .rejects.toMatchObject({ code: 'FS_PERMISSION_DENIED', message: `cannot edit "${file}": permission denied` })
    } finally {
      await chmod(file, 0o600)
    }
  })
})
