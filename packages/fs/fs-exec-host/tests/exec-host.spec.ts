/**
 * Exec-host file operations run the shared `fileOperation` through `ctx.execHosts`. The in-process exec host lets
 * coverage observe the exec-host function; the daemon suite runs the same cases through a real connection, proving
 * the source is self-contained.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import * as fsPromises from 'node:fs/promises'
import * as path from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ExecHostRegistry, {
  ExecHostError, type ExecHostContext, type ExecHostDefineOptions, type ExecHostFunction, type ExecHostHandlers,
  type ExecHostHandle, type ExecHostRunner, type ExecHostSandbox, type ExecHostValue,
} from '@deepseek-ai/dsh-exec-host'
import { serveConnection } from '@deepseek-ai/dsh-exec-host/src/daemon.ts'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { FsError, FsTargetKey, FsVersion, type FsErrorCode, type FsTarget } from '@deepseek-ai/dsh-fs'
import { parsePatch, type PatchHunk } from '@deepseek-ai/dsh-fs-patch'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { ExecHostFiles, type ExecHostFileOperations } from '../src/index.ts'

/**
 * The failure a daemon-side sandbox guard raises, as it crosses the seam: the daemon artifact cannot load the harness
 * error class, so it carries its own name and the filesystem code routing reads.
 * @param message - the denial the guard reports.
 * @returns the error the fake run throws.
 */
function sandboxDenial(message: string): Error {
  return Object.assign(new Error(message), { name: 'SandboxError', code: 'SANDBOX_DENIED' })
}

/** The facts a daemon gives a run's code when no runner confines it. */
const unconfinedSandbox: ExecHostSandbox = {
  mode: 'danger-full-access',
  enforcement: 'none',
  workspaceRoot: process.cwd(),
  additionalWritableRoots: [],
  canWrite: () => Promise.resolve(true),
}

const maxMessageBytes = 64 * 1024
const limits = { maxMessageBytes }
const rejectsWith = (code: FsErrorCode): Record<string, unknown> => expect.objectContaining({ name: 'FsError', code }) as Record<string, unknown>
const root = process.getuid?.() === 0
/**
 * Whether this platform cannot express a POSIX permission denial: `chmod` does not deny access on Windows, and a root
 * process is not denied by it either.
 */
const cannotDenyByMode = root || process.platform === 'win32'
/** Whether file modes are observable at all, which Windows does not implement the POSIX way. */
const modesObservable = process.platform !== 'win32'

type ExecHost = { execHosts: Pick<ExecHostRegistry, 'define' | 'limits'>; handle: ExecHostHandle; dispose: () => Promise<void> }

/**
 * Runs each function in this process with the registry's failure classes. `hostSignal` replaces the run's signal to
 * model a daemon that cancels a run on its own; `before` runs ahead of each request.
 */
function inProcess(options: {
  hostSignal?: AbortSignal
  before?: (request: { op: string }) => Promise<void>
  limits?: { maxMessageBytes: number }
  /** Every run's file operation and the policy it carried, in run order. */
  runs?: { op: string; sandbox: SandboxExecutionPolicy | undefined }[]
  /** Refuses one request the way a daemon-side sandbox guard does. */
  refuse?: (request: { op: string }) => Error | undefined
} = {}): ExecHost {
  const define = <A extends ExecHostValue, T, H extends ExecHostHandlers = Record<never, never>>(
    fn: ExecHostFunction<A, NoInfer<H>>, defineOptions: ExecHostDefineOptions<T, H>,
  ): ExecHostRunner<A, T> =>
    async (_handle, args, call) => {
      const { signal } = call
      options.runs?.push({ op: (args as { op: string }).op, sandbox: call.sandbox })
      const host: ExecHostContext<H> = {
        fs: fsPromises, files: undefined as never, path, cwd: process.cwd(), platform: process.platform,
        signal: options.hostSignal ?? signal,
        limits: options.limits ?? limits, sandbox: unconfinedSandbox,
        exec: () => Promise.reject(new Error('unused')), origin: {} as ExecHostContext<H>['origin'],
      }
      signal.throwIfAborted()
      await options.before?.(args as { op: string })
      let value: unknown
      try {
        const refusal = options.refuse?.(args as { op: string })
        if (refusal !== undefined) throw refusal
        value = await fn(structuredClone(args), host)
      } catch (error) {
        const { name, message, code } = error as Error & { code?: unknown }
        throw new ExecHostError(message, 'EXEC_HOST_RUN_FAILED', { remote: typeof code === 'string' ? { name, message, code } : { name, message } })
      }
      return defineOptions.result.parse(structuredClone(value))
    }
  return { execHosts: { define, limits: options.limits ?? limits }, handle: 'build-host' as ExecHostHandle, dispose: async () => {} }
}

async function daemon(): Promise<ExecHost> {
  const ctx = new Context()
  await ctx.use(ExecHostRegistry, {
    maxFrameBytes: 16 * 1024, maxMessageBytes, maxPending: 8, cancelGraceMs: 2000, killGraceMs: 500, connectTimeoutMs: 10_000,
  })
  const execHosts = ctx.get('execHosts')!
  const handle = execHosts.handle('build-host')
  execHosts.register({ handle, displayName: 'Build host' }, {
    async open() {
      const toDaemon = new PassThrough()
      const toHost = new PassThrough()
      const ended = serveConnection({ input: toDaemon, output: toHost, mechanisms: ['transport'], authTimeoutMs: 5000 })
      return { input: toHost, output: toDaemon, security: { kind: 'authenticated-transport' }, ended, close: () => { toDaemon.end() } }
    },
  })
  return { execHosts, handle, dispose: () => ctx.fiber.dispose() }
}

/** The hunks of one `*** Update File` operation. */
function hunks(body: string): readonly PatchHunk[] {
  const [operation] = parsePatch(`*** Begin Patch\n*** Update File: f\n${body}\n*** End Patch`)
  return operation?.kind === 'update' ? operation.hunks : []
}

