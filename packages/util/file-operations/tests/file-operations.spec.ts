/**
 * `fileOperation` and `fileOperations` with a caller-supplied machine. `@deepseek-ai/dsh-fs-local` runs every
 * `FileSystem` operation through them, so its tests cover the file rules; these cover the defaults a caller leaves to
 * the module, machine answers a test host may not produce, such as a permission denial, a symbolic link or a FIFO,
 * and the result bound and write sandbox that an execution host's run supplies.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, expect, it, vi, type TestContext } from 'vitest'
import { FsTargetKey } from '@deepseek-ai/dsh-fs'
import {
  fileOperation, fileOperationError, fileOperations,
  type FileOperationEnv, type FileOperationHooks, type FileOperationRequest, type FileOperationRunner,
} from '@deepseek-ai/dsh-util-file-operations'

/** A directory owned by one test and removed when it finishes. */
async function testDirectory(context: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-file-operations-'))
  context.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** This process's modules as the machine, with `dir` as its working directory. */
const machine = (dir: string, hooks?: FileOperationHooks): FileOperationEnv =>
  ({ fs, path, platform: process.platform, cwd: dir, ...hooks === undefined ? {} : { hooks } })

/** A runner on {@link machine} that rejects with `FsError`s. */
const runnerIn = (dir: string): FileOperationRunner => async <R extends FileOperationRequest>(request: R, signal?: AbortSignal) => {
  try {
    return await fileOperation(request, { ...machine(dir), ...signal === undefined ? {} : { signal } })
  } catch (error) {
    throw fileOperationError(error)
  }
}


describe('fileOperation', () => {
  it('reports a permission denial of the machine as FS_PERMISSION_DENIED', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'locked.txt')
    await writeFile(file, 'secret')
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    const machineFs = Object.assign({ ...fs }, { readFile: vi.fn().mockRejectedValue(denied) })
    await expect(fileOperation({ op: 'read', path: file, display: file }, { ...machine(dir), fs: machineFs })).rejects.toMatchObject({
      code: 'FS_PERMISSION_DENIED', message: `cannot read "${file}": permission denied`,
    })
  })

  it('fails a byte read cancelled while its last read reaches the end of the file', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.bin')
    await writeFile(file, 'abc')
    const controller = new AbortController()
    const open = async (target: string, flags: string): Promise<fs.FileHandle> => {
      const handle = await fs.open(target, flags)
      const read = async (buffer: Uint8Array, offset: number, length: number, position: null): Promise<fs.FileReadResult<Uint8Array>> => {
        const outcome = await handle.read(buffer, offset, length, position)
        // The end of the file arrives together with the cancellation.
        if (outcome.bytesRead === 0) controller.abort()
        return outcome
      }
      return Object.assign(Object.create(handle) as fs.FileHandle, { read })
    }
    const machineFs = Object.assign({ ...fs }, { open })
    const env = { ...machine(dir), fs: machineFs, signal: controller.signal }
    await expect(fileOperation({ op: 'bytes', path: file, display: file, maxBytes: 1024 }, env)).rejects.toMatchObject({
      code: 'FS_ABORTED', message: 'read aborted',
    })
  })

  it.for([
    ['a symbolic link', { isSymbolicLink: () => true }, 'symlink'],
    ['an entry that is neither a file nor a directory, such as a FIFO', { isFile: () => false, isDirectory: () => false }, 'other'],
  ] as const)('reports %s the machine lists by its own type', async ([_entry, answers, type], context) => {
    const dir = await testDirectory(context)
    const entry = path.join(dir, 'entry')
    await writeFile(entry, 'content')
    const info = Object.assign(await fs.lstat(entry, { bigint: true }), answers)
    const machineFs = Object.assign({ ...fs }, { lstat: vi.fn().mockResolvedValue(info) })
    expect(await fileOperation({ op: 'lstat', path: entry, cwd: undefined }, { ...machine(dir), fs: machineFs })).toMatchObject({ type })
  })

  it('resolves a relative path against the machine directory when the request names none', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.txt')
    await writeFile(file, 'a')
    expect(await fileOperation({ op: 'resolve', path: 'a.txt', cwd: undefined }, machine(dir)))
      .toEqual({ display: file, real: await realpath(file) })
  })

  it('stages a publication without staging-name hooks in a hidden sibling directory named after the target', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.txt')
    const staged: Array<{ stagingDir: string; tempPath: string }> = []
    await fileOperation(
      { op: 'write', path: file, display: file, content: 'one', options: { createMode: 0o644 }, basisMaxBytes: 0 },
      machine(dir, { inspectTemp: (paths) => { staged.push(paths) } }),
    )
    expect(staged).toHaveLength(1)
    const [{ stagingDir, tempPath }] = staged as [{ stagingDir: string; tempPath: string }]
    expect(path.dirname(stagingDir)).toBe(dir)
    expect(path.basename(stagingDir)).toMatch(/^\.a\.txt\.[0-9a-z]+\.tmpdir$/u)
    expect(tempPath).toBe(path.join(stagingDir, 'a.txt.tmp'))
    expect(await readdir(dir)).toEqual(['a.txt'])
    expect(await readFile(file, 'utf8')).toBe('one')
  })

  it.skipIf(process.platform === 'win32').for([
    { name: 'text', content: 'private', createMode: 0o644, mask: 0o077, expected: 0o600 },
    { name: 'binary', content: Uint8Array.of(0xff), createMode: 0o600, mask: 0o200, expected: 0o400 },
  ] as const)('respects a restrictive umask on new $name files', async ({ content, createMode, mask, expected }, context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'private')
    const open = (target: string, flags: string, mode: number) => fs.open(target, flags, mode & ~mask)
    const machineFs = Object.assign({ ...fs }, { open })
    await fileOperation(
      { op: 'write', path: file, display: file, content, options: { createMode }, basisMaxBytes: 0 },
      { ...machine(dir), fs: machineFs },
    )
    expect((await fs.stat(file)).mode & 0o777).toBe(expected)
  })

  it('rejects an empty old_string before matching', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.txt')
    await writeFile(file, 'abc')
    await expect(fileOperation(
      { op: 'edit', path: file, display: file, edit: { oldString: '', newString: 'x', replaceAll: true }, expected: undefined }, machine(dir),
    )).rejects.toMatchObject({ code: 'FS_EDIT_NOT_FOUND', message: 'old_string must be a non-empty string' })
    expect(await readFile(file, 'utf8')).toBe('abc')
  })

  it('takes a cwd spelled like a drive-relative path as its own base only on Windows', async () => {
    // An identity realpath makes the result the display path on any host.
    const files = { ...fs, realpath: async (target: string) => target } as typeof fs
    const resolveIn = (platform: string, paths: typeof path, cwd: string) =>
      fileOperation({ op: 'resolve', path: 'a.txt', cwd: 'C:foo' }, { fs: files, path: paths, platform, cwd })
    expect(await resolveIn('linux', path.posix, '/base')).toEqual({ display: '/base/C:foo/a.txt', real: '/base/C:foo/a.txt' })
    const windows = path.win32.resolve('C:foo', 'a.txt')
    expect(await resolveIn('win32', path.win32, 'C:\\base')).toEqual({ display: windows, real: windows })
  })

  it('compounds resolve, stat, and bounded read in readRegular', async (context) => {
    const dir = await testDirectory(context)
    const sub = path.join(dir, 'sub')
    await mkdir(sub)
    const file = path.join(sub, 'a.txt')
    await writeFile(file, 'hello')
    const realFile = await realpath(file)
    const realSub = await realpath(sub)

    expect(await fileOperation({ op: 'readRegular', path: 'sub/a.txt', cwd: undefined }, machine(dir)))
      .toEqual({ status: 'file', display: file, real: realFile, info: { version: expect.any(String) as string, type: 'file', size: 5, mode: expect.any(Number) as number }, content: 'hello' })
    expect(await fileOperation({ op: 'readRegular', path: 'a.txt', cwd: 'sub' }, machine(dir)))
      .toMatchObject({ status: 'file', display: file, real: realFile, content: 'hello' })
    expect(await fileOperation({ op: 'readRegular', path: 'missing.txt', cwd: sub }, machine(dir)))
      .toEqual({ status: 'absent', display: path.join(sub, 'missing.txt'), real: path.join(realSub, 'missing.txt') })
    expect(await fileOperation({ op: 'readRegular', path: 'sub', cwd: undefined }, machine(dir)))
      .toMatchObject({ status: 'not-file', display: sub, real: realSub, info: { type: 'directory' } })

    const readSpy = vi.fn(fs.readFile)
    const machineFs = Object.assign({ ...fs }, { readFile: readSpy })
    expect(await fileOperation({ op: 'readRegular', path: 'sub/a.txt', cwd: undefined, streamMinSize: 5 }, { ...machine(dir), fs: machineFs }))
      .toMatchObject({ status: 'stream', display: file, real: realFile, info: { type: 'file', size: 5 } })
    expect(readSpy).not.toHaveBeenCalled()
  })

  it('reads bounded byte ranges without loading the whole file', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'ramp.bin')
    await writeFile(file, Buffer.from([10, 20, 30, 40, 50]))
    expect(await fileOperation({ op: 'byteRange', path: file, display: file, offset: 1, length: 3 }, machine(dir)))
      .toEqual(new Uint8Array([20, 30, 40]))
    expect(await fileOperation({ op: 'byteRange', path: file, display: file, offset: 4, length: 10 }, machine(dir)))
      .toEqual(new Uint8Array([50]))
    expect(await fileOperation({ op: 'byteRange', path: file, display: file, offset: 10, length: 4 }, machine(dir)))
      .toEqual(new Uint8Array([]))
    expect(await fileOperation({ op: 'byteRange', path: file, display: file, offset: 0, length: 0 }, machine(dir)))
      .toEqual(new Uint8Array([]))
    await expect(fileOperation(
      { op: 'byteRange', path: file, display: file, offset: 0, length: 100 },
      { ...machine(dir), limits: { maxMessageBytes: 4100 } },
    )).rejects.toMatchObject({ code: 'FS_TOO_LARGE' })
    const failedOpen = Object.assign({ ...fs }, {
      open: vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' })),
    })
    await expect(fileOperation(
      { op: 'byteRange', path: file, display: file, offset: 0, length: 2 },
      { ...machine(dir), fs: failedOpen },
    )).rejects.toMatchObject({ code: 'FS_PERMISSION_DENIED' })

    const abortController = new AbortController()
    const abortingStatFs = Object.assign({ ...fs }, {
      stat: vi.fn(async (target: Parameters<typeof fs.stat>[0], opts?: Parameters<typeof fs.stat>[1]) => {
        const result = await fs.stat(target, opts)
        abortController.abort()
        return result
      }),
    })
    await expect(fileOperation(
      { op: 'byteRange', path: file, display: file, offset: 0, length: 0 },
      { ...machine(dir), fs: abortingStatFs, signal: abortController.signal },
    )).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })
})

