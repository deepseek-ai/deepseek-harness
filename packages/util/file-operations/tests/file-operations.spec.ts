/**
 * `fileOperation` and `fileOperations` with a caller-supplied machine. `@deepseek-ai/dsh-fs-local` runs every
 * `FileSystem` operation through them, so its tests cover the file rules; these cover the defaults a caller leaves to
 * the module, and machine answers a test host may not produce, such as a permission denial, a symbolic link or a FIFO.
 */
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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
      { op: 'write', path: file, display: file, content: 'one', expected: undefined, basisMaxBytes: 0 },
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
})

describe('fileOperations', () => {
  const options = { keyOf: (real: string) => real, pathOf: (target: { targetKey: string }) => target.targetKey, basisMaxBytes: 1024 }

  it('resolves a requested path unchanged without an expandPath option', async (context) => {
    const dir = await testDirectory(context)
    const files = fileOperations(runnerIn(dir), { ...options, cwd: undefined })
    expect(await files.resolve('~/a.txt')).toMatchObject({ displayPath: path.join(dir, '~', 'a.txt') })
    expect(await files.lstat('~/a.txt')).toBeUndefined()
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
})