/** A temporary directory owned by the current test; only it is removed afterwards. */
async function testDir(context: { onTestFinished: (fn: () => Promise<void>) => void }, prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)))
  context.onTestFinished(async () => {
    await chmod(dir, 0o700)
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

describe.each([
  ['in process', async () => inProcess()],
  ['through a daemon', daemon],
] as const)('exec-host file operations %s', (_label, setup) => {
  let dir: string
  let files: ExecHostFileOperations
  let handle: ExecHostHandle
  let dispose: () => Promise<void>
  const at = (name: string): Promise<FsTarget> => files.resolve(name, { cwd: dir })
  const file = (name: string): string => path.join(dir, name)

  beforeAll(async () => {
    const execHost = await setup()
    handle = execHost.handle
    dispose = execHost.dispose
    files = new ExecHostFiles(execHost.execHosts).files(handle)
  })
  afterAll(async () => { await dispose() })
  beforeEach(async (context) => { dir = await testDir(context, 'dsh-fs-exec-host-') })

  describe('resolve and lstat', () => {
    it('resolves relative paths against cwd, follows links and keys the target by exec host', async () => {
      await writeFile(file('real.txt'), 'x')
      await symlink(file('real.txt'), file('link.txt'))
      const target = await at('link.txt')
      expect(target).toEqual({ targetKey: `${handle}\u0000${file('real.txt')}`, displayPath: file('link.txt') })
      expect(files.processPath(target)).toBe(file('real.txt'))
      expect(await files.resolve(file('real.txt'))).toEqual({ targetKey: target.targetKey, displayPath: file('real.txt') })
      expect(await files.lstat('link.txt', { cwd: dir })).toMatchObject({ type: 'symlink' })
      expect(await files.lstat('real.txt', { cwd: dir })).toMatchObject({ type: 'file', size: 1 })
      expect(await files.lstat('missing', { cwd: dir })).toBeUndefined()
      expect(await files.lstat('real.txt/child', { cwd: dir })).toBeUndefined()
    })

    it('keeps the identity of a missing file under a linked missing directory', async () => {
      await mkdir(file('real'))
      await symlink(file('real'), file('alias'))
      const target = await at('alias/new/file.txt')
      expect(files.processPath(target)).toBe(path.join(dir, 'real', 'new', 'file.txt'))
      expect(target.displayPath).toBe(path.join(dir, 'alias', 'new', 'file.txt'))
    })

    it('resolves relative paths without cwd against the daemon directory', async () => {
      expect((await files.resolve('a.txt')).displayPath).toBe(path.join(process.cwd(), 'a.txt'))
      expect(await files.lstat('package.json')).toMatchObject({ type: 'file' })
    })

    it('refuses empty paths and paths through a file', async () => {
      await writeFile(file('file'), '')
      await expect(files.resolve('  ', { cwd: dir })).rejects.toEqual(rejectsWith('FS_NOT_FOUND'))
      await expect(files.lstat(' ', { cwd: dir })).rejects.toEqual(rejectsWith('FS_NOT_FOUND'))
      await expect(at('file/child')).rejects.toThrow('a parent path segment is not a directory')
    })

    it.skipIf(cannotDenyByMode)('maps a permission failure', async () => {
      await mkdir(file('locked'))
      await chmod(file('locked'), 0)
      await expect(at('locked/file')).rejects.toEqual(rejectsWith('FS_PERMISSION_DENIED'))
      await chmod(file('locked'), 0o700)
    })
  })

  describe('stat and reads', () => {
    // `/dev/null` is the POSIX stand-in for an entry that is neither a file, a directory nor a link.
    it.skipIf(!modesObservable)('reports files, directories, absence and other entries', async () => {
      await writeFile(file('a.txt'), 'hello')
      expect(await files.stat(await at('a.txt'))).toEqual({ version: expect.any(String) as string, type: 'file', size: 5 })
      expect(await files.stat(await at('.'))).toMatchObject({ type: 'directory' })
      expect(await files.stat(await at('missing'))).toBeUndefined()
      await symlink('/dev/null', file('null'))
      expect(await files.stat(await at('null'))).toMatchObject({ type: 'other' })
    })

    it('reads and streams text', async () => {
      await writeFile(file('a.txt'), 'héllo\r\n')
      const target = await at('a.txt')
      expect(await files.readText(target)).toBe('héllo\r\n')
      const chunks: string[] = []
      for await (const chunk of await files.streamText(target)) chunks.push(chunk)
      expect(chunks).toEqual(['héllo\r\n'])
    })

    it('decodes split UTF-8 lazily beyond the message limit and refuses binary and unfinished text', async () => {
      const runs: { op: string; sandbox: SandboxExecutionPolicy | undefined }[] = []
      const host = inProcess({ runs })
      const remote = new ExecHostFiles(host.execHosts).files(host.handle)
      const target = await remote.resolve(file('long'))
      const prefix = 'a'.repeat(maxMessageBytes - 4097)
      await writeFile(file('long'), prefix + '𐐷tail')
      const chunks = (await remote.streamText(target))[Symbol.asyncIterator]()
      expect(await chunks.next()).toEqual({ value: prefix, done: false })
      expect(runs.map(run => run.op)).toEqual(['resolve', 'byteRange'])
      expect(await chunks.next()).toEqual({ value: '𐐷tail', done: false })
      expect((await chunks.next()).done).toBe(true)
      expect(runs.map(run => run.op)).toEqual(['resolve', 'byteRange', 'byteRange'])
      for (const bytes of [Buffer.from([0]), Buffer.from([0xe2, 0x82])]) {
        await writeFile(file('long'), bytes)
        await expect((await remote.streamText(target))[Symbol.asyncIterator]().next()).rejects.toEqual(rejectsWith('FS_NOT_TEXT'))
      }
    })

    it('reads regular files in one compound operation across absent, non-file, stream, and size-limit cases', async () => {
      await mkdir(file('sub'))
      await writeFile(file('sub/a.txt'), 'hello')
      await writeFile(file('big'), 'x'.repeat(maxMessageBytes / 2))

      const regular = await files.readRegular('a.txt', { cwd: file('sub') })
      expect(regular).toEqual({
        status: 'file',
        target: { targetKey: `${handle}\u0000${file('sub/a.txt')}`, displayPath: file('sub/a.txt') },
        info: { version: expect.any(String) as string, type: 'file', size: 5 },
        content: 'hello',
      })
      expect(await files.readRegular('missing.txt', { cwd: dir })).toEqual({
        status: 'absent',
        target: { targetKey: `${handle}\u0000${file('missing.txt')}`, displayPath: file('missing.txt') },
      })
      expect(await files.readRegular('sub', { cwd: dir })).toMatchObject({
        status: 'not-file',
        target: { targetKey: `${handle}\u0000${file('sub')}`, displayPath: file('sub') },
        info: { type: 'directory' },
      })
      expect(await files.readRegular('sub/a.txt', { cwd: dir, streamMinSize: 5 })).toMatchObject({
        status: 'stream',
        target: { targetKey: `${handle}\u0000${file('sub/a.txt')}`, displayPath: file('sub/a.txt') },
        info: { type: 'file', size: 5 },
      })
      await expect(files.readRegular('big', { cwd: dir })).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
    })

    it('rejects missing, non-regular, binary, invalid, oversized and unreadable files', async () => {
      await writeFile(file('bin'), Buffer.from([65, 0, 66]))
      await writeFile(file('bad'), Buffer.from([0xff, 0xfe]))
      await writeFile(file('big'), 'x'.repeat(maxMessageBytes / 2))
      await expect(files.readText(await at('missing'))).rejects.toEqual(rejectsWith('FS_NOT_FOUND'))
      await expect(files.readText(await at('.'))).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      await expect(files.readText(await at('bin'))).rejects.toThrow(`cannot read "${file('bin')}": binary file`)
      await expect(files.readText(await at('bad'))).rejects.toThrow('invalid UTF-8 text')
      await expect(files.readText(await at('big'))).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      if (!cannotDenyByMode) {
        await writeFile(file('secret'), 'x', { mode: 0 })
        await expect(files.readText(await at('secret'))).rejects.toEqual(rejectsWith('FS_PERMISSION_DENIED'))
      }
    })

    it('reads bounded bytes', async () => {
      await writeFile(file('img'), Buffer.from([0, 1, 2, 255]))
      await writeFile(file('big'), Buffer.alloc(maxMessageBytes))
      expect(await files.readBytes(await at('img'), undefined, 4)).toEqual(new Uint8Array([0, 1, 2, 255]))
      await expect(files.readBytes(await at('img'), undefined, 3)).rejects.toThrow(`cannot read "${file('img')}": 4 bytes exceeds the 3-byte limit`)
      await expect(files.readBytes(await at('big'), undefined, 10 * maxMessageBytes)).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      await expect(files.readBytes(await at('.'), undefined, 4)).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      await expect(files.readBytes(await at('missing'), undefined, 4)).rejects.toEqual(rejectsWith('FS_NOT_FOUND'))
    })

    it('reads bounded byte ranges', async () => {
      await writeFile(file('ramp'), Buffer.from([0, 1, 2, 3, 4, 5]))
      await writeFile(file('big'), Buffer.alloc(maxMessageBytes))
      expect(await files.readByteRange(await at('ramp'), { offset: 2, length: 3 })).toEqual(new Uint8Array([2, 3, 4]))
      expect(await files.readByteRange(await at('big'), { offset: 0, length: 4 })).toEqual(new Uint8Array([0, 0, 0, 0]))
      await expect(files.readByteRange(await at('big'), { offset: 0, length: maxMessageBytes })).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      await expect(files.readByteRange(await at('.'), { offset: 0, length: 2 })).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      await expect(files.readByteRange(await at('missing'), { offset: 0, length: 2 })).rejects.toEqual(rejectsWith('FS_NOT_FOUND'))
    })

    it.skipIf(cannotDenyByMode)('maps a stat permission failure', async () => {
      await writeFile(file('a'), '')
      const target = await at('a')
      await chmod(dir, 0)
      await expect(files.stat(target)).rejects.toEqual(rejectsWith('FS_PERMISSION_DENIED'))
    })
  })

  describe('writeText', () => {
    it('creates files and parent directories, then replaces them keeping their mode', async () => {
      const target = await at('sub/dir/a.txt')
      const created = await files.writeText(target, 'one\r\n', { createMode: 0o644, expected: { kind: 'createIfAbsent' } })
      expect(created).toEqual({ operation: 'create', version: expect.any(String) as string, before: null, after: 'one\n' })
      expect(await readFile(file('sub/dir/a.txt'), 'utf8')).toBe('one\r\n')
      if (modesObservable) {
        await writeFile(file('reference'), '', { mode: 0o644 })
        expect((await stat(file('sub/dir/a.txt'))).mode & 0o777).toBe((await stat(file('reference'))).mode & 0o777)
      }
      expect(await files.stat(target)).toMatchObject({ version: created.version })

      await chmod(file('sub/dir/a.txt'), 0o640)
      const { version } = (await files.stat(target))!
      const replaced = await files.writeText(target, 'two', { createMode: 0o644, expected: { kind: 'replaceIfVersion', version } })
      expect(replaced).toEqual({ operation: 'update', version: expect.any(String) as string, before: 'one\n', after: 'two' })
      if (modesObservable) expect((await stat(file('sub/dir/a.txt'))).mode & 0o777).toBe(0o640)
      expect(await files.writeText(target, 'three', { createMode: 0o644 })).toMatchObject({ operation: 'update', before: 'two' })
    })

    it.skipIf(!modesObservable)('uses the requested creation mode independently of the content type', async () => {
      await writeFile(file('reference'), '', { mode: 0o755 })
      await files.writeText(await at('private.txt'), 'private', { createMode: 0o600 })
      await files.writeBytes(await at('shared.bin'), Uint8Array.of(0, 255), { createMode: 0o755 })
      expect((await stat(file('private.txt'))).mode & 0o777).toBe(0o600)
      expect((await stat(file('shared.bin'))).mode & 0o777).toBe((await stat(file('reference'))).mode & 0o777)
    })

    it('omits a diff basis that is not text, too large or unreadable', async () => {
      await writeFile(file('bin'), Buffer.from([0]))
      await writeFile(file('big'), 'x'.repeat(maxMessageBytes / 2))
      expect(await files.writeText(await at('bin'), 'a', { createMode: 0o644 })).toMatchObject({ operation: 'update', before: null })
      expect(await files.writeText(await at('big'), 'a', { createMode: 0o644 })).toMatchObject({ operation: 'update', before: null })
      if (!cannotDenyByMode) {
        await writeFile(file('secret'), 'x', { mode: 0 })
        expect(await files.writeText(await at('secret'), 'a', { createMode: 0o644 })).toMatchObject({ operation: 'update', before: null })
      }
    })

    it('enforces write intents', async () => {
      await writeFile(file('a.txt'), 'a')
      const target = await at('a.txt')
      await expect(files.writeText(target, 'b', { createMode: 0o644, expected: { kind: 'createIfAbsent' } })).rejects.toEqual(rejectsWith('FS_NOT_OBSERVED'))
      await expect(files.writeText(target, 'b', { createMode: 0o644, expected: { kind: 'replaceIfVersion', version: FsVersion('old') } })).rejects.toThrow('file changed since it was read')
      await expect(files.writeText(await at('gone'), 'b', { createMode: 0o644, expected: { kind: 'replaceIfVersion', version: FsVersion('old') } })).rejects.toThrow('file no longer exists')
      await expect(files.writeText(await at('.'), 'b', { createMode: 0o644 })).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      expect(await readFile(file('a.txt'), 'utf8')).toBe('a')
    })

    it.skipIf(cannotDenyByMode)('maps a failing publication and leaves no temporary file', async () => {
      await mkdir(file('ro'))
      const target = await at('ro/a.txt')
      await chmod(file('ro'), 0o500)
      await expect(files.writeText(target, 'a', { createMode: 0o644 })).rejects.toEqual(rejectsWith('FS_PERMISSION_DENIED'))
      await chmod(file('ro'), 0o700)
      expect(await readdir(file('ro'))).toEqual([])
    })
  })

  describe('editText', () => {
    it('rejects a file with NUL beyond the first 8192 bytes, which a read accepts', async () => {
      await writeFile(file('late-nul.txt'), `${'a'.repeat(8192)}\0tail`)
      const target = await at('late-nul.txt')
      expect(await files.readText(target)).toHaveLength(8197)
      await expect(files.editText(target, { oldString: 'tail', newString: 'end', replaceAll: false })).rejects.toEqual(rejectsWith('FS_NOT_TEXT'))
    })

    it('edits in place, keeping CRLF line endings, and replaces every match when asked', async () => {
      await writeFile(file('a.txt'), 'one\r\ntwo\r\n')
      const target = await at('a.txt')
      const { version } = (await files.stat(target))!
      const outcome = await files.editText(target, { oldString: 'one\r\n', newString: 'uno\n', replaceAll: false }, { version })
      expect(outcome).toEqual({ version: expect.any(String) as string, before: 'one\ntwo\n', after: 'uno\ntwo\n' })
      expect(await readFile(file('a.txt'), 'utf8')).toBe('uno\r\ntwo\r\n')
      await writeFile(file('b.txt'), 'a a a')
      expect((await files.editText(await at('b.txt'), { oldString: 'a', newString: 'b', replaceAll: true })).after).toBe('b b b')
    })

    it('reports fs-local edit failures', async () => {
      await writeFile(file('a.txt'), 'a a')
      await writeFile(file('big'), 'x'.repeat(maxMessageBytes / 2))
      await writeFile(file('grow'), 'x')
      const target = await at('a.txt')
      const edit = (oldString: string, replaceAll = false) => ({ oldString, newString: 'b', replaceAll })
      await expect(files.editText(await at('missing'), edit('a'))).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.editText(await at('.'), edit('a'))).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      await expect(files.editText(target, edit('a'), { version: FsVersion('old') })).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.editText(target, edit(''))).rejects.toThrow('old_string must be a non-empty string')
      await expect(files.editText(target, edit('z'))).rejects.toEqual(rejectsWith('FS_EDIT_NOT_FOUND'))
      await expect(files.editText(target, edit('a'))).rejects.toThrow('old_string matched 2 times')
      await expect(files.editText(await at('big'), edit('x'))).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      await expect(files.editText(await at('grow'), { oldString: 'x', newString: 'y'.repeat(maxMessageBytes / 2), replaceAll: false }))
        .rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      expect(await readFile(file('a.txt'), 'utf8')).toBe('a a')
    })
  })

  describe('patchText', () => {
    it('applies hunks, keeping CRLF line endings and the file mode', async () => {
      await writeFile(file('a.txt'), 'one\r\ntwo\r\n')
      await chmod(file('a.txt'), 0o640)
      const target = await at('a.txt')
      const { version } = (await files.stat(target))!
      const outcome = await files.patchText(target, hunks('@@\n-one\n+uno'), { version })
      expect(outcome).toEqual({ version: expect.any(String) as string, before: 'one\ntwo\n', after: 'uno\ntwo\n' })
      expect(await readFile(file('a.txt'), 'utf8')).toBe('uno\r\ntwo\r\n')
      if (modesObservable) expect((await stat(file('a.txt'))).mode & 0o777).toBe(0o640)
      expect(await files.stat(target)).toMatchObject({ version: outcome.version })
    })

    it('reports fs-local patch failures and leaves the file unchanged', async () => {
      await writeFile(file('a.txt'), 'one\n')
      await writeFile(file('bin'), Buffer.from([0]))
      await writeFile(file('big'), 'x'.repeat(maxMessageBytes / 2))
      const target = await at('a.txt')
      await expect(files.patchText(target, hunks('@@\n-zero\n+uno'))).rejects.toThrow(/hunk at patch line \d+ \(\w+\) does not match/)
      await expect(files.patchText(target, hunks('@@\n-one\n+uno'), { version: FsVersion('old') })).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.patchText(await at('missing'), hunks('@@\n-one\n+uno'))).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.patchText(await at('.'), hunks('@@\n-one\n+uno'))).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      await expect(files.patchText(await at('bin'), hunks('@@\n-one\n+uno'))).rejects.toThrow(`cannot edit "${file('bin')}": binary file`)
      await expect(files.patchText(await at('big'), hunks('@@\n-x\n+y'))).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      await expect(files.patchText(target, hunks(`@@\n-one\n+${'y'.repeat(maxMessageBytes / 2)}`))).rejects.toEqual(rejectsWith('FS_TOO_LARGE'))
      expect(await readFile(file('a.txt'), 'utf8')).toBe('one\n')
    })
  })

  describe('deleteFile', () => {
    it('removes a file and returns its text, or no basis for binary content', async () => {
      await writeFile(file('a.txt'), 'one\r\n')
      await writeFile(file('bin'), Buffer.from([0]))
      const target = await at('a.txt')
      const { version } = (await files.stat(target))!
      expect(await files.deleteFile(target, { version })).toEqual({ before: 'one\n' })
      expect(await files.deleteFile(await at('bin'))).toEqual({ before: null })
      expect(await readdir(dir)).toEqual([])
    })

    it('refuses missing, stale and non-regular targets', async () => {
      await writeFile(file('a.txt'), 'a')
      await expect(files.deleteFile(await at('missing'))).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.deleteFile(await at('a.txt'), { version: FsVersion('old') })).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.deleteFile(await at('.'))).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      expect(await readFile(file('a.txt'), 'utf8')).toBe('a')
    })
  })

  describe('moveFile', () => {
    it('publishes the patched source at a new destination with its mode and line endings, then removes the source', async () => {
      await writeFile(file('a.txt'), 'one\r\ntwo\r\n')
      await chmod(file('a.txt'), 0o640)
      const source = await at('a.txt')
      const destination = await at('sub/b.txt')
      const { version } = (await files.stat(source))!
      const outcome = await files.moveFile(source, destination, { hunks: hunks('@@\n-one\n+uno'), expectedSource: { version }, expectedDestination: { kind: 'createIfAbsent' } })
      expect(outcome).toEqual({
        sourceBefore: 'one\ntwo\n', sourceDeleted: true,
        destination: { operation: 'create', version: expect.any(String) as string, before: null, after: 'uno\ntwo\n' },
      })
      expect(await readFile(file('sub/b.txt'), 'utf8')).toBe('uno\r\ntwo\r\n')
      if (modesObservable) expect((await stat(file('sub/b.txt'))).mode & 0o777).toBe(0o640)
      expect(await readdir(dir)).toEqual(['sub'])
    })

    it('replaces an existing destination without hunks', async () => {
      await writeFile(file('a.txt'), 'new')
      await writeFile(file('b.txt'), 'old')
      const destination = await at('b.txt')
      const { version } = (await files.stat(destination))!
      const outcome = await files.moveFile(await at('a.txt'), destination, { expectedDestination: { kind: 'replaceIfVersion', version } })
      expect(outcome).toMatchObject({ sourceDeleted: true, destination: { operation: 'update', before: 'old', after: 'new' } })
      expect(await readdir(dir)).toEqual(['b.txt'])
    })

    it('refuses identical, stale, unobserved and non-regular targets before publishing', async () => {
      await writeFile(file('a.txt'), 'a')
      await writeFile(file('b.txt'), 'b')
      const source = await at('a.txt')
      const destination = await at('b.txt')
      await expect(files.moveFile(source, source, {})).rejects.toEqual(rejectsWith('FS_SAME_TARGET'))
      await expect(files.moveFile(source, destination, { expectedSource: { version: FsVersion('old') } })).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.moveFile(source, destination, { expectedDestination: { kind: 'createIfAbsent' } })).rejects.toEqual(rejectsWith('FS_NOT_OBSERVED'))
      await expect(files.moveFile(source, destination, { expectedDestination: { kind: 'replaceIfVersion', version: FsVersion('old') } }))
        .rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
      await expect(files.moveFile(source, await at('.'), {})).rejects.toEqual(rejectsWith('FS_NOT_REGULAR_FILE'))
      await expect(files.moveFile(source, destination, { hunks: hunks('@@\n-z\n+y') })).rejects.toEqual(rejectsWith('FS_PATCH_MISMATCH'))
      expect([await readFile(file('a.txt'), 'utf8'), await readFile(file('b.txt'), 'utf8')]).toEqual(['a', 'b'])
    })
  })
})