describe('fileOperation with a result limit', () => {
  it('refuses a listing and text larger than the limit carries', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.txt')
    await writeFile(file, 'abcdef')
    await mkdir(path.join(dir, 'empty'))
    const env = { ...machine(dir), limits: { maxMessageBytes: 4096 + 10 } }
    const run = (request: FileOperationRequest) => fileOperation(request, env).catch(fileOperationError)
    expect(await run({ op: 'list', path: path.join(dir, 'empty'), display: 'empty' })).toEqual([])
    expect(await run({ op: 'list', path: dir, display: dir }))
      .toMatchObject({ code: 'FS_TOO_LARGE', message: `cannot list "${dir}": larger than the execution host connection carries` })
    const tooLarge = { code: 'FS_TOO_LARGE', message: `cannot read "${file}": larger than the execution host connection carries` }
    expect(await run({ op: 'read', path: file, display: file })).toMatchObject(tooLarge)
    expect(await run({ op: 'readRegular', path: 'a.txt', cwd: dir })).toMatchObject(tooLarge)
    expect(await run({ op: 'load', path: file, display: file, verb: 'read', expected: undefined })).toMatchObject(tooLarge)
    expect(await run({ op: 'edit', path: file, display: file, edit: { oldString: 'a', newString: 'b', replaceAll: false }, expected: undefined }))
      .toMatchObject({ code: 'FS_TOO_LARGE' })
    await writeFile(file, 'ab')
    expect(await run({ op: 'edit', path: file, display: file, edit: { oldString: 'a', newString: 'bbbb', replaceAll: false }, expected: undefined }))
      .toMatchObject({ code: 'FS_TOO_LARGE' })
    expect(await readFile(file, 'utf8')).toBe('ab')
  })
})