describe('exec-host file operations take the sandbox policy per mutation', () => {
  it('carries a mutation\'s policy on each of its runs, and none on a read', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-sandbox-')
    const runs: { op: string; sandbox: SandboxExecutionPolicy | undefined }[] = []
    const execHost = inProcess({ runs })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    await writeFile(path.join(dir, 'a.txt'), 'one\n')
    const a = await files.resolve('a.txt', { cwd: dir })
    const b = await files.resolve('b.txt', { cwd: dir })
    await files.stat(a)
    await files.lstat('a.txt', { cwd: dir })
    await files.readText(a)
    await (await files.streamText(a))[Symbol.asyncIterator]().next()
    await files.readBytes(a, undefined, 16)
    await files.readByteRange(a, { offset: 0, length: 2 })
    await files.listDir(await files.resolve(dir))
    expect(runs).toEqual(['resolve', 'resolve', 'stat', 'lstat', 'read', 'byteRange', 'bytes', 'byteRange', 'resolve', 'list'].map(op => ({ op, sandbox: undefined })))

    runs.length = 0
    const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: dir }
    await files.writeText(b, 'two\n', { createMode: 0o644 }, undefined, policy)
    await files.writeBytes(b, new TextEncoder().encode('two\n'), { createMode: 0o600 }, undefined, policy)
    await files.editText(a, { oldString: 'one', newString: 'uno', replaceAll: false }, undefined, undefined, policy)
    await files.patchText(a, hunks('@@\n-uno\n+eins'), undefined, undefined, policy)
    await files.deleteFile(b, undefined, undefined, policy)
    await files.moveFile(a, b, {}, undefined, policy)
    // A patch and a move each load their source in a run of their own; that run carries the mutation's policy too.
    expect(runs).toEqual(['write', 'write', 'edit', 'load', 'store', 'delete', 'load', 'move'].map(op => ({ op, sandbox: policy })))
    expect(await readdir(dir)).toEqual(['b.txt'])
    expect(await readFile(path.join(dir, 'b.txt'), 'utf8')).toBe('eins\n')
  })

  it('carries each mutation\'s own policy, even while another is in flight, and none when it passes none', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-policies-')
    const runs: { op: string; sandbox: SandboxExecutionPolicy | undefined }[] = []
    const execHost = inProcess({ runs })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    await writeFile(path.join(dir, 'a.txt'), 'one\n')
    const a = await files.resolve('a.txt', { cwd: dir })
    const b = await files.resolve('b.txt', { cwd: dir })
    runs.length = 0
    const readOnly: SandboxExecutionPolicy = { mode: 'read-only', workspaceRoot: dir }
    const writable: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: dir }
    await Promise.all([
      files.patchText(a, hunks('@@\n-one\n+uno'), undefined, undefined, readOnly),
      files.writeText(b, 'b', { createMode: 0o644 }, undefined, writable),
    ])
    await files.writeText(b, 'c', { createMode: 0o644 })
    expect(runs).toHaveLength(4)
    expect(runs).toEqual(expect.arrayContaining([
      { op: 'load', sandbox: readOnly }, { op: 'store', sandbox: readOnly }, { op: 'write', sandbox: writable },
    ]))
    expect(runs.at(-1)).toEqual({ op: 'write', sandbox: undefined })
  })

  it('maps a file effect the exec host denied to FS_SANDBOX_DENIED', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-denied-')
    const message = 'cannot write "/srv/a.txt": sandbox mode "read-only" allows reads only'
    const execHost = inProcess({
      refuse: ({ op }) => op === 'write' ? sandboxDenial(message) : undefined,
    })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    const target = await files.resolve('a.txt', { cwd: dir })
    await expect(files.writeText(target, 'a', { createMode: 0o644 }, undefined, { mode: 'read-only', workspaceRoot: dir }))
      .rejects.toMatchObject({ name: 'FsError', code: 'FS_SANDBOX_DENIED', message })
    expect(await readdir(dir)).toEqual([])
  })

  it('honours the policy a mutation passes through a daemon, whose file guard refuses a denied write before it touches the file', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-honoured-')
    const execHost = await daemon()
    context.onTestFinished(execHost.dispose)
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    await writeFile(path.join(dir, 'a.txt'), 'kept\n')
    const target = await files.resolve('a.txt', { cwd: dir })
    const other = await files.resolve('b.txt', { cwd: dir })
    const readOnly: SandboxExecutionPolicy = { mode: 'read-only', workspaceRoot: dir }
    // The guard names the path it refused: the directory a publication stages in, or the file a removal deletes. A move
    // asks the guard about its source before it publishes anything, so it names the source it may not remove.
    const denied = (message: string): Record<string, unknown> =>
      expect.objectContaining({ name: 'FsError', code: 'FS_SANDBOX_DENIED', message }) as Record<string, unknown>
    const publication = denied(`cannot mkdir "${dir}": file access denied under read-only mode`)
    await expect(files.writeText(target, 'replaced', { createMode: 0o644 }, undefined, readOnly)).rejects.toEqual(publication)
    await expect(files.writeBytes(other, Uint8Array.of(97), { createMode: 0o600 }, undefined, readOnly)).rejects.toEqual(publication)
    await expect(files.editText(target, { oldString: 'kept', newString: 'edited', replaceAll: false }, undefined, undefined, readOnly))
      .rejects.toEqual(publication)
    await expect(files.patchText(target, hunks('@@\n-kept\n+patched'), undefined, undefined, readOnly)).rejects.toEqual(publication)
    await expect(files.moveFile(target, other, {}, undefined, readOnly))
      .rejects.toEqual(denied(`cannot move "${path.join(dir, 'a.txt')}": file access denied under read-only mode`))
    await expect(files.deleteFile(target, undefined, undefined, readOnly))
      .rejects.toEqual(denied(`cannot rm "${path.join(dir, 'a.txt')}": file access denied under read-only mode`))
    expect(await readdir(dir)).toEqual(['a.txt'])
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('kept\n')

    // The same operations write under a policy that admits the write, and under none.
    await files.writeText(target, 'written\n', { createMode: 0o644 }, undefined, { mode: 'workspace-write', workspaceRoot: dir })
    await files.writeText(other, 'other\n', { createMode: 0o644 })
    expect([await readFile(path.join(dir, 'a.txt'), 'utf8'), await readFile(path.join(dir, 'b.txt'), 'utf8')]).toEqual(['written\n', 'other\n'])
  })

  it('refuses a move whose source lies outside the writable roots before it publishes the destination', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-move-root-')
    // `workspace-write` also grants the temp areas, so the source lives under the home directory instead.
    const outside = await realpath(await mkdtemp(path.join(homedir(), '.dsh-fs-exec-host-move-outside-')))
    context.onTestFinished(() => rm(outside, { recursive: true, force: true }))
    const execHost = await daemon()
    context.onTestFinished(execHost.dispose)
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    await writeFile(path.join(outside, 'a.txt'), 'kept\n')
    const source = await files.resolve('a.txt', { cwd: outside })
    const destination = await files.resolve('b.txt', { cwd: dir })
    await expect(files.moveFile(source, destination, {}, undefined, { mode: 'workspace-write', workspaceRoot: dir })).rejects.toEqual(
      expect.objectContaining({
        name: 'FsError',
        code: 'FS_SANDBOX_DENIED',
        message: `cannot move "${path.join(outside, 'a.txt')}": file access denied under workspace-write mode`,
      }) as Record<string, unknown>,
    )
    expect(await readdir(dir)).toEqual([])
    expect(await readFile(path.join(outside, 'a.txt'), 'utf8')).toBe('kept\n')
  })
})

describe('exec-host file operations refuse what they cannot honour', () => {
  it('fails a listing whose names exceed the connection limit, as a local listing of the same directory succeeds', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-wide-')
    // Long names in one directory: each name and display path travels in the result.
    for (const suffix of ['a', 'b', 'c']) await writeFile(path.join(dir, `${'n'.repeat(120)}.${suffix}`), 'x')
    // Both sides see the same connection limit: the registry sizes the runs, the daemon bounds the result.
    const connection = { maxMessageBytes: 4096 + 2 * 400 }
    const execHost = inProcess({ limits: connection })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    // The local provider shares the function but has no connection limit, so the same directory lists.
    const ctx = new Context()
    await ctx.use(LocalFileSystem, { cwd: dir })
    try {
      expect(await ctx.fs.listDir(await ctx.fs.resolve(dir))).toHaveLength(3)
    } finally {
      await ctx.fiber.dispose()
    }

    const target = await files.resolve('.', { cwd: dir })
    await expect(files.listDir(target)).rejects.toMatchObject({
      name: 'FsError', code: 'FS_TOO_LARGE', message: `cannot list "${target.displayPath}": larger than the execution host connection carries`,
    })
  })
})

describe('exec-host file operations around concurrent changes and failures', () => {
  it('fails a patch whose file changed after it was loaded, leaving the change', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-race-')
    await writeFile(path.join(dir, 'a.txt'), 'one\n')
    const execHost = inProcess({ before: async (request) => { if (request.op === 'store') await writeFile(path.join(dir, 'a.txt'), 'other\n') } })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    await expect(files.patchText(await files.resolve('a.txt', { cwd: dir }), hunks('@@\n-one\n+uno'))).rejects.toEqual(rejectsWith('FS_STALE_VERSION'))
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('other\n')
  })

  it('reports a move whose outcome became unknown as an I/O failure of the source', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-lost-')
    await writeFile(path.join(dir, 'a.txt'), 'a')
    const execHost = inProcess({ before: (request) => {
      if (request.op === 'move') throw new ExecHostError('connection lost', 'EXEC_HOST_OUTCOME_UNKNOWN')
      return Promise.resolve()
    } })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    const source = await files.resolve('a.txt', { cwd: dir })
    await expect(files.moveFile(source, await files.resolve('b.txt', { cwd: dir }), {}))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_IO_ERROR', message: `cannot move "${source.displayPath}": connection lost` }))
  })

  it.skipIf(cannotDenyByMode)('reports a published destination whose source could not be removed', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-move-')
    await mkdir(path.join(dir, 'locked'))
    await writeFile(path.join(dir, 'locked', 'a.txt'), 'a')
    const execHost = inProcess({ before: async (request) => { if (request.op === 'move') await chmod(path.join(dir, 'locked'), 0o500) } })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    const outcome = await files.moveFile(await files.resolve('locked/a.txt', { cwd: dir }), await files.resolve('b.txt', { cwd: dir }), {})
    await chmod(path.join(dir, 'locked'), 0o700)
    expect(outcome).toMatchObject({
      sourceDeleted: false, sourceBefore: 'a', destination: { operation: 'create', after: 'a' },
      sourceFailure: { code: 'FS_PERMISSION_DENIED', message: expect.stringContaining(`cannot delete "${path.join(dir, 'locked', 'a.txt')}": `) as string },
    })
    expect(await readFile(path.join(dir, 'b.txt'), 'utf8')).toBe('a')
  })

  it('never publishes a mutation whose run is cancelled', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-cancel-')
    const execHost = inProcess({ hostSignal: AbortSignal.abort(new Error('cancelled')) })
    const files = new ExecHostFiles(execHost.execHosts).files(execHost.handle)
    await writeFile(path.join(dir, 'kept.txt'), 'kept')
    const target = await files.resolve('kept.txt', { cwd: dir })
    const other = await files.resolve('new.txt', { cwd: dir })
    await expect(files.writeText(target, 'replaced', { createMode: 0o644 })).rejects.toEqual(rejectsWith('FS_ABORTED'))
    await expect(files.editText(target, { oldString: 'kept', newString: 'edited', replaceAll: false })).rejects.toEqual(rejectsWith('FS_ABORTED'))
    await expect(files.writeText(other, 'new', { createMode: 0o644, expected: { kind: 'createIfAbsent' } })).rejects.toEqual(rejectsWith('FS_ABORTED'))
    await expect(files.patchText(target, hunks('@@\n-kept\n+patched'))).rejects.toEqual(rejectsWith('FS_ABORTED'))
    await expect(files.deleteFile(target)).rejects.toEqual(rejectsWith('FS_ABORTED'))
    await expect(files.moveFile(target, other, {})).rejects.toEqual(rejectsWith('FS_ABORTED'))
    expect(await readFile(path.join(dir, 'kept.txt'), 'utf8')).toBe('kept')
    expect(await readdir(dir)).toEqual(['kept.txt'])
  })

  it('cancels a metadata run with the caller signal instead of waiting for it', async (context) => {
    const dir = await testDir(context, 'dsh-fs-exec-host-metadata-')
    await writeFile(path.join(dir, 'a.txt'), 'a')
    // A transport that never answers models a hanging daemon: only the caller's signal can settle the run.
    const signals: AbortSignal[] = []
    const hanging = (): ExecHost => ({
      execHosts: { limits, define: () => (_handle, _args, { signal }) => {
        signals.push(signal)
        return new Promise((_resolve, reject) => {
          if (signal.aborted) reject(signal.reason as Error)
          else signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
        })
      } },
      handle: 'build-host' as ExecHostHandle,
      dispose: async () => {},
    })
    const files = new ExecHostFiles(hanging().execHosts).files('build-host' as ExecHostHandle)
    const controller = new AbortController()
    const stopped = new Error('step cancelled')
    const pending = [
      files.resolve('a.txt', { cwd: dir, signal: controller.signal }),
      files.lstat('a.txt', { cwd: dir }, controller.signal),
    ]
    const statTarget = { targetKey: FsTargetKey(`build-host\u0000${path.join(dir, 'a.txt')}`), displayPath: path.join(dir, 'a.txt') }
    pending.push(files.stat(statTarget, controller.signal))
    controller.abort(stopped)
    for (const request of pending) await expect(request).rejects.toEqual(rejectsWith('FS_ABORTED'))
    expect(signals.every(signal => signal.aborted)).toBe(true)
  })

  it('maps cancellation, exec-host failures and exec-host errno failures to FsError', async () => {
    const handle = 'build-host' as ExecHostHandle
    const failing = (error: Error): ExecHostFileOperations =>
      new ExecHostFiles({ define: () => () => Promise.reject(error), limits }).files(handle)
    const aborted = new AbortController()
    aborted.abort(new Error('stop'))
    await expect(failing(new Error('stop')).resolve('/x', { signal: aborted.signal })).rejects.toEqual(rejectsWith('FS_ABORTED'))
    const target = { targetKey: FsTargetKey(`${handle}\u0000/x`), displayPath: '/x' }
    await expect(failing(new Error('stop')).readText(target, aborted.signal))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_ABORTED', message: 'read aborted' }))
    await expect(failing(new Error('stop')).readRegular('/x', { signal: aborted.signal }))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_ABORTED', message: 'read aborted' }))
    await expect(failing(new ExecHostError('gone', 'EXEC_HOST_UNREACHABLE')).readRegular('/x'))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_IO_ERROR', message: 'cannot read "/x": gone' }))
    await expect(failing(new ExecHostError('gone', 'EXEC_HOST_UNREACHABLE')).listDir(target))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_IO_ERROR', message: 'cannot list "/x": gone' }))
    await expect(failing(new ExecHostError('gone', 'EXEC_HOST_UNREACHABLE')).resolve('/x'))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_IO_ERROR', message: 'cannot resolve "/x": gone' }))
    await expect(failing(new ExecHostError('crash', 'EXEC_HOST_RUN_FAILED', { remote: { name: 'Error', message: 'crash' } })).resolve('/x'))
      .rejects.toEqual(rejectsWith('FS_IO_ERROR'))
    await expect(failing(new ExecHostError('busy', 'EXEC_HOST_RUN_FAILED', { remote: { name: 'Error', message: 'busy', code: 'EBUSY' } })).resolve('/x'))
      .rejects.toEqual(expect.objectContaining({ code: 'FS_IO_ERROR', message: 'cannot resolve "/x": busy' }))
    const unavailable = Object.assign(new Error('unavailable'), { code: 'SANDBOX_UNAVAILABLE' })
    await expect(failing(unavailable).resolve('/x')).rejects.toBe(unavailable)
    const defect = new TypeError('defect')
    await expect(failing(defect).resolve('/x')).rejects.toBe(defect)
    expect(await failing(defect).resolve('/x').catch((error: unknown) => error instanceof FsError)).toBe(false)
  })

  it('classifies direct and FsError-wrapped execution-host availability failures', async () => {
    const handle = 'build-host' as ExecHostHandle
    const unavailableCodes = [
      'EXEC_HOST_UNREACHABLE', 'EXEC_HOST_DISPOSED', 'EXEC_HOST_OUTCOME_UNKNOWN',
      'EXEC_HOST_REQUEST_REFUSED', 'EXEC_HOST_PROTOCOL_UNSUPPORTED', 'EXEC_HOST_DAEMON_UPGRADE_REQUIRED',
    ] as const
    for (const code of unavailableCodes) {
      expect(ExecHostFiles.unavailableMessage(new ExecHostError(`${code} detail`, code))).toBe(`${code} detail`)
    }
    const failing = new ExecHostFiles({
      define: () => () => Promise.reject(new ExecHostError('gone', 'EXEC_HOST_UNREACHABLE')),
      limits,
    }).files(handle)
    const wrapped = await failing.resolve('/x').catch((error: unknown) => error)
    expect(ExecHostFiles.unavailableMessage(wrapped)).toBe('cannot resolve "/x": gone')

    expect(ExecHostFiles.unavailableMessage(new ExecHostError('crash', 'EXEC_HOST_RUN_FAILED'))).toBeUndefined()
    expect(ExecHostFiles.unavailableMessage(new FsError('missing', 'FS_NOT_FOUND'))).toBeUndefined()
    expect(ExecHostFiles.unavailableMessage(new Error('plain'))).toBeUndefined()
    expect(ExecHostFiles.unavailableMessage(undefined)).toBeUndefined()
  })
})