describe('fileOperation under an execution host file guard', () => {
  /** The guard's refusal of one write-class call: a name of its own and the `SANDBOX_DENIED` code. */
  const refusal = (call: string, target: string): Error => Object.assign(
    new Error(`cannot ${call} "${target}": file access denied under workspace-write mode; writable roots: /srv/app`),
    { name: 'SandboxError', code: 'SANDBOX_DENIED' },
  )
  const guarded = (dir: string, files: typeof fs): FileOperationEnv => ({ ...machine(dir), fs: files })

  it('reports a refused publication as FS_SANDBOX_DENIED with the guard\'s message', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.txt')
    const env = guarded(dir, { ...fs, mkdir: async () => { throw refusal('mkdir', dir) } })
    await expect(fileOperation({ op: 'write', path: file, display: file, content: 'x', options: { createMode: 0o644 }, basisMaxBytes: 0 }, env))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED', message: refusal('mkdir', dir).message })
    expect(await readdir(dir)).toEqual([])
  })

  it('reports a refused removal as FS_SANDBOX_DENIED, failing a delete and naming the kept source of a move', async (context) => {
    const dir = await testDirectory(context)
    const source = path.join(dir, 'a.txt')
    const destination = path.join(dir, 'b.txt')
    await writeFile(source, 'a')
    // Only the source lies outside the writable roots; the destination's staging directory is removed as usual.
    const env = guarded(dir, {
      ...fs,
      rm: (target, options) => target === source ? Promise.reject(refusal('rm', source)) : fs.rm(target, options),
    })
    const denied = { code: 'FS_SANDBOX_DENIED', message: refusal('rm', source).message }
    await expect(fileOperation({ op: 'delete', path: source, display: source, expected: undefined, basisMaxBytes: 0 }, env))
      .rejects.toMatchObject(denied)
    const { version } = await fileOperation({ op: 'stat', path: source }, env) as { version: string }
    expect(await fileOperation({
      op: 'move', source, sourceDisplay: source, sourceVersion: version, destination, destinationDisplay: destination,
      content: 'a', crlf: false, expected: undefined, basisMaxBytes: 0,
    }, env)).toMatchObject({ operation: 'create', sourceFailure: denied })
    expect((await readdir(dir)).sort()).toEqual(['a.txt', 'b.txt'])
  })

  it('refuses a move whose source the run may not write before it publishes the destination', async (context) => {
    const dir = await testDirectory(context)
    const source = path.join(dir, 'a.txt')
    const destination = path.join(dir, 'b.txt')
    await writeFile(source, 'a')
    const asked: string[] = []
    const env = {
      ...machine(dir),
      sandbox: { mode: 'workspace-write', canWrite: async (target: string) => { asked.push(target); return target !== source } },
    }
    const move = (from: string, version: string) => fileOperation({
      op: 'move', source: from, sourceDisplay: 'a.txt', sourceVersion: version, destination, destinationDisplay: 'b.txt',
      content: 'a', crlf: false, expected: undefined, basisMaxBytes: 0,
    }, env)
    // A source that fails validation is reported as such; the guard is asked only about a source the move would remove.
    await expect(move(path.join(dir, 'missing.txt'), 'v')).rejects.toMatchObject({ code: 'FS_STALE_VERSION' })
    expect(asked).toEqual([])
    const { version } = await fileOperation({ op: 'stat', path: source }, env) as { version: string }
    await expect(move(source, version)).rejects.toMatchObject({
      code: 'FS_SANDBOX_DENIED', message: 'cannot move "a.txt": file access denied under workspace-write mode',
    })
    expect(asked).toEqual([source])
    expect(await readdir(dir)).toEqual(['a.txt'])
    expect(await readFile(source, 'utf8')).toBe('a')
  })

  it('moves a source the run may write, as a move without a sandbox does', async (context) => {
    const dir = await testDirectory(context)
    const source = path.join(dir, 'a.txt')
    const destination = path.join(dir, 'b.txt')
    await writeFile(source, 'a')
    const env = { ...machine(dir), sandbox: { mode: 'workspace-write', canWrite: () => Promise.resolve(true) } }
    const { version } = await fileOperation({ op: 'stat', path: source }, env) as { version: string }
    expect(await fileOperation({
      op: 'move', source, sourceDisplay: source, sourceVersion: version, destination, destinationDisplay: destination,
      content: 'a', crlf: false, expected: undefined, basisMaxBytes: 0,
    }, env)).toMatchObject({ operation: 'create', sourceFailure: null })
    expect(await readdir(dir)).toEqual(['b.txt'])
    expect(await readFile(destination, 'utf8')).toBe('a')
  })
})

describe('fileOperations', () => {
  const options = { keyOf: (real: string) => real, pathOf: (target: { targetKey: string }) => target.targetKey, basisMaxBytes: 1024 }

  it('resolves a requested path unchanged without an expandPath option', async (context) => {
    const dir = await testDirectory(context)
    const files = fileOperations(runnerIn(dir), { ...options, cwd: undefined })
    expect(await files.resolve('~/a.txt')).toMatchObject({ displayPath: path.join(dir, '~', 'a.txt') })
    expect(await files.lstat('~/a.txt')).toBeUndefined()
  })

  it('reads only the requested byte window through the shared operations', async (context) => {
    const dir = await testDirectory(context)
    await writeFile(path.join(dir, 'window'), 'abcd')
    const files = fileOperations(runnerIn(dir), { ...options, cwd: dir })
    expect(await files.readByteRange(await files.resolve('window'), { offset: 1, length: 2 })).toEqual(Uint8Array.of(98, 99))
  })

  it('refuses a move onto its own target before running an operation', async (context) => {
    const dir = await testDirectory(context)
    const requests: FileOperationRequest[] = []
    const run: FileOperationRunner = (request, signal) => { requests.push(request); return runnerIn(dir)(request, signal) }
    const files = fileOperations(run, { ...options, cwd: dir })
    const target = { targetKey: FsTargetKey(path.join(dir, 'a.txt')), displayPath: 'a.txt' }
    await expect(files.moveFile(target, target, {})).rejects.toMatchObject({ name: 'FsError', code: 'FS_SAME_TARGET', message: 'cannot move "a.txt" to itself' })
    expect(requests).toEqual([])
  })

  it('refuses a patch whose loaded and patched text exceed maxTextUnits before storing it', async (context) => {
    const dir = await testDirectory(context)
    const file = path.join(dir, 'a.txt')
    await writeFile(file, 'one\n')
    const files = fileOperations(runnerIn(dir), { ...options, cwd: dir, maxTextUnits: 9 })
    const target = await files.resolve('a.txt')
    const hunk = (from: string, to: string) => [{ lineNumber: 1, oldLines: [from], newLines: [to], isEndOfFile: false }]
    expect(await files.patchText(target, hunk('one', 'two'))).toMatchObject({ before: 'one\n', after: 'two\n' })
    await expect(files.patchText(target, hunk('two', 'three'))).rejects.toMatchObject({
      name: 'FsError', code: 'FS_TOO_LARGE', message: `cannot patch "${file}": larger than the execution host connection carries`,
    })
    expect(await readFile(file, 'utf8')).toBe('two\n')
  })

  it('exposes readRegular through fileOperations with target keys and stat metadata', async (context) => {
    const dir = await testDirectory(context)
    await mkdir(path.join(dir, 'sub'))
    await writeFile(path.join(dir, 'sub', 'a.txt'), 'hello')
    const files = fileOperations(runnerIn(dir), { ...options, cwd: dir })
    expect(await files.readRegular('sub/a.txt')).toMatchObject({
      status: 'file', target: { displayPath: path.join(dir, 'sub', 'a.txt') }, info: { type: 'file', size: 5 }, content: 'hello',
    })
    expect(await files.readRegular('a.txt', { cwd: path.join(dir, 'sub'), streamMinSize: 5 })).toMatchObject({
      status: 'stream', info: { type: 'file', size: 5 },
    })
    expect(await files.readRegular('missing.txt')).toMatchObject({
      status: 'absent', target: { displayPath: path.join(dir, 'missing.txt') },
    })
    expect(await files.readRegular('sub')).toMatchObject({
      status: 'not-file', info: { type: 'directory' },
    })
  })
})
